import type { PlaybackAction, PlaybackState } from "./playback";

/**
 * Client-side mirror of apps/server/internal/hub/protocol.go.
 *
 * Message `type` values and JSON field names must stay in exact sync with the
 * Go protocol. Unknown fields from the server are ignored; malformed messages
 * are dropped rather than thrown into React state.
 *
 * This module intentionally has runtime-import-free dependencies so the pure
 * protocol parser and backoff math can run under `node --test` directly.
 */
export const PROTOCOL_TYPES = {
  sessionReady: "session:ready",
  timePing: "time:ping",
  timePong: "time:pong",
  roomJoin: "room:join",
  roomLeave: "room:leave",
  roomLeft: "room:left",
  roomState: "room:state",
  playbackControl: "playback:control",
  playbackSync: "playback:sync",
  authExchange: "auth:exchange",
  error: "error",
  errorForbidden: "error:forbidden",
  errorUnauthenticated: "error:unauthenticated",
} as const;

export type SessionReadyMessage = {
  type: "session:ready";
  clientId: string;
  serverTs: number;
};

export type TimePongMessage = {
  type: "time:pong";
  clientSentAt: number;
  serverRecvAt: number;
  serverSentAt: number;
};

export type ErrorMessage = {
  type: "error" | "error:forbidden" | "error:unauthenticated";
  code?: string;
  message: string;
};

export type RoomLeftMessage = {
  type: "room:left";
  roomId: string;
};

export type RoomStateMessage = {
  type: "room:state";
  roomId: string;
  revision: number;
  hostId: string;
  participants: string[];
  playback: PlaybackState;
  serverTs: number;
};

export type PlaybackSyncMessage = {
  type: "playback:sync";
  roomId: string;
  revision: number;
  action: PlaybackAction;
  position: number;
  startAtServerTs: number;
  senderId: string;
  serverTs: number;
  videoId?: string;
};

export type ServerMessage =
  | SessionReadyMessage
  | TimePongMessage
  | ErrorMessage
  | RoomLeftMessage
  | RoomStateMessage
  | PlaybackSyncMessage;
export type TimePingMessage = {
  type: "time:ping";
  clientSentAt: number;
};

export type AuthExchangeMessage = {
  type: "auth:exchange";
  ticket: string;
};

export type RoomJoinMessage = {
  type: "room:join";
  roomId: string;
};

export type RoomLeaveMessage = {
  type: "room:leave";
  roomId?: string;
};

export type PlaybackControlMessage = {
  type: "playback:control";
  action: PlaybackAction;
  position: number;
  videoId?: string;
};

export type ClientMessage =
  | AuthExchangeMessage
  | TimePingMessage
  | RoomJoinMessage
  | RoomLeaveMessage
  | PlaybackControlMessage;

export const CLOCK_PROBE_COUNT = 3;
export const RECONNECT_BASE_DELAY_MS = 500;
export const RECONNECT_MAX_DELAY_MS = 8000;
export const RECONNECT_MAX_ATTEMPTS = 5;

/** Bounded exponential backoff: 500, 1000, 2000, 4000, 8000 ms. */
export function reconnectDelayMs(attempt: number): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const exponent = Math.min(safeAttempt - 1, 10);
  return Math.min(
    RECONNECT_MAX_DELAY_MS,
    RECONNECT_BASE_DELAY_MS * 2 ** exponent,
  );
}

// Mirrors YOUTUBE_VIDEO_ID_PATTERN in lib/youtube.ts. Keep both exact.
const STRICT_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isValidVideoId(value: unknown): value is string {
  return typeof value === "string" && STRICT_VIDEO_ID_PATTERN.test(value);
}

export function isPlaybackAction(value: unknown): value is PlaybackAction {
  return value === "play" || value === "pause" || value === "seek";
}

function parsePlaybackState(value: unknown): PlaybackState | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    !isPlaybackAction(value.action) ||
    !isFiniteNumber(value.position) ||
    value.position < 0 ||
    !isFiniteNumber(value.startAtServerTs) ||
    value.startAtServerTs < 0
  ) {
    return null;
  }
  const playback: PlaybackState = {
    action: value.action,
    position: value.position,
    startAtServerTs: value.startAtServerTs,
  };
  if (isValidVideoId(value.videoId)) {
    playback.videoId = value.videoId;
  }
  return playback;
}

/**
 * Validates and parses a raw text frame from the Go hub. Returns null for
 * unknown, malformed, or unsafe payloads.
 */
export function parseServerMessage(raw: string): ServerMessage | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(decoded) || typeof decoded.type !== "string") {
    return null;
  }

  switch (decoded.type) {
    case PROTOCOL_TYPES.sessionReady: {
      if (
        !isNonEmptyString(decoded.clientId) ||
        !isFiniteNumber(decoded.serverTs)
      ) {
        return null;
      }
      return {
        type: "session:ready",
        clientId: decoded.clientId,
        serverTs: decoded.serverTs,
      };
    }
    case PROTOCOL_TYPES.timePong: {
      if (
        !isFiniteNumber(decoded.clientSentAt) ||
        !isFiniteNumber(decoded.serverRecvAt) ||
        !isFiniteNumber(decoded.serverSentAt)
      ) {
        return null;
      }
      return {
        type: "time:pong",
        clientSentAt: decoded.clientSentAt,
        serverRecvAt: decoded.serverRecvAt,
        serverSentAt: decoded.serverSentAt,
      };
    }
    case PROTOCOL_TYPES.roomState: {
      if (
        !isNonEmptyString(decoded.roomId) ||
        !isFiniteNumber(decoded.revision) ||
        decoded.revision < 0 ||
        !isNonEmptyString(decoded.hostId) ||
        !Array.isArray(decoded.participants) ||
        !decoded.participants.every((id) => typeof id === "string") ||
        !isFiniteNumber(decoded.serverTs)
      ) {
        return null;
      }
      const playback = parsePlaybackState(decoded.playback);
      if (!playback) {
        return null;
      }
      return {
        type: "room:state",
        roomId: decoded.roomId,
        revision: decoded.revision,
        hostId: decoded.hostId,
        participants: decoded.participants as string[],
        playback,
        serverTs: decoded.serverTs,
      };
    }
    case PROTOCOL_TYPES.playbackSync: {
      if (
        !isNonEmptyString(decoded.roomId) ||
        !isFiniteNumber(decoded.revision) ||
        decoded.revision < 0 ||
        !isPlaybackAction(decoded.action) ||
        !isFiniteNumber(decoded.position) ||
        decoded.position < 0 ||
        !isFiniteNumber(decoded.startAtServerTs) ||
        decoded.startAtServerTs < 0 ||
        !isNonEmptyString(decoded.senderId) ||
        !isFiniteNumber(decoded.serverTs)
      ) {
        return null;
      }
      const message: PlaybackSyncMessage = {
        type: "playback:sync",
        roomId: decoded.roomId,
        revision: decoded.revision,
        action: decoded.action,
        position: decoded.position,
        startAtServerTs: decoded.startAtServerTs,
        senderId: decoded.senderId,
        serverTs: decoded.serverTs,
      };
      if (isValidVideoId(decoded.videoId)) {
        message.videoId = decoded.videoId;
      }
      return message;
    }
    case PROTOCOL_TYPES.error:
    case PROTOCOL_TYPES.errorForbidden:
    case PROTOCOL_TYPES.errorUnauthenticated: {
      if (typeof decoded.message !== "string") {
        return null;
      }
      const message: ErrorMessage = {
        type: decoded.type as ErrorMessage["type"],
        message: decoded.message,
      };
      if (typeof decoded.code === "string" && decoded.code.length > 0) {
        message.code = decoded.code;
      }
      return message;
    }
    case PROTOCOL_TYPES.roomLeft: {
      if (!isNonEmptyString(decoded.roomId)) {
        return null;
      }
      return { type: "room:left", roomId: decoded.roomId };
    }
    default:
      return null;
  }
}
