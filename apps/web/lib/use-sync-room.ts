"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getSyncEnv } from "./env";
import type { ClockCalibration } from "./ntp";
import type { PlaybackAction, PlaybackState } from "./playback";
import { SyncClient } from "./sync-client";
import type {
  ErrorMessage,
  PlaybackSyncMessage,
  RoomStateMessage,
} from "./sync-protocol";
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
  /** Latest authoritative playback snapshot (room:state or playback:sync). */
  playback: PlaybackState | null;
  calibration: ClockCalibration | null;
  serverError: ErrorMessage | null;
  /** Whether the session is authenticated (ticket exchanged) vs guest. */
  authenticated: boolean;
};

const INITIAL_SNAPSHOT: SyncRoomSnapshot = {
  status: "connecting",
  reconnectAttempt: 0,
  statusReason: null,
  envError: null,
  sessionId: null,
  roomState: null,
  playback: null,
  calibration: null,
  serverError: null,
  authenticated: false,
};

const WS_TICKET_PATH = "/api/auth/ws-ticket";

export type SyncRoomController = {
  snapshot: SyncRoomSnapshot;
  sendControl: (
    action: PlaybackAction,
    position: number,
    videoId?: string,
  ) => boolean;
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

    async function init(): Promise<void> {
      if (disposed) {
        return;
      }
      const ticket = await fetchTicket();
      createClient(ticket ?? null);
    }

    function createClient(ticket: string | null): void {
      if (disposed) {
        return;
      }
      // Tear down any previous client (e.g. after an auth-required retry).
      if (currentClient) {
        currentClient.destroy();
        if (clientRef.current === currentClient) {
          clientRef.current = null;
        }
      }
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
          setSnapshot((previous) => ({
            ...previous,
            sessionId: clientId,
            roomState: null,
            calibration: clientId ? previous.calibration : null,
            serverError: clientId ? null : previous.serverError,
            authenticated: clientId !== null && ticket !== null,
          }));
        },
        onCalibration: (calibration) => {
          setSnapshot((previous) => ({ ...previous, calibration }));
        },
        onRoomState: (message: RoomStateMessage) => {
          setSnapshot((previous) => ({
            ...previous,
            roomState: message,
            playback: message.playback,
          }));
        },
        onPlaybackSync: (message: PlaybackSyncMessage) => {
          const playback: PlaybackState = {
            action: message.action,
            position: message.position,
            startAtServerTs: message.startAtServerTs,
          };
          if (message.videoId) {
            playback.videoId = message.videoId;
          }
          setSnapshot((previous) => ({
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
          }));
        },
        onServerError: (error: ErrorMessage) => {
          setSnapshot((previous) => ({ ...previous, serverError: error }));
        },
        onAuthRequired: () => {
          // The ticket was rejected or the server does not support auth yet.
          // Re-fetch a fresh ticket; if the browser is unauthenticated, fall
          // back to read-only guest mode.
          setSnapshot((previous) => ({
            ...previous,
            status: "auth_required",
            authenticated: false,
          }));
          void handleAuthRequired();
        },
      });

      clientRef.current = client;
      currentClient = client;
      client.start();
    }

    async function fetchTicket(): Promise<string | null> {
      try {
        const response = await fetch(WS_TICKET_PATH, {
          method: "POST",
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
        if (response.status === 401) {
          return null; // unauthenticated → guest mode
        }
        if (!response.ok) {
          return null; // sync service issue → guest mode
        }
        const payload = await response.json();
        if (
          payload &&
          typeof payload === "object" &&
          typeof (payload as { ticket?: unknown }).ticket === "string"
        ) {
          return (payload as { ticket: string }).ticket;
        }
        return null;
      } catch {
        return null; // network issue → guest mode
      }
    }

    async function handleAuthRequired(): Promise<void> {
      if (disposed) {
        return;
      }
      const ticket = await fetchTicket();
      if (disposed) {
        return;
      }
      if (ticket === null) {
        // Still unauthenticated → guest mode; recreate client without ticket.
        createClient(null);
        return;
      }
      createClient(ticket);
    }

    init();

    return () => {
      disposed = true;
      if (currentClient) {
        currentClient.destroy();
      }
      if (clientRef.current === currentClient) {
        clientRef.current = null;
      }
    };
  }, [roomId]);

  const sendControl = useCallback(
    (action: PlaybackAction, position: number, videoId?: string): boolean => {
      if (!Number.isFinite(position) || position < 0) {
        setSnapshot((previous) => ({
          ...previous,
          serverError: {
            type: "error",
            code: "invalid_position",
            message: "Playback position must be a finite, non-negative number.",
          },
        }));
        return false;
      }
      if (videoId !== undefined && !isValidYouTubeVideoId(videoId)) {
        setSnapshot((previous) => ({
          ...previous,
          serverError: {
            type: "error",
            code: "invalid_video_id",
            message: "Video ID must be an exact 11-character YouTube video ID.",
          },
        }));
        return false;
      }
      const client = clientRef.current;
      if (!client || !client.sendControl(action, position, videoId)) {
        setSnapshot((previous) => ({
          ...previous,
          serverError: {
            type: "error",
            code: "offline",
            message: "Not connected to the sync server.",
          },
        }));
        return false;
      }
      setSnapshot((previous) =>
        previous.serverError ? { ...previous, serverError: null } : previous,
      );
      return true;
    },
    [],
  );

  const reconnectNow = useCallback(() => {
    clientRef.current?.reconnectNow();
  }, []);

  return { snapshot, sendControl, reconnectNow };
}
