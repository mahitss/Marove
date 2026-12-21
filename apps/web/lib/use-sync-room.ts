"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeAuthChanged } from "./auth-events";
import { getSyncEnv } from "./env";
import type { ClockCalibration } from "./ntp";
import type { PlaybackAction, PlaybackState } from "./playback";
import {
  applyWsTicketResult,
  fetchWsTicket,
  wsTicketRetryDelayMs,
  type RoomAuthMode,
} from "./room-ticket";
import { SyncClient } from "./sync-client";
import type {
  ErrorMessage,
  PlaybackSyncMessage,
  QueueStateMessage,
  QueueVoteDirection,
  RoomStateMessage,
  SessionReadyMessage,
} from "./sync-protocol";
import { isQueueVoteDirection } from "./sync-protocol";
import { isValidDirectMediaUrl } from "./media";
import { isValidYouTubeVideoId } from "./youtube";

export type RoomConnectionStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "unconfigured"
  | "auth_required";

export type SyncRoomSnapshot = {
  status: RoomConnectionStatus;
  reconnectAttempt: number;
  statusReason: string | null;
  envError: string | null;
  /** Server-assigned client ID for the current live WebSocket session. */
  sessionId: string | null;
  /** Latest authoritative room snapshot from room:state. */
  roomState: RoomStateMessage | null;
  /** Latest authoritative queue snapshot from queue:state (null until received). */
  queue: QueueStateMessage | null;
  /** Latest authoritative playback snapshot (room:state or playback:sync). */
  playback: PlaybackState | null;
  calibration: ClockCalibration | null;
  serverError: ErrorMessage | null;
  /** Whether the session is authenticated (ticket exchanged) vs guest. */
  authenticated: boolean;
  /** Verified identity from the authenticated session:ready, if any. */
  userId: string | null;
  displayName: string | null;
  platformRole: string | null;
  /** Incremented whenever the app resumes from background, bfcache, or offline. */
  resumeCount: number;
};

const INITIAL_SNAPSHOT: SyncRoomSnapshot = {
  status: "connecting",
  reconnectAttempt: 0,
  statusReason: null,
  envError: null,
  sessionId: null,
  roomState: null,
  queue: null,
  playback: null,
  calibration: null,
  serverError: null,
  authenticated: false,
  userId: null,
  displayName: null,
  platformRole: null,
  resumeCount: 0,
};

export type SyncRoomController = {
  snapshot: SyncRoomSnapshot;
  sendControl: (
    action: PlaybackAction,
    position: number,
    videoId?: string,
    directMedia?: { url: string; title?: string },
  ) => boolean;
  sendQueueAdd: (videoId: string) => boolean;
  sendQueueAddDirect: (url: string, title?: string) => boolean;
  sendQueueVote: (itemId: string, direction: QueueVoteDirection) => boolean;
  sendQueueRemove: (itemId: string) => boolean;
  sendQueueSkip: () => boolean;
  reconnectNow: () => void;
};

/**
 * React adapter around SyncClient. Creates one client per room ID and tears it
 * down (socket.close + timers cleared) on unmount or room change.
 *
 * When the browser holds an authenticated session, a short-lived opaque WS
 * ticket is fetched from the BFF (/api/auth/ws-ticket) and exchanged as the
 * first WebSocket frame. When unauthenticated, the client connects as a
 * read-only guest.
 */
export function useSyncRoom(roomId: string | null): SyncRoomController {
  const [snapshot, setSnapshot] = useState<SyncRoomSnapshot>(INITIAL_SNAPSHOT);
  const clientRef = useRef<SyncClient | null>(null);

  useEffect(() => {
    if (!roomId) {
      return;
    }

    let disposed = false;
    const env = getSyncEnv();
    if (!env.ok) {
      Promise.resolve().then(() => {
        if (!disposed) {
          setSnapshot({
            ...INITIAL_SNAPSHOT,
            status: "unconfigured",
            envError: env.reason,
          });
        }
      });
      return () => {
        disposed = true;
      };
    }

    let currentClient: SyncClient | null = null;
    let currentMode: RoomAuthMode = "none";
    let authenticatedUserId: string | null = null;
    let retryAttempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let ticketRequestId = 0;

    let lastAppliedRev = 0;
    let lastTrackKey = "";
    // Clear any prior room's state when switching rooms.
    Promise.resolve().then(() => {
      if (!disposed) {
        setSnapshot({ ...INITIAL_SNAPSHOT });
      }
    });

    function clearRetryTimer(): void {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    }

    async function refreshTicket(options?: {
      forceReconnect?: boolean;
    }): Promise<void> {
      if (disposed) {
        return;
      }
      clearRetryTimer();
      const requestId = ticketRequestId + 1;
      ticketRequestId = requestId;
      const result = await fetchWsTicket();
      if (disposed || requestId !== ticketRequestId) {
        return;
      }
      const decision = applyWsTicketResult(currentMode, result, options);
      currentMode = decision.mode;
      if (decision.createClient) {
        createClient(decision.createClient.ticket);
      }
      if (decision.retry) {
        const attempt = retryAttempt;
        retryAttempt += 1;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          void refreshTicket();
        }, wsTicketRetryDelayMs(attempt));
      } else {
        retryAttempt = 0;
      }
    }

    function createClient(ticket: string | null): void {
      if (disposed) {
        return;
      }
      // Tear down any previous client (e.g. after an auth change or retry).
      if (currentClient) {
        currentClient.destroy();
        if (clientRef.current === currentClient) {
          clientRef.current = null;
        }
        currentClient = null;
      }
      authenticatedUserId = null;
      setSnapshot((previous) => ({
        ...previous,
        authenticated: false,
        userId: null,
        displayName: null,
        platformRole: null,
      }));
      const client = new SyncClient({
        url: (env as { ok: true; syncUrl: string }).syncUrl,
        roomId: roomId!,
        ticket: ticket ?? undefined,
        onStatus: (status, info) => {
          setSnapshot((previous) => ({
            ...previous,
            status,
            reconnectAttempt: info.attempt,
            statusReason: info.reason,
          }));
        },
        onSession: (clientId) => {
          lastAppliedRev = 0;
          lastTrackKey = "";
          setSnapshot((previous) => ({
            ...previous,
            sessionId: clientId,
            roomState: null,
            queue: null,
            calibration: clientId ? previous.calibration : null,
            serverError: clientId ? null : previous.serverError,
            ...(clientId === null
              ? {
                  authenticated: false,
                  userId: null,
                  displayName: null,
                  platformRole: null,
                }
              : {}),
          }));
        },
        onReady: (message: SessionReadyMessage) => {
          authenticatedUserId = message.authenticated
            ? (message.userId ?? null)
            : null;
          setSnapshot((previous) => ({
            ...previous,
            authenticated: message.authenticated,
            userId: message.userId ?? null,
            displayName: message.displayName ?? null,
            platformRole: message.platformRole ?? null,
          }));
        },
        onQueueState: (message: QueueStateMessage) => {
          setSnapshot((previous) => ({ ...previous, queue: message }));
        },
        onCalibration: (calibration) => {
          setSnapshot((previous) => ({ ...previous, calibration }));
        },
        onRoomState: (message: RoomStateMessage) => {
          const localTs = Date.now();
          const trackKey =
            message.playback.sourceType === "direct"
              ? `direct:${message.playback.url ?? ""}`
              : `yt:${message.playback.videoId ?? ""}`;
          const isStalePlayback =
            lastAppliedRev > 0 &&
            trackKey === lastTrackKey &&
            message.revision <= lastAppliedRev;
          console.log(
            `[sync-ws] recv room:state action=${message.playback.action} rev=${message.revision} pos=${message.playback.position.toFixed(2)} deltaMs=${localTs - message.serverTs}${isStalePlayback ? " (deduped)" : ""}`,
          );
          if (!isStalePlayback) {
            lastAppliedRev = message.revision;
            lastTrackKey = trackKey;
          }
          setSnapshot((previous) => ({
            ...previous,
            roomState: message,
            playback: isStalePlayback ? previous.playback : message.playback,
          }));
        },
        onPlaybackSync: (message: PlaybackSyncMessage) => {
          const localTs = Date.now();
          const trackKey =
            message.sourceType === "direct"
              ? `direct:${message.url ?? ""}`
              : message.videoId
                ? `yt:${message.videoId}`
                : lastTrackKey;
          const isStaleRev =
            lastAppliedRev > 0 &&
            trackKey === lastTrackKey &&
            message.revision < lastAppliedRev;
          const isDuplicateZeroOverwrite =
            lastAppliedRev > 0 &&
            trackKey === lastTrackKey &&
            message.revision === lastAppliedRev &&
            message.position === 0;
          if (isStaleRev || isDuplicateZeroOverwrite) {
            console.log(
              `[sync-ws] ignored stale ${message.action} rev=${message.revision} pos=${message.position.toFixed(2)} (lastRev=${lastAppliedRev})`,
            );
            return;
          }
          lastAppliedRev = Math.max(lastAppliedRev, message.revision);
          lastTrackKey = trackKey;
          console.log(
            `[sync-ws] recv ${message.action} rev=${message.revision} pos=${message.position.toFixed(2)} deltaMs=${localTs - message.serverTs}`,
          );
          setSnapshot((previous) => {
            const playback: PlaybackState = {
              action: message.action,
              position: message.position,
              startAtServerTs: message.startAtServerTs,
            };
            if (message.sourceType === "direct" && message.url) {
              playback.sourceType = "direct";
              playback.url = message.url;
              if (message.title) {
                playback.title = message.title;
              }
            } else {
              const candidateVideoId =
                message.videoId ??
                (previous.playback?.sourceType === "direct"
                  ? undefined
                  : previous.playback?.videoId);
              if (candidateVideoId && isValidYouTubeVideoId(candidateVideoId)) {
                playback.videoId = candidateVideoId;
                playback.sourceType = "youtube";
              } else if (
                previous.playback?.sourceType === "direct" &&
                previous.playback.url
              ) {
                playback.sourceType = "direct";
                playback.url = previous.playback.url;
                if (previous.playback.title) {
                  playback.title = previous.playback.title;
                }
              }
            }
            return {
              ...previous,
              playback,
              roomState: previous.roomState
                ? {
                    ...previous.roomState,
                    revision: Math.max(
                      previous.roomState.revision,
                      message.revision,
                    ),
                    playback,
                  }
                : previous.roomState,
            };
          });
        },
        onServerError: (error: ErrorMessage) => {
          setSnapshot((previous) => ({ ...previous, serverError: error }));
        },
        onAuthRequired: () => {
          // The ticket was rejected or the server does not support auth yet.
          // Drop the rejected client and mint a fresh ticket; if the browser
          // is unauthenticated, fall back to read-only guest mode.
          setSnapshot((previous) => ({
            ...previous,
            status: "auth_required",
            authenticated: false,
            userId: null,
            displayName: null,
            platformRole: null,
          }));
          currentMode = "none";
          authenticatedUserId = null;
          ticketRequestId += 1;
          if (currentClient) {
            currentClient.destroy();
            if (clientRef.current === currentClient) {
              clientRef.current = null;
            }
            currentClient = null;
          }
          void refreshTicket({ forceReconnect: true });
        },
      });

      clientRef.current = client;
      currentClient = client;
      client.start();
    }

    const unsubscribeAuth = subscribeAuthChanged((detail) => {
      if (disposed) {
        return;
      }
      if (detail.authenticated) {
        if (currentMode === "authenticated") {
          if (
            authenticatedUserId === null ||
            authenticatedUserId === detail.userId
          ) {
            return;
          }
          void refreshTicket({ forceReconnect: true });
          return;
        }
        void refreshTicket();
        return;
      }
      if (currentMode === "guest" || currentMode === "none") {
        return;
      }
      void refreshTicket();
    });

    let lastResumeAt = 0;
    let backgrounded = false;
    const RESUME_COALESCE_MS = 250;

    const handleResume = () => {
      if (disposed) {
        return;
      }
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      const now = Date.now();
      if (now - lastResumeAt < RESUME_COALESCE_MS) {
        return;
      }
      lastResumeAt = now;
      backgrounded = false;

      // Prompt the player to re-align against the latest synced timestamp.
      setSnapshot((previous) => ({
        ...previous,
        resumeCount: previous.resumeCount + 1,
      }));

      if (currentMode === "authenticated") {
        if (currentClient?.isOpen()) {
          currentClient.resume();
        } else {
          // Single-use WS tickets cannot be replayed after a drop; mint a
          // fresh ticket so reconnect succeeds on the first attempt.
          void refreshTicket({ forceReconnect: true });
        }
        return;
      }

      if (currentClient?.isOpen()) {
        currentClient.resume();
        void refreshTicket();
      } else {
        void refreshTicket({ forceReconnect: true });
      }
    };

    const onVisibilityChange = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        backgrounded = true;
        return;
      }
      handleResume();
    };
    const onPageHide = () => {
      backgrounded = true;
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted || backgrounded) {
        handleResume();
      }
    };
    const onOnline = () => {
      handleResume();
    };
    const onBeforeUnload = () => {
      if (currentClient) {
        currentClient.destroy();
        if (clientRef.current === currentClient) {
          clientRef.current = null;
        }
        currentClient = null;
      }
    };

    window.addEventListener("focus", handleResume);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibilityChange);

    void refreshTicket();

    return () => {
      disposed = true;
      ticketRequestId += 1;
      clearRetryTimer();
      unsubscribeAuth();
      window.removeEventListener("focus", handleResume);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (currentClient) {
        currentClient.destroy();
      }
      if (clientRef.current === currentClient) {
        clientRef.current = null;
      }
    };
  }, [roomId]);

  const setLocalError = useCallback((code: string, message: string) => {
    setSnapshot((previous) => ({
      ...previous,
      serverError: { type: "error", code, message },
    }));
  }, []);

  const clearServerError = useCallback(() => {
    setSnapshot((previous) =>
      previous.serverError ? { ...previous, serverError: null } : previous,
    );
  }, []);

  const sendControl = useCallback(
    (
      action: PlaybackAction,
      position: number,
      videoId?: string,
      directMedia?: { url: string; title?: string },
    ): boolean => {
      if (!Number.isFinite(position) || position < 0) {
        setLocalError(
          "invalid_position",
          "Playback position must be a finite, non-negative number.",
        );
        return false;
      }
      if (directMedia) {
        if (!isValidDirectMediaUrl(directMedia.url)) {
          setLocalError(
            "invalid_media_url",
            "Direct media URL must be a valid http(s) URL.",
          );
          return false;
        }
      } else if (videoId !== undefined && !isValidYouTubeVideoId(videoId)) {
        setLocalError(
          "invalid_video_id",
          "Video ID must be an exact 11-character YouTube video ID.",
        );
        return false;
      }
      const client = clientRef.current;
      console.log(
        `[sync-ws] sent ${action} pos=${position.toFixed(2)} localTs=${Date.now()}${
          directMedia ? ` url=${directMedia.url}` : videoId ? ` videoId=${videoId}` : ""
        }`,
      );
      if (
        !client ||
        !client.sendControl(action, position, videoId, directMedia)
      ) {
        setLocalError("offline", "Not connected to the sync server.");
        return false;
      }
      clearServerError();
      return true;
    },
    [clearServerError, setLocalError],
  );

  const sendQueueAdd = useCallback(
    (videoId: string): boolean => {
      if (!isValidYouTubeVideoId(videoId)) {
        setLocalError(
          "invalid_video_id",
          "Video ID must be an exact 11-character YouTube video ID.",
        );
        return false;
      }
      const client = clientRef.current;
      if (!client || !client.sendQueueAdd(videoId)) {
        setLocalError("offline", "Not connected to the sync server.");
        return false;
      }
      clearServerError();
      return true;
    },
    [clearServerError, setLocalError],
  );

  const sendQueueAddDirect = useCallback(
    (url: string, title?: string): boolean => {
      if (!isValidDirectMediaUrl(url)) {
        setLocalError(
          "invalid_media_url",
          "Direct media URL must be a valid http(s) URL.",
        );
        return false;
      }
      const client = clientRef.current;
      if (!client || !client.sendQueueAddDirect(url, title)) {
        setLocalError("offline", "Not connected to the sync server.");
        return false;
      }
      clearServerError();
      return true;
    },
    [clearServerError, setLocalError],
  );

  const sendQueueVote = useCallback(
    (itemId: string, direction: QueueVoteDirection): boolean => {
      if (itemId.trim() === "" || !isQueueVoteDirection(direction)) {
        setLocalError("invalid_vote", "Direction must be up or down.");
        return false;
      }
      const client = clientRef.current;
      if (!client || !client.sendQueueVote(itemId, direction)) {
        setLocalError("offline", "Not connected to the sync server.");
        return false;
      }
      clearServerError();
      return true;
    },
    [clearServerError, setLocalError],
  );

  const sendQueueRemove = useCallback(
    (itemId: string): boolean => {
      if (itemId.trim() === "") {
        setLocalError("invalid_item", "Queue item is missing an ID.");
        return false;
      }
      const client = clientRef.current;
      if (!client || !client.sendQueueRemove(itemId)) {
        setLocalError("offline", "Not connected to the sync server.");
        return false;
      }
      clearServerError();
      return true;
    },
    [clearServerError, setLocalError],
  );

  const sendQueueSkip = useCallback((): boolean => {
    const client = clientRef.current;
    if (!client || !client.sendQueueSkip()) {
      setLocalError("offline", "Not connected to the sync server.");
      return false;
    }
    clearServerError();
    return true;
  }, [clearServerError, setLocalError]);

  const reconnectNow = useCallback(() => {
    clientRef.current?.reconnectNow();
  }, []);

  return {
    snapshot,
    sendControl,
    sendQueueAdd,
    sendQueueAddDirect,
    sendQueueVote,
    sendQueueRemove,
    sendQueueSkip,
    reconnectNow,
  };
}
