import { isValidDirectMediaUrl } from "./media.ts";
import { supabaseAnonKey, supabaseBaseUrl } from "./supabase/rest.ts";
import { extractYouTubeVideoId, isValidYouTubeVideoId } from "./youtube.ts";

export const MAX_PLAYLIST_NAME_LENGTH = 120;
export const MAX_PLAYLIST_TITLE_LENGTH = 200;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PlaylistItem {
  id: string;
  playlistId: string;
  videoId: string;
  sourceType?: "youtube" | "direct";
  mediaUrl?: string;
  title: string;
  position: number;
  createdAt: string;
}

export interface Playlist {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  items: PlaylistItem[];
}

export interface PlaylistError {
  error: string;
  status: number;
}

export interface PlaylistRequestOptions {
  accessToken: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  anonKey?: string;
}

export function isValidUuid(value: string): boolean {
  return UUID_PATTERN.test(value.trim());
}

export function validatePlaylistName(
  raw: unknown,
): { ok: true; name: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "Playlist name is required." };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Playlist name cannot be empty." };
  }
  if (trimmed.length > MAX_PLAYLIST_NAME_LENGTH) {
    return {
      ok: false,
      error: `Playlist name must be at most ${MAX_PLAYLIST_NAME_LENGTH} characters.`,
    };
  }
  return { ok: true, name: trimmed };
}

export function sanitizePlaylistTitle(raw: unknown, videoId: string): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim().slice(0, MAX_PLAYLIST_TITLE_LENGTH);
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return `YouTube · ${videoId}`;
}

export function validatePlaylistItemInput(raw: {
  urlOrId?: unknown;
  videoId?: unknown;
  sourceType?: unknown;
  mediaUrl?: unknown;
  url?: unknown;
  title?: unknown;
}):
  | {
      ok: true;
      sourceType: "youtube" | "direct";
      videoId: string | null;
      mediaUrl: string | null;
      title: string;
    }
  | { ok: false; error: string } {
  if (raw.sourceType === "direct") {
    const candidateUrl =
      typeof raw.mediaUrl === "string"
        ? raw.mediaUrl
        : typeof raw.url === "string"
          ? raw.url
          : "";
    if (!isValidDirectMediaUrl(candidateUrl)) {
      return {
        ok: false,
        error: "Direct media URL must be a valid http(s) URL.",
      };
    }
    const cleanUrl = candidateUrl.trim();
    const derivedTitle =
      typeof raw.title === "string" && raw.title.trim().length > 0
        ? raw.title.trim().slice(0, MAX_PLAYLIST_TITLE_LENGTH)
        : "Uploaded media";
    return {
      ok: true,
      sourceType: "direct",
      videoId: null,
      mediaUrl: cleanUrl,
      title: derivedTitle,
    };
  }
  const candidate =
    typeof raw.videoId === "string"
      ? raw.videoId
      : typeof raw.urlOrId === "string"
        ? raw.urlOrId
        : "";
  const videoId = extractYouTubeVideoId(candidate);
  if (!videoId || !isValidYouTubeVideoId(videoId)) {
    return {
      ok: false,
      error: "Enter a valid YouTube URL or an 11-character video ID.",
    };
  }
  return {
    ok: true,
    sourceType: "youtube",
    videoId,
    mediaUrl: null,
    title: sanitizePlaylistTitle(raw.title, videoId),
  };
}

async function readSupabaseErrorMessage(
  response: Response,
  fallback: string,
): Promise<string> {
  try {
    const raw = (await response.json()) as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof raw.message === "string" && raw.message.trim().length > 0) {
      parts.push(raw.message.trim());
    }
    if (typeof raw.details === "string" && raw.details.trim().length > 0) {
      parts.push(raw.details.trim());
    }
    if (typeof raw.hint === "string" && raw.hint.trim().length > 0) {
      parts.push(raw.hint.trim());
    }
    if (parts.length > 0) {
      const code =
        typeof raw.code === "string" && raw.code.trim().length > 0
          ? ` (${raw.code.trim()})`
          : "";
      return `${parts.join(" — ")}${code}`;
    }
  } catch {
    // Fall back to generic error code when body is not JSON.
  }
  return fallback;
}

function resolveBase(options: PlaylistRequestOptions): string | null {
  const base = (options.baseUrl ?? supabaseBaseUrl())?.replace(/\/$/, "");
  return base || null;
}

function restHeaders(
  options: PlaylistRequestOptions,
  extra?: Record<string, string>,
): Record<string, string> {
  const key = options.anonKey ?? supabaseAnonKey() ?? "";
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: `Bearer ${options.accessToken}`,
    ...extra,
  };
  if (key) {
    headers.apikey = key;
  }
  return headers;
}

function mapPlaylistItemRow(row: Record<string, unknown>): PlaylistItem | null {
  const id = typeof row.id === "string" ? row.id : "";
  const playlistId = typeof row.playlist_id === "string" ? row.playlist_id : "";
  const sourceType = row.source_type === "direct" ? "direct" : "youtube";
  const videoId = typeof row.video_id === "string" ? row.video_id : "";
  const mediaUrl = typeof row.media_url === "string" ? row.media_url : "";
  const position =
    typeof row.position === "number" && Number.isFinite(row.position)
      ? Math.max(0, Math.floor(row.position))
      : 0;
  if (!id || !playlistId) {
    return null;
  }
  if (sourceType === "direct") {
    if (!isValidDirectMediaUrl(mediaUrl)) {
      return null;
    }
    return {
      id,
      playlistId,
      videoId: "",
      sourceType: "direct",
      mediaUrl,
      title:
        typeof row.title === "string" && row.title.trim().length > 0
          ? row.title.trim()
          : "Uploaded media",
      position,
      createdAt: typeof row.created_at === "string" ? row.created_at : "",
    };
  }
  if (!isValidYouTubeVideoId(videoId)) {
    return null;
  }
  return {
    id,
    playlistId,
    videoId,
    sourceType: "youtube",
    title:
      typeof row.title === "string" && row.title.trim().length > 0
        ? row.title.trim()
        : `YouTube · ${videoId}`,
    position,
    createdAt: typeof row.created_at === "string" ? row.created_at : "",
  };
}

function mapPlaylistRow(row: Record<string, unknown>): Playlist | null {
  const id = typeof row.id === "string" ? row.id : "";
  const name = typeof row.name === "string" ? row.name : "";
  if (!id || !name) {
    return null;
  }
  const rawItems = Array.isArray(row.playlist_items) ? row.playlist_items : [];
  const items = rawItems
    .filter(
      (entry): entry is Record<string, unknown> =>
        typeof entry === "object" && entry !== null,
    )
    .map(mapPlaylistItemRow)
    .filter((entry): entry is PlaylistItem => entry !== null)
    .sort((a, b) => a.position - b.position);

  return {
    id,
    name,
    createdAt: typeof row.created_at === "string" ? row.created_at : "",
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : "",
    items,
  };
}

export async function listUserPlaylists(
  options: PlaylistRequestOptions,
): Promise<{ playlists: Playlist[] } | PlaylistError> {
  const base = resolveBase(options);
  if (!base) {
    return { error: "auth_service_not_configured", status: 503 };
  }
  const fetchFn = options.fetchImpl ?? fetch;
  const query = new URLSearchParams({
    select:
      "id,name,created_at,updated_at,playlist_items(id,playlist_id,video_id,source_type,media_url,title,position,created_at)",
    order: "created_at.desc",
  });
  let response: Response;
  try {
    response = await fetchFn(`${base}/rest/v1/playlists?${query.toString()}`, {
      method: "GET",
      headers: restHeaders(options),
      cache: "no-store",
    });
  } catch {
    return { error: "playlists_fetch_failed", status: 502 };
  }
  if (!response.ok) {
    return {
      error: await readSupabaseErrorMessage(response, "playlists_fetch_failed"),
      status: response.status >= 500 ? 502 : response.status,
    };
  }
  const rows = (await response.json()) as unknown;
  if (!Array.isArray(rows)) {
    return { error: "invalid_playlists_response", status: 502 };
  }
  const playlists = rows
    .filter(
      (entry): entry is Record<string, unknown> =>
        typeof entry === "object" && entry !== null,
    )
    .map(mapPlaylistRow)
    .filter((entry): entry is Playlist => entry !== null);
  return { playlists };
}

export async function getUserPlaylistById(
  playlistId: string,
  options: PlaylistRequestOptions,
): Promise<{ playlist: Playlist } | PlaylistError> {
  if (!isValidUuid(playlistId)) {
    return { error: "invalid_playlist_id", status: 400 };
  }
  const base = resolveBase(options);
  if (!base) {
    return { error: "auth_service_not_configured", status: 503 };
  }
  const fetchFn = options.fetchImpl ?? fetch;
  const query = new URLSearchParams({
    id: `eq.${playlistId}`,
    select:
      "id,name,created_at,updated_at,playlist_items(id,playlist_id,video_id,source_type,media_url,title,position,created_at)",
    limit: "1",
  });
  let response: Response;
  try {
    response = await fetchFn(`${base}/rest/v1/playlists?${query.toString()}`, {
      method: "GET",
      headers: restHeaders(options),
      cache: "no-store",
    });
  } catch {
    return { error: "playlist_fetch_failed", status: 502 };
  }
  if (!response.ok) {
    return {
      error: await readSupabaseErrorMessage(response, "playlist_fetch_failed"),
      status: response.status >= 500 ? 502 : response.status,
    };
  }
  const rows = (await response.json()) as unknown;
  if (!Array.isArray(rows) || rows.length === 0) {
    return { error: "playlist_not_found", status: 404 };
  }
  const mapped =
    typeof rows[0] === "object" && rows[0] !== null
      ? mapPlaylistRow(rows[0] as Record<string, unknown>)
      : null;
  if (!mapped) {
    return { error: "playlist_not_found", status: 404 };
  }
  return { playlist: mapped };
}

export async function createUserPlaylist(
  userId: string,
  name: string,
  options: PlaylistRequestOptions,
): Promise<{ playlist: Playlist } | PlaylistError> {
  const checked = validatePlaylistName(name);
  if (!checked.ok) {
    return { error: checked.error, status: 400 };
  }
  const base = resolveBase(options);
  if (!base) {
    return { error: "auth_service_not_configured", status: 503 };
  }
  const fetchFn = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchFn(`${base}/rest/v1/playlists`, {
      method: "POST",
      headers: restHeaders(options, {
        "Content-Type": "application/json",
        Prefer: "return=representation",
      }),
      body: JSON.stringify({
        user_id: userId,
        name: checked.name,
      }),
      cache: "no-store",
    });
  } catch {
    return { error: "playlist_create_failed", status: 502 };
  }
  if (!response.ok) {
    return {
      error: await readSupabaseErrorMessage(response, "playlist_create_failed"),
      status: response.status >= 500 ? 502 : response.status,
    };
  }
  const rows = (await response.json()) as unknown;
  const first =
    Array.isArray(rows) && rows.length > 0 && typeof rows[0] === "object" && rows[0] !== null
      ? mapPlaylistRow(rows[0] as Record<string, unknown>)
      : null;
  if (!first) {
    return { error: "playlist_create_failed", status: 502 };
  }
  return { playlist: first };
}

export async function deleteUserPlaylist(
  playlistId: string,
  options: PlaylistRequestOptions,
): Promise<{ deleted: true } | PlaylistError> {
  if (!isValidUuid(playlistId)) {
    return { error: "invalid_playlist_id", status: 400 };
  }
  const base = resolveBase(options);
  if (!base) {
    return { error: "auth_service_not_configured", status: 503 };
  }
  const fetchFn = options.fetchImpl ?? fetch;
  const query = new URLSearchParams({ id: `eq.${playlistId}` });
  let response: Response;
  try {
    response = await fetchFn(`${base}/rest/v1/playlists?${query.toString()}`, {
      method: "DELETE",
      headers: restHeaders(options),
      cache: "no-store",
    });
  } catch {
    return { error: "playlist_delete_failed", status: 502 };
  }
  if (!response.ok) {
    return {
      error: await readSupabaseErrorMessage(response, "playlist_delete_failed"),
      status: response.status >= 500 ? 502 : response.status,
    };
  }
  return { deleted: true };
}

export async function addPlaylistItem(
  userId: string,
  playlistId: string,
  input: {
    urlOrId?: unknown;
    videoId?: unknown;
    sourceType?: unknown;
    mediaUrl?: unknown;
    url?: unknown;
    title?: unknown;
  },
  options: PlaylistRequestOptions,
): Promise<{ item: PlaylistItem } | PlaylistError> {
  if (!isValidUuid(playlistId)) {
    return { error: "invalid_playlist_id", status: 400 };
  }
  const checked = validatePlaylistItemInput(input);
  if (!checked.ok) {
    return { error: checked.error, status: 400 };
  }
  const base = resolveBase(options);
  if (!base) {
    return { error: "auth_service_not_configured", status: 503 };
  }
  const fetchFn = options.fetchImpl ?? fetch;

  // Determine the next position within this playlist.
  const posQuery = new URLSearchParams({
    playlist_id: `eq.${playlistId}`,
    select: "position",
    order: "position.desc",
    limit: "1",
  });
  let nextPosition = 0;
  try {
    const posRes = await fetchFn(
      `${base}/rest/v1/playlist_items?${posQuery.toString()}`,
      {
        method: "GET",
        headers: restHeaders(options),
        cache: "no-store",
      },
    );
    if (posRes.ok) {
      const posRows = (await posRes.json()) as unknown;
      if (
        Array.isArray(posRows) &&
        posRows.length > 0 &&
        typeof posRows[0] === "object" &&
        posRows[0] !== null &&
        typeof (posRows[0] as Record<string, unknown>).position === "number"
      ) {
        nextPosition =
          Math.max(
            0,
            Math.floor(
              (posRows[0] as Record<string, unknown>).position as number,
            ),
          ) + 1;
      }
    }
  } catch {
    // Fall back to 0 if position lookup had a transient error.
  }

  const payload: Record<string, unknown> =
    checked.sourceType === "direct"
      ? {
          playlist_id: playlistId,
          user_id: userId,
          source_type: "direct",
          video_id: null,
          media_url: checked.mediaUrl,
          title: checked.title,
          position: nextPosition,
        }
      : {
          playlist_id: playlistId,
          user_id: userId,
          source_type: "youtube",
          video_id: checked.videoId,
          title: checked.title,
          position: nextPosition,
        };

  let response: Response;
  try {
    response = await fetchFn(`${base}/rest/v1/playlist_items`, {
      method: "POST",
      headers: restHeaders(options, {
        "Content-Type": "application/json",
        Prefer: "return=representation",
      }),
      body: JSON.stringify(payload),
      cache: "no-store",
    });
  } catch {
    return { error: "playlist_item_create_failed", status: 502 };
  }
  if (!response.ok) {
    const message = await readSupabaseErrorMessage(
      response,
      "playlist_item_create_failed",
    );
    console.warn("[playlists] addPlaylistItem failed", {
      status: response.status,
      playlistId,
      sourceType: checked.sourceType,
      error: message,
    });
    // Backward-compatible retry if the live DB has not yet applied
    // 20261221000200_direct_media.sql (missing source_type/media_url columns).
    if (
      checked.sourceType === "youtube" &&
      response.status === 400 &&
      /source_type|media_url/i.test(message)
    ) {
      const legacyPayload = {
        playlist_id: playlistId,
        user_id: userId,
        video_id: checked.videoId,
        title: checked.title,
        position: nextPosition,
      };
      try {
        response = await fetchFn(`${base}/rest/v1/playlist_items`, {
          method: "POST",
          headers: restHeaders(options, {
            "Content-Type": "application/json",
            Prefer: "return=representation",
          }),
          body: JSON.stringify(legacyPayload),
          cache: "no-store",
        });
      } catch {
        return { error: message, status: 400 };
      }
      if (!response.ok) {
        const retryMessage = await readSupabaseErrorMessage(
          response,
          "playlist_item_create_failed",
        );
        console.warn("[playlists] addPlaylistItem legacy retry failed", {
          status: response.status,
          playlistId,
          error: retryMessage,
        });
        return {
          error: retryMessage,
          status: response.status >= 500 ? 502 : response.status,
        };
      }
    } else {
      return {
        error: message,
        status: response.status >= 500 ? 502 : response.status,
      };
    }
  }
  const rows = (await response.json()) as unknown;
  const first =
    Array.isArray(rows) && rows.length > 0 && typeof rows[0] === "object" && rows[0] !== null
      ? mapPlaylistItemRow(rows[0] as Record<string, unknown>)
      : null;
  if (!first) {
    return { error: "playlist_item_create_failed", status: 502 };
  }
  return { item: first };
}

export async function removePlaylistItem(
  playlistId: string,
  itemId: string,
  options: PlaylistRequestOptions,
): Promise<{ deleted: true } | PlaylistError> {
  if (!isValidUuid(playlistId) || !isValidUuid(itemId)) {
    return { error: "invalid_id", status: 400 };
  }
  const base = resolveBase(options);
  if (!base) {
    return { error: "auth_service_not_configured", status: 503 };
  }
  const fetchFn = options.fetchImpl ?? fetch;
  const query = new URLSearchParams({
    id: `eq.${itemId}`,
    playlist_id: `eq.${playlistId}`,
  });
  let response: Response;
  try {
    response = await fetchFn(
      `${base}/rest/v1/playlist_items?${query.toString()}`,
      {
        method: "DELETE",
        headers: restHeaders(options),
        cache: "no-store",
      },
    );
  } catch {
    return { error: "playlist_item_delete_failed", status: 502 };
  }
  if (!response.ok) {
    return {
      error: await readSupabaseErrorMessage(
        response,
        "playlist_item_delete_failed",
      ),
      status: response.status >= 500 ? 502 : response.status,
    };
  }
  return { deleted: true };
}
