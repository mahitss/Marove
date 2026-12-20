import type { ClockCalibration } from "./ntp.ts";
import { computeClockSample, selectBestClockSample } from "./ntp.ts";
import type { PlaybackAction } from "./playback.ts";
import type {
  AuthExchangeMessage,
  ClientMessage,
  ErrorMessage,
  PlaybackControlMessage,
  PlaybackSyncMessage,
  QueueAddMessage,
  QueueRemoveMessage,
  QueueSkipMessage,
  QueueStateMessage,
  QueueVoteDirection,
  QueueVoteMessage,
  RoomStateMessage,
  ServerMessage,
  SessionReadyMessage,
  TimePongMessage,
} from "./sync-protocol.ts";
import {
  CLOCK_PROBE_COUNT,
  PROTOCOL_TYPES,
  RECONNECT_MAX_ATTEMPTS,
  isQueueVoteDirection,
  parseServerMessage,
  reconnectDelayMs,
} from "./sync-protocol.ts";
import { isValidDirectMediaUrl } from "./media.ts";
import { isValidYouTubeVideoId } from "./youtube.ts";

export type SyncStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "auth_required";

export type SyncStatusInfo = {
  attempt: number;
  reason: string | null;
};

export type SyncClientCallbacks = {
  onStatus?: (status: SyncStatus, info: SyncStatusInfo) => void;
  onSession?: (clientId: string | null) => void;
  onCalibration?: (calibration: ClockCalibration) => void;
  onRoomState?: (message: RoomStateMessage) => void;
  onPlaybackSync?: (message: PlaybackSyncMessage) => void;
  onQueueState?: (message: QueueStateMessage) => void;
  /** Fired for every session:ready frame, including post-auth identity. */
  onReady?: (message: SessionReadyMessage) => void;
  onServerError?: (message: ErrorMessage) => void;
  /** Fired when the server rejects or does not support the auth ticket. */
  onAuthRequired?: () => void;
};

export type SyncClientOptions = SyncClientCallbacks & {
  url: string;
  roomId: string;
  WebSocketImpl?: WebSocketCtor;
  now?: () => number;
  /**
   * Optional opaque WebSocket ticket. When present, it is sent as the first
   * frame (`auth:exchange`) immediately after the socket opens, before any
   * room or clock traffic. It is never placed in a URL or query string.
   */
  ticket?: string;
};

/**
 * Minimal WebSocket-like constructor used by SyncClient. The global
 * `WebSocket` satisfies this interface, and tests can provide a mock.
 */
export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
}

export interface WebSocketCtor {
  new (url: string): WebSocketLike;
  readonly CONNECTING: number;
  readonly OPEN: number;
  readonly CLOSED: number;
}

/**
 * Typed WebSocket sync client for the MAROVE hub.
 *
 * Responsibilities:
 * - Optional authenticated first frame: `auth:exchange` with a short-lived
 *   opaque ticket when `ticket` is provided (guest mode otherwise)
 * - send room:join after session:ready and re-join after reconnects
 * - NTP-style calibration with 3 time:ping probes on every connect
 * - bounded exponential-backoff reconnect on unexpected disconnect
 * - clean teardown via destroy() -> socket.close()
 */
export class SyncClient {
  private readonly url: string;
  private readonly roomId: string;
  private readonly callbacks: SyncClientCallbacks;
  private readonly WebSocketImpl: WebSocketCtor;
  private readonly now: () => number;
  private readonly ticket: string | null;

  private socket: WebSocketLike | null = null;
  private destroyed = false;
  private sessionId: string | null = null;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingPings: number[] = [];
  private pingSamples: ClockCalibration[] = [];
  /** True while waiting for the server to answer an auth:exchange frame. */
  private awaitingAuth = false;
  /** True when the server rejected the auth ticket; suppresses reconnect. */
  private authRejected = false;

  constructor(options: SyncClientOptions) {
    this.url = options.url;
    this.roomId = options.roomId;
    this.WebSocketImpl = options.WebSocketImpl ?? (WebSocket as unknown as WebSocketCtor);
    this.now = options.now ?? (() => Date.now());
    this.ticket = options.ticket ?? null;
    this.callbacks = {
      onStatus: options.onStatus,
      onSession: options.onSession,
      onCalibration: options.onCalibration,
      onRoomState: options.onRoomState,
      onPlaybackSync: options.onPlaybackSync,
      onQueueState: options.onQueueState,
      onReady: options.onReady,
      onServerError: options.onServerError,
      onAuthRequired: options.onAuthRequired,
    };
  }

  start(): void {
    if (this.destroyed) {
      return;
    }
    this.openSocket("connecting");
  }

  /** Closes the socket and cancels all reconnect timers (safe on unmount). */
  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.clearReconnectTimer();
    this.sessionId = null;
    this.pendingPings = [];
    this.pingSamples = [];
    this.awaitingAuth = false;
    this.authRejected = false;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close();
      } catch {
        // Already closing or closed.
      }
    }
  }

  /** Starts a fresh connection after automatic reconnection gave up. */
  reconnectNow(): void {
    if (this.destroyed) {
      return;
    }
    if (
      this.socket &&
      (this.socket.readyState === this.WebSocketImpl.OPEN ||
        this.socket.readyState === this.WebSocketImpl.CONNECTING)
    ) {
      return;
    }
    this.clearReconnectTimer();
    this.reconnectAttempt = 0;
    this.openSocket("connecting");
  }

  /** True when the underlying socket is open and session:ready was received. */
  isOpen(): boolean {
    return Boolean(
      this.socket &&
        this.socket.readyState === this.WebSocketImpl.OPEN &&
        this.sessionId !== null,
    );
  }

  /**
   * Called when the browser returns from background, screen lock, or offline
   * state. If the socket is still open, requests a fresh room/queue snapshot
   * and re-runs NTP clock probes. If dropped, reconnects immediately without
   * waiting for backoff timers.
   */
  resume(): "refreshed" | "reconnecting" | "noop" {
    if (this.destroyed || this.authRejected) {
      return "noop";
    }
    if (
      this.socket &&
      this.socket.readyState === this.WebSocketImpl.OPEN &&
      this.sessionId !== null
    ) {
      this.sendMessage({
        type: "room:join",
        roomId: this.roomId,
      });
      this.sendClockProbes();
      return "refreshed";
    }
    if (
      this.socket &&
      this.socket.readyState === this.WebSocketImpl.CONNECTING
    ) {
      return "noop";
    }
    this.clearReconnectTimer();
    this.reconnectAttempt = 0;
    this.openSocket("reconnecting");
    return "reconnecting";
  }

  /** Sends a host playback command. The server remains the authorizer. */
  sendControl(
    action: PlaybackAction,
    position: number,
    videoId?: string,
    directMedia?: { url: string; title?: string },
  ): boolean {
    if (!Number.isFinite(position) || position < 0) {
      return false;
    }
    const message: PlaybackControlMessage = {
      type: "playback:control",
      action,
      position,
    };
    if (directMedia) {
      if (!isValidDirectMediaUrl(directMedia.url)) {
        return false;
      }
      message.sourceType = "direct";
      message.url = directMedia.url.trim();
      if (directMedia.title?.trim()) {
        message.title = directMedia.title.trim().slice(0, 200);
      }
      return this.sendCommand(message);
    }
    if (videoId !== undefined) {
      if (!isValidYouTubeVideoId(videoId)) {
        return false;
      }
      message.videoId = videoId;
    }
    return this.sendCommand(message);
  }

  /** Adds a validated 11-character YouTube video ID to the room queue. */
  sendQueueAdd(videoId: string): boolean {
    if (!isValidYouTubeVideoId(videoId)) {
      return false;
    }
    const message: QueueAddMessage = { type: "queue:add", videoId };
    return this.sendCommand(message);
  }

  /** Adds a validated direct HTTP(S) audio/video URL to the room queue. */
  sendQueueAddDirect(url: string, title?: string): boolean {
    if (!isValidDirectMediaUrl(url)) {
      return false;
    }
    const message: QueueAddMessage = {
      type: "queue:add",
      sourceType: "direct",
      url: url.trim(),
      ...(title?.trim() ? { title: title.trim().slice(0, 200) } : {}),
    };
    return this.sendCommand(message);
  }

  /** Casts or changes the caller's vote on a queue item. */
  sendQueueVote(itemId: string, direction: QueueVoteDirection): boolean {
    if (itemId.trim() === "" || !isQueueVoteDirection(direction)) {
      return false;
    }
    const message: QueueVoteMessage = { type: "queue:vote", itemId, direction };
    return this.sendCommand(message);
  }

  /** Removes a queue item (server restricts to the room host). */
  sendQueueRemove(itemId: string): boolean {
    if (itemId.trim() === "") {
      return false;
    }
    const message: QueueRemoveMessage = { type: "queue:remove", itemId };
    return this.sendCommand(message);
  }

  /** Skips the currently playing queue item (server restricts to the host). */
  sendQueueSkip(): boolean {
    const message: QueueSkipMessage = { type: "queue:skip" };
    return this.sendCommand(message);
  }

  private sendCommand(message: ClientMessage): boolean {
    if (
      !this.socket ||
      this.socket.readyState !== this.WebSocketImpl.OPEN ||
      this.sessionId === null
    ) {
      return false;
    }
    return this.sendMessage(message);
  }

  private openSocket(status: "connecting" | "reconnecting"): void {
    if (this.destroyed) {
      return;
    }
    this.clearReconnectTimer();
    this.setSession(null);
    this.pendingPings = [];
    this.pingSamples = [];
    this.awaitingAuth = Boolean(this.ticket);
    this.emitStatus(status, this.reconnectAttempt, null);

    let socket: WebSocketLike;
    try {
      socket = new this.WebSocketImpl(this.url);
    } catch (error) {
      this.handleDisconnect(
        error instanceof Error
          ? error.message
          : "Could not open the sync connection.",
      );
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      if (this.destroyed || this.socket !== socket) {
        return;
      }
      // When authenticated, exchange the ticket as the first frame before any
      // room or clock traffic. The server replies with session:ready (auth
      // OK) or error:unauthorized. Servers that predate auth ignore the
      // frame with error:unknown_type; we fall back to guest mode below.
      if (this.ticket) {
        this.sendMessage({
          type: PROTOCOL_TYPES.authExchange,
          ticket: this.ticket,
        } as AuthExchangeMessage);
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      if (this.destroyed || this.socket !== socket) {
        return;
      }
      if (typeof event.data !== "string") {
        return;
      }
      const message = parseServerMessage(event.data);
      if (!message) {
        return;
      }
      this.handleMessage(message);
    };

    socket.onerror = () => {
      // Browsers do not expose error details; onclose drives reconnection.
    };

    socket.onclose = (event: CloseEvent) => {
      if (this.destroyed || this.socket !== socket) {
        return;
      }
      this.socket = null;
      this.awaitingAuth = false;
      if (this.authRejected) {
        // Already reported auth_required; do not schedule reconnect.
        return;
      }
      this.setSession(null);
      this.handleDisconnect(event.reason || null);
    };
  }

  private handleMessage(message: ServerMessage): void {
    switch (message.type) {
      case "session:ready":
        this.awaitingAuth = false;
        this.reconnectAttempt = 0;
        this.callbacks.onReady?.(message);
        if (this.sessionId === null) {
          // First ready for this socket: join the room and start clock probes.
          // A follow-up authenticated session:ready only refreshes identity.
          this.setSession(message.clientId);
          this.emitStatus("connected", 0, null);
          this.sendMessage({
            type: "room:join",
            roomId: this.roomId,
          });
          this.sendClockProbes();
        }
        break;
      case "time:pong":
        this.handleTimePong(message);
        break;
      case "room:state":
        this.callbacks.onRoomState?.(message);
        break;
      case "playback:sync":
        this.callbacks.onPlaybackSync?.(message);
        break;
      case "queue:state":
        this.callbacks.onQueueState?.(message);
        break;
      case "error":
      case "error:forbidden":
      case "error:rate_limited":
        this.callbacks.onServerError?.(message);
        break;
      case "error:unauthorized":
        this.handleAuthError(message);
        break;
      case "room:left":
        break;
    }
  }

  /**
   * The server rejected the auth ticket (or does not support auth yet).
   * Surface an auth-required state without scheduling an automatic reconnect;
   * the app refetches a ticket and recreates the client.
   */
  private handleAuthError(message: ErrorMessage): void {
    this.awaitingAuth = false;
    this.authRejected = true;
    this.callbacks.onServerError?.(message);
    this.callbacks.onAuthRequired?.();
    this.setSession(null);
    this.emitStatus("auth_required", this.reconnectAttempt, message.message ?? null);
    // Close the socket; the app refetches a ticket and recreates the client.
    // onclose sees authRejected and does not schedule a reconnect.
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      try {
        socket.close();
      } catch {
        // Already closing or closed.
      }
    }
  }

  private sendClockProbes(): void {
    this.pendingPings = [];
    this.pingSamples = [];
    for (let index = 0; index < CLOCK_PROBE_COUNT; index += 1) {
      const clientSentAt = this.now();
      this.pendingPings.push(clientSentAt);
      this.sendMessage({
        type: "time:ping",
        clientSentAt,
      });
    }
  }

  private handleTimePong(message: TimePongMessage): void {
    const index = this.pendingPings.indexOf(message.clientSentAt);
    if (index < 0) {
      return;
    }
    this.pendingPings.splice(index, 1);
    const sample = computeClockSample({
      clientSentAt: message.clientSentAt,
      serverRecvAt: message.serverRecvAt,
      serverSentAt: message.serverSentAt,
      clientReceivedAt: this.now(),
    });
    this.pingSamples.push(sample);
    const best = selectBestClockSample(this.pingSamples);
    if (best) {
      this.callbacks.onCalibration?.(best);
    }
  }

  private sendMessage(message: ClientMessage): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== this.WebSocketImpl.OPEN) {
      return false;
    }
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  private handleDisconnect(reason: string | null): void {
    if (this.destroyed) {
      return;
    }
    this.clearReconnectTimer();
    this.awaitingAuth = false;
    this.setSession(null);
    this.reconnectAttempt += 1;

    if (this.reconnectAttempt > RECONNECT_MAX_ATTEMPTS) {
      this.reconnectAttempt = RECONNECT_MAX_ATTEMPTS;
      this.emitStatus(
        "disconnected",
        RECONNECT_MAX_ATTEMPTS,
        reason ??
          `Automatic reconnection stopped after ${RECONNECT_MAX_ATTEMPTS} attempts.`,
      );
      return;
    }

    const attempt = this.reconnectAttempt;
    this.emitStatus("reconnecting", attempt, reason);
    const delay = reconnectDelayMs(attempt);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.destroyed) {
        return;
      }
      this.openSocket("reconnecting");
    }, delay);
  }

  private setSession(clientId: string | null): void {
    if (this.sessionId === clientId) {
      return;
    }
    this.sessionId = clientId;
    this.callbacks.onSession?.(clientId);
  }

  private emitStatus(
    status: SyncStatus,
    attempt: number,
    reason: string | null,
  ): void {
    this.callbacks.onStatus?.(status, { attempt, reason });
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
