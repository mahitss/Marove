import type { ClockCalibration } from "./ntp";
import { computeClockSample, selectBestClockSample } from "./ntp";
import type { PlaybackAction } from "./playback";
import type {
  ClientMessage,
  ErrorMessage,
  PlaybackControlMessage,
  PlaybackSyncMessage,
  RoomStateMessage,
  ServerMessage,
  TimePongMessage,
} from "./sync-protocol";
import {
  CLOCK_PROBE_COUNT,
  RECONNECT_MAX_ATTEMPTS,
  parseServerMessage,
  reconnectDelayMs,
} from "./sync-protocol";
import { isValidYouTubeVideoId } from "./youtube";

export type SyncStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected";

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
  onServerError?: (message: ErrorMessage) => void;
};

export type SyncClientOptions = SyncClientCallbacks & {
  url: string;
  roomId: string;
  WebSocketImpl?: typeof WebSocket;
  now?: () => number;
};

/**
 * Typed WebSocket sync client for the MAROVE hub.
 *
 * Responsibilities:
 * - send room:join after session:ready and re-join after reconnects
 * - NTP-style calibration with 3 time:ping probes on every connect
 * - bounded exponential-backoff reconnect on unexpected disconnect
 * - clean teardown via destroy() -> socket.close()
 */
export class SyncClient {
  private readonly url: string;
  private readonly roomId: string;
  private readonly callbacks: SyncClientCallbacks;
  private readonly WebSocketImpl: typeof WebSocket;
  private readonly now: () => number;

  private socket: WebSocket | null = null;
  private destroyed = false;
  private sessionId: string | null = null;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingPings: number[] = [];
  private pingSamples: ClockCalibration[] = [];

  constructor(options: SyncClientOptions) {
    this.url = options.url;
    this.roomId = options.roomId;
    this.WebSocketImpl = options.WebSocketImpl ?? WebSocket;
    this.now = options.now ?? (() => Date.now());
    this.callbacks = {
      onStatus: options.onStatus,
      onSession: options.onSession,
      onCalibration: options.onCalibration,
      onRoomState: options.onRoomState,
      onPlaybackSync: options.onPlaybackSync,
      onServerError: options.onServerError,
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

  /** Sends a host playback command. The server remains the authorizer. */
  sendControl(
    action: PlaybackAction,
    position: number,
    videoId?: string,
  ): boolean {
    if (!Number.isFinite(position) || position < 0) {
      return false;
    }
    if (videoId !== undefined && !isValidYouTubeVideoId(videoId)) {
      return false;
    }
    if (
      !this.socket ||
      this.socket.readyState !== this.WebSocketImpl.OPEN ||
      this.sessionId === null
    ) {
      return false;
    }
    const message: PlaybackControlMessage = {
      type: "playback:control",
      action,
      position,
    };
    if (videoId !== undefined) {
      message.videoId = videoId;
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
    this.emitStatus(status, this.reconnectAttempt, null);

    let socket: WebSocket;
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
      // The server sends session:ready immediately after the upgrade; the
      // client waits for it before joining the room or running clock probes.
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
      this.setSession(null);
      this.handleDisconnect(event.reason || null);
    };
  }

  private handleMessage(message: ServerMessage): void {
    switch (message.type) {
      case "session:ready":
        this.reconnectAttempt = 0;
        this.setSession(message.clientId);
        this.emitStatus("connected", 0, null);
        this.sendMessage({
          type: "room:join",
          roomId: this.roomId,
        });
        this.sendClockProbes();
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
      case "error":
      case "error:forbidden":
        this.callbacks.onServerError?.(message);
        break;
      case "room:left":
        break;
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
