export const MAX_MEDIA_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
export const DEFAULT_MEDIA_BUCKET = "marove-media";

export type MediaSourceType = "youtube" | "direct";
export type DirectMediaKind = "audio" | "video";

export const ALLOWED_MEDIA_EXTENSIONS = new Set([".mp3", ".m4a", ".mp4"]);

export const ALLOWED_MEDIA_MIME_TYPES = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/x-m4a",
  "audio/aac",
  "video/mp4",
]);

export function getFileExtension(filename: string): string {
  const clean = filename.trim().toLowerCase();
  const idx = clean.lastIndexOf(".");
  return idx >= 0 ? clean.slice(idx) : "";
}

export function sanitizeUploadFilename(filename: string): string {
  const trimmed = filename.trim() || "track.mp3";
  const ext = getFileExtension(trimmed);
  const base = (ext ? trimmed.slice(0, -ext.length) : trimmed)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `${base || "track"}${ext || ".mp3"}`;
}

export function validateMediaUploadFile(file: {
  name: string;
  size: number;
  type: string;
}):
  | { ok: true; contentType: string; mediaKind: DirectMediaKind; ext: string }
  | { ok: false; error: string } {
  const ext = getFileExtension(file.name);
  const mime = file.type.trim().toLowerCase();
  if (!ALLOWED_MEDIA_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: "Only .mp3, .m4a, and .mp4 files are supported.",
    };
  }
  if (mime && !ALLOWED_MEDIA_MIME_TYPES.has(mime)) {
    return {
      ok: false,
      error: `Unsupported media MIME type (${mime}).`,
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, error: "File is empty." };
  }
  if (file.size > MAX_MEDIA_UPLOAD_BYTES) {
    return {
      ok: false,
      error: "File exceeds the 50 MB upload limit.",
    };
  }
  const contentType =
    mime ||
    (ext === ".mp3"
      ? "audio/mpeg"
      : ext === ".m4a"
        ? "audio/mp4"
        : "video/mp4");
  const mediaKind: DirectMediaKind = ext === ".mp4" ? "video" : "audio";
  return { ok: true, contentType, mediaKind, ext };
}

export function isValidDirectMediaUrl(raw: string): boolean {
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) {
    return false;
  }
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    if (parsed.username !== "" || parsed.password !== "" || !parsed.hostname) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function inferDirectMediaKind(url: string): DirectMediaKind {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return pathname.endsWith(".mp4") ? "video" : "audio";
  } catch {
    return url.toLowerCase().includes(".mp4") ? "video" : "audio";
  }
}
