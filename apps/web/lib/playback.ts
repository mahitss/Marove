export const DRIFT_CHECK_INTERVAL_MS = 3000;
export const DRIFT_THRESHOLD_SECONDS = 0.25;

export type PlaybackAction = "play" | "pause" | "seek";

export type PlaybackState = {
  action: PlaybackAction;
  position: number;
  startAtServerTs: number;
  /** Validated 11-character YouTube video ID when a YouTube video is loaded. */
  videoId?: string;
  /** Media source type ("youtube" default or "direct" uploaded file). */
  sourceType?: "youtube" | "direct";
  /** Playable HTTP(S) URL for direct audio/video tracks. */
  url?: string;
  /** Optional display title for direct tracks. */
  title?: string;
};

/**
 * Computes the expected player time (seconds) at a given server timestamp.
 *
 * - play: advances from `position` once `startAtServerTs` is reached.
 * - pause: stays fixed at `position`.
 * - seek: stays fixed when paused, advances from `position` when playing.
 */
export function computeExpectedPosition(
  playback: PlaybackState,
  serverNowMs: number,
  isPlaying: boolean,
): number {
  const base =
    Number.isFinite(playback.position) && playback.position > 0
      ? playback.position
      : 0;
  if (playback.action === "pause") {
    return base;
  }
  if (playback.action === "seek" && !isPlaying) {
    return base;
  }
  if (playback.startAtServerTs <= 0) {
    return base;
  }
  const elapsedMs = Math.max(0, serverNowMs - playback.startAtServerTs);
  return base + elapsedMs / 1000;
}

export function hasExcessiveDrift(
  currentTimeSeconds: number,
  expectedTimeSeconds: number,
  thresholdSeconds: number = DRIFT_THRESHOLD_SECONDS,
): boolean {
  return Math.abs(currentTimeSeconds - expectedTimeSeconds) > thresholdSeconds;
}
