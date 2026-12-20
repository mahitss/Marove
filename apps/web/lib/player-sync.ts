import { serverTimeToLocal } from "./ntp.ts";
import { computeExpectedPosition, type PlaybackState } from "./playback.ts";

/** Upper bound on scheduled play lead delay to guard against skewed clocks. */
export const MAX_SCHEDULE_DELAY_MS = 500;
export const IMMEDIATE_THRESHOLD_MS = 25;
export const SEEK_DEADBAND_SECONDS = 0.05;
/** Tolerance for verifying a paused YouTube frame after seeking settles. */
export const PAUSED_SETTLE_TOLERANCE_SECONDS = 0.15;
/** One-shot delay (ms) to verify the listener settled on the paused frame. */
export const PAUSED_SETTLE_DELAY_MS = 350;

export const YT_PLAYER_STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

export type SyncablePlayer = {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  unMute?(): void;
};

/**
 * Computes the startSeconds passed to cueVideoById so listeners immediately
 * render the Host's exact paused/playing frame rather than starting at 0.
 */
export function computeCueStartSeconds(
  playback: PlaybackState,
  serverNowMs: number,
): number {
  return Math.max(
    0,
    computeExpectedPosition(playback, serverNowMs, playback.action === "play"),
  );
}

/**
 * Executes a user-gesture sync/unmute/play recovery (e.g. "Tap to sync audio"
 * overlay when autoplay was blocked on a listener device). Always unmutes,
 * seeks to the exact expected timestamp, and invokes playVideo().
 */
export function syncPlayerFromGesture(options: {
  player: SyncablePlayer;
  playback: PlaybackState;
  serverNowMs: number;
  respectMuted?: boolean;
}): number {
  const { player, playback, serverNowMs, respectMuted = false } = options;
  const expected = computeCueStartSeconds(playback, serverNowMs);
  if (!respectMuted) {
    try {
      player.unMute?.();
    } catch {
      // Ignore transient player errors.
    }
  }
  try {
    player.seekTo(expected, true);
  } catch {
    // Ignore transient player errors; drift loop retries.
  }
  if (playback.action === "play") {
    try {
      player.playVideo();
    } catch {
      // Caller's activation check re-surfaces the overlay if still blocked.
    }
  } else if (playback.action === "pause") {
    try {
      player.pauseVideo();
    } catch {
      // Ignore transient player errors.
    }
  }
  return expected;
}

/**
 * Verifies a listener's paused frame after YouTube finishes settling. If the
 * player drifted more than PAUSED_SETTLE_TOLERANCE_SECONDS (0.15s) from the
 * host's exact frozen timestamp, re-applies seekTo + pauseVideo once.
 */
export function reconcilePausedFrame(options: {
  player: SyncablePlayer;
  targetTime: number;
}): boolean {
  const { player, targetTime } = options;
  const clampedTarget = Math.max(0, targetTime);
  let current = 0;
  try {
    const raw = player.getCurrentTime();
    current = Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    current = 0;
  }
  if (Math.abs(current - clampedTarget) <= PAUSED_SETTLE_TOLERANCE_SECONDS) {
    return false;
  }
  try {
    player.seekTo(clampedTarget, true);
  } catch {
    // Ignore transient player errors.
  }
  try {
    player.pauseVideo();
  } catch {
    // Ignore transient player errors.
  }
  return true;
}

/**
 * Computes the scheduling delay (ms) for an authoritative playback command.
 *
 * - `pause` and `seek` always execute immediately (0 ms) so listeners stop or
 *   jump with the host without waiting on clock lead time or skewed clocks.
 * - `play` honours the server's short lead time clamped to [0, 500] ms.
 */
export function computeScheduleDelayMs(
  playback: PlaybackState,
  localNowMs: number,
  clockOffsetMs: number,
): number {
  if (playback.action === "pause" || playback.action === "seek") {
    return 0;
  }
  const startLocal = serverTimeToLocal(playback.startAtServerTs, clockOffsetMs);
  const rawDelay = startLocal - localNowMs;
  if (!Number.isFinite(rawDelay) || rawDelay <= IMMEDIATE_THRESHOLD_MS) {
    return 0;
  }
  return Math.min(rawDelay, MAX_SCHEDULE_DELAY_MS);
}

/**
 * Applies an authoritative remote playback command (`pause`, `play`, `seek`)
 * directly to a YouTube-compatible player instance without emitting any
 * outbound WebSocket events (no echo loops).
 */
export function executeRemotePlayback(options: {
  player: SyncablePlayer;
  playback: PlaybackState;
  playerState: number;
  serverNowMs: number;
}): { soughtTo: number | null; calledPlay: boolean; calledPause: boolean } {
  const { player, playback, playerState, serverNowMs } = options;

  let current = 0;
  try {
    const raw = player.getCurrentTime();
    current = Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    current = 0;
  }

  if (playback.action === "pause") {
    const targetPos = Math.max(0, playback.position);
    const wasBuffering =
      playerState === YT_PLAYER_STATE.BUFFERING ||
      playerState === YT_PLAYER_STATE.UNSTARTED;
    try {
      player.pauseVideo();
    } catch {
      // Ignore transient player errors.
    }
    try {
      player.seekTo(targetPos, true);
    } catch {
      // Ignore transient player errors.
    }
    // If the player was mid-transition (buffering/unstarted), call pauseVideo
    // once more after seeking so YouTube does not auto-resume.
    if (wasBuffering) {
      try {
        player.pauseVideo();
      } catch {
        // Ignore transient player errors.
      }
    }
    return { soughtTo: targetPos, calledPlay: false, calledPause: true };
  }

  if (playback.action === "play") {
    const expected = computeExpectedPosition(playback, serverNowMs, true);
    let soughtTo: number | null = null;
    if (
      playerState !== YT_PLAYER_STATE.PLAYING ||
      Math.abs(current - expected) > SEEK_DEADBAND_SECONDS
    ) {
      try {
        player.seekTo(expected, true);
        soughtTo = expected;
      } catch {
        // Ignore transient player errors; drift loop retries.
      }
    }
    try {
      player.playVideo();
    } catch {
      // Activation overlay handles blocked autoplay attempts.
    }
    return { soughtTo, calledPlay: true, calledPause: false };
  }

  // seek: preserve whether the player was actively playing locally.
  const wasPlaying =
    playerState === YT_PLAYER_STATE.PLAYING ||
    playerState === YT_PLAYER_STATE.BUFFERING;
  const expected = computeExpectedPosition(playback, serverNowMs, wasPlaying);
  try {
    player.seekTo(expected, true);
  } catch {
    // Ignore transient player errors.
  }
  if (wasPlaying) {
    try {
      player.playVideo();
    } catch {
      // Ignore transient player errors.
    }
  }
  return { soughtTo: expected, calledPlay: wasPlaying, calledPause: false };
}
