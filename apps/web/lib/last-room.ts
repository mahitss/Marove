import { isValidRoomCode, normalizeRoomCode } from "./room-code.ts";
import { isValidYouTubeVideoId } from "./youtube.ts";

export const LAST_ROOM_STORAGE_KEY = "marove:last-room";
/** Keep the last active room resumable for 12 hours after last activity. */
export const LAST_ROOM_TTL_MS = 1000 * 60 * 60 * 12;

export type RoomPanelTab = "queue" | "listeners";

export type LastRoomState = {
  roomCode: string;
  path: string;
  activeTab: RoomPanelTab;
  videoId?: string;
  updatedAt: number;
};

/** Builds the canonical room route path from a validated room code. */
export function buildRoomPath(roomCode: string): string {
  return `/room/${roomCode}`;
}

/**
 * Determines whether landing on `/` should auto-redirect to the saved room.
 * Auto-resumes on cold starts and reloads (in both standalone PWA mode and
 * browser tabs) unless the user explicitly navigated to `/?home=1`.
 */
export function shouldAutoResumeLastRoom(
  search: string = "",
  _standalone: boolean = false,
): boolean {
  void _standalone;
  try {
    const params = new URLSearchParams(search);
    if (params.get("home") === "1") {
      return false;
    }
  } catch {
    // Ignore malformed query strings and allow auto-resume.
  }
  return true;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Reads the persisted last active room from localStorage. Returns null when
 * absent, malformed, invalid, or expired beyond LAST_ROOM_TTL_MS.
 */
export function readLastRoom(
  storage: StorageLike | null = defaultStorage(),
  now: number = Date.now(),
): LastRoomState | null {
  if (!storage) {
    return null;
  }
  let raw: string | null = null;
  try {
    raw = storage.getItem(LAST_ROOM_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    const rawCode = typeof parsed.roomCode === "string" ? parsed.roomCode : "";
    const roomCode = normalizeRoomCode(rawCode);
    if (!isValidRoomCode(roomCode)) {
      return null;
    }
    const updatedAt =
      typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt)
        ? parsed.updatedAt
        : 0;
    if (updatedAt <= 0 || now - updatedAt > LAST_ROOM_TTL_MS) {
      return null;
    }
    const activeTab: RoomPanelTab =
      parsed.activeTab === "listeners" ? "listeners" : "queue";
    const videoId =
      typeof parsed.videoId === "string" && isValidYouTubeVideoId(parsed.videoId)
        ? parsed.videoId
        : undefined;
    return {
      roomCode,
      path: buildRoomPath(roomCode),
      activeTab,
      ...(videoId ? { videoId } : {}),
      updatedAt,
    };
  } catch {
    return null;
  }
}

/**
 * Persists the active room code and basic UI state to localStorage so mobile
 * OS termination / PWA cold restarts can resume cleanly.
 */
export function saveLastRoom(
  state: {
    roomCode: string;
    activeTab?: RoomPanelTab;
    videoId?: string | null;
    updatedAt?: number;
  },
  storage: StorageLike | null = defaultStorage(),
): boolean {
  if (!storage) {
    return false;
  }
  const roomCode = normalizeRoomCode(state.roomCode);
  if (!isValidRoomCode(roomCode)) {
    return false;
  }
  const activeTab: RoomPanelTab =
    state.activeTab === "listeners" ? "listeners" : "queue";
  const videoId =
    state.videoId && isValidYouTubeVideoId(state.videoId)
      ? state.videoId
      : undefined;
  const payload: LastRoomState = {
    roomCode,
    path: buildRoomPath(roomCode),
    activeTab,
    ...(videoId ? { videoId } : {}),
    updatedAt:
      typeof state.updatedAt === "number" && Number.isFinite(state.updatedAt)
        ? state.updatedAt
        : Date.now(),
  };
  try {
    storage.setItem(LAST_ROOM_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

/** Clears the persisted last active room (called when explicitly leaving). */
export function clearLastRoom(
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(LAST_ROOM_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors in restricted browser contexts.
  }
}

/** Returns true when running as an installed standalone PWA. */
export function isStandaloneDisplayMode(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    if (window.matchMedia?.("(display-mode: standalone)").matches) {
      return true;
    }
  } catch {
    // Ignore matchMedia errors on older WebViews.
  }
  return (
    typeof navigator !== "undefined" &&
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}
