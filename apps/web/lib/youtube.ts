export const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);

const YOUTUBE_PATH_PREFIXES = new Set(["embed", "shorts", "live"]);

/** Strict 11-character YouTube video ID allowlist. */
export function isValidYouTubeVideoId(value: string): boolean {
  return YOUTUBE_VIDEO_ID_PATTERN.test(value);
}

/**
 * Extracts a validated 11-character YouTube video ID from a raw ID or a
 * supported YouTube URL. Returns null for anything else.
 *
 * The returned ID is the only value ever passed to the YouTube IFrame Player.
 * User-supplied URLs are never rendered as an iframe src.
 */
export function extractYouTubeVideoId(input: string): string | null {
  // Reject control characters (including newlines and tabs) before trimming
  // so crafted multi-line input can never be normalized into a valid ID.
  if (/[\u0000-\u001f\u007f]/.test(input)) {
    return null;
  }
  const trimmed = input.trim();
  if (trimmed === "") {
    return null;
  }
  if (isValidYouTubeVideoId(trimmed)) {
    return trimmed;
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return null;
  }
  if (url.username !== "" || url.password !== "") {
    return null;
  }

  const host = url.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) {
    return null;
  }
  if (url.port !== "") {
    return null;
  }

  const parts = url.pathname.split("/");

  if (host === "youtu.be" || host === "www.youtu.be") {
    if (parts.length !== 2 || parts[0] !== "") {
      return null;
    }
    return isValidYouTubeVideoId(parts[1]) ? parts[1] : null;
  }

  if (url.pathname === "/watch") {
    const candidates = url.searchParams.getAll("v");
    return candidates.length === 1 &&
      isValidYouTubeVideoId(candidates[0])
      ? candidates[0]
      : null;
  }

  if (
    parts.length === 3 &&
    parts[0] === "" &&
    YOUTUBE_PATH_PREFIXES.has(parts[1]) &&
    isValidYouTubeVideoId(parts[2])
  ) {
    return parts[2];
  }

  return null;
}
