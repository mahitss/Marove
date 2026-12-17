"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getSyncEnv } from "./env";
import type { ClockCalibration } from "./ntp";
import type { PlaybackAction, PlaybackState } from "./playback";
import { SyncClient, type SyncStatus } from "./sync-client";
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
  | "unconfigured";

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
};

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
      // Resolve outside the synchronous effect body to avoid cascading
      // renders; the initial snapshot already reads "connecting".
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

    const client = new SyncClient({
      url: env.syncUrl,
      roomId,
      onStatus: (status: SyncStatus, info) => {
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
          // Host status is derived only from the current live session ID
          // against a fresh server room:state snapshot. Drop any calibration
          // from the previous connection so the badge re-calibrates honestly.
          roomState: null,
          calibration: clientId ? previous.calibration : null,
          serverError: clientId ? null : previous.serverError,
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
    });

    clientRef.current = client;
    client.start();

    return () => {
      disposed = true;
      client.destroy();
      if (clientRef.current === client) {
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
