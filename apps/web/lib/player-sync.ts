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
/** Suppression window (ms) after programmatic player commands to avoid echo/state jitter. */
export const PROGRAMMATIC_STATE_SUPPRESSION_MS = 350;
/** Delay (ms) before showing the "Tap to resume sync" overlay if autoplay is blocked. */
export const ACTIVATION_CHECK_DELAY_MS = 1000;
/** One-shot verification delay (ms) to retry playVideo() if a Listener stayed paused/cued. */
export const PLAY_RETRY_DELAY_MS = 400;
/** Interval (ms) for the Listener playback watchdog while the room is playing. */
export const LISTENER_WATCHDOG_INTERVAL_MS = 1800;
/** Consecutive failed auto-resumes before surfacing the "Tap to resume sync" overlay. */
export const LISTENER_WATCHDOG_MAX_RETRIES = 2;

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
  getPlayerState?(): number;
  unMute?(): void;
  setVolume?(volume: number): void;
};

/**
 * Reads the live YouTube iframe state directly so stale React refs never
 * cause a play command to be skipped.
 */
export function readLivePlayerState(
  player: Pick<SyncablePlayer, "getPlayerState">,
  fallbackState: number,
): number {
  try {
    const raw = player.getPlayerState?.();
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return raw;
    }
  } catch {
    // Fall back to the last observed onStateChange value.
  }
  return fallbackState;
}

/** True when a Listener's player is still stopped after a play command. */
export function shouldRetryListenerPlay(playerState: number): boolean {
  return (
    playerState === YT_PLAYER_STATE.PAUSED ||
    playerState === YT_PLAYER_STATE.CUED ||
    playerState === YT_PLAYER_STATE.UNSTARTED
  );
}

export type WatchdogDecision = {
  action: "noop" | "retry" | "needs_activation";
  nextFailures: number;
  liveState: number;
  targetTime: number | null;
};

/**
 * Continuous Listener playback watchdog. Reads the live player state directly
 * (never trusting a stale boolean dedup guard):
 * - If the user is Host, room is not playing, or player is PLAYING/BUFFERING,
 *   resets consecutiveFailures to 0 and no-ops.
 * - If stuck in PAUSED/CUED/UNSTARTED, retries seekTo + playVideo() up to
 *   LISTENER_WATCHDOG_MAX_RETRIES times, then signals `needs_activation`.
 */
export function runListenerPlaybackWatchdog(options: {
  player: SyncablePlayer;
  isHost: boolean;
  playback: PlaybackState;
  fallbackState: number;
  serverNowMs: number;
  consecutiveFailures: number;
}): WatchdogDecision {
  const {
    player,
    isHost,
    playback,
    fallbackState,
    serverNowMs,
    consecutiveFailures,
  } = options;
  const liveState = readLivePlayerState(player, fallbackState);
  if (isHost || playback.action !== "play") {
    return { action: "noop", nextFailures: 0, liveState, targetTime: null };
  }
  if (
    liveState === YT_PLAYER_STATE.PLAYING ||
    liveState === YT_PLAYER_STATE.BUFFERING
  ) {
    return { action: "noop", nextFailures: 0, liveState, targetTime: null };
  }
  if (!shouldRetryListenerPlay(liveState)) {
    return { action: "noop", nextFailures: 0, liveState, targetTime: null };
  }
  if (consecutiveFailures >= LISTENER_WATCHDOG_MAX_RETRIES) {
    return {
      action: "needs_activation",
      nextFailures: consecutiveFailures,
      liveState,
      targetTime: null,
    };
  }
  const targetTime = sanitizeSeekSeconds(
    computeExpectedPosition(playback, serverNowMs, true),
  );
  try {
    player.seekTo(targetTime, true);
  } catch {
    // Ignore transient player errors; overlay triggers after max retries.
  }
  try {
    player.playVideo();
  } catch {
    // Ignore autoplay errors; overlay triggers after max retries.
  }
  return {
    action: "retry",
    nextFailures: consecutiveFailures + 1,
    liveState,
    targetTime,
  };
}

/**
 * Only Listeners run periodic drift correction, and only while actively playing.
 * Hosts are the authoritative clock source and must never be repeatedly sought
 * by the drift loop (which stalls/pauses the YouTube iframe under clock skew).
 */
export function shouldRunDriftCorrection(options: {
  isHost: boolean;
  action: PlaybackState["action"];
  playerState: number;
}): boolean {
  if (options.isHost) {
    return false;
  }
  return (
    options.action === "play" && options.playerState === YT_PLAYER_STATE.PLAYING
  );
}

/** Clamps any playback timestamp in seconds to a finite, non-negative number. */
export function sanitizeSeekSeconds(seconds: number): number {
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

/** Clamps a YouTube cue/load startSeconds parameter to a finite, non-negative integer. */
export function sanitizeStartSeconds(seconds: number): number {
  return Math.max(0, Math.floor(sanitizeSeekSeconds(seconds)));
}

/**
 * Builds clean, non-deprecated YouTube IFrame API playerVars.
 * Omits `modestbranding` (removed by YouTube) and skips opaque/invalid origins.
 */
export function buildYouTubePlayerVars(
  origin?: string,
): Record<string, string | number> {
  const vars: Record<string, string | number> = {
    controls: 0,
    disablekb: 1,
    enablejsapi: 1,
    fs: 0,
    iv_load_policy: 3,
    playsinline: 1,
    rel: 0,
  };
  if (origin && origin !== "null" && /^https?:\/\//i.test(origin)) {
    vars.origin = origin;
  }
  return vars;
}

/**
 * Computes the sanitized integer startSeconds passed to cueVideoById so
 * listeners render the Host's exact paused/playing frame without passing
 * NaN, negative, or non-finite values to the YouTube IFrame API.
 */
export function computeCueStartSeconds(
  playback: PlaybackState,
  serverNowMs: number,
): number {
  return sanitizeStartSeconds(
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
  const expected = sanitizeSeekSeconds(
    computeExpectedPosition(playback, serverNowMs, playback.action === "play"),
  );
  if (!respectMuted) {
    try {
      player.unMute?.();
    } catch {
      // Ignore transient player errors.
    }
    try {
      player.setVolume?.(100);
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
  const clampedTarget = sanitizeSeekSeconds(targetTime);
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
  /** When true (e.g. pause->play transition), always call seekTo before playVideo. */
  forceSeek?: boolean;
}): { soughtTo: number | null; calledPlay: boolean; calledPause: boolean } {
  const {
    player,
    playback,
    playerState,
    serverNowMs,
    forceSeek = false,
  } = options;

  let current = 0;
  try {
    const raw = player.getCurrentTime();
    current = Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    current = 0;
  }

  if (playback.action === "pause") {
    const targetPos = sanitizeSeekSeconds(playback.position);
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
    const expected = sanitizeSeekSeconds(
      computeExpectedPosition(playback, serverNowMs, true),
    );
    let soughtTo: number | null = null;
    if (
      forceSeek ||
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
  const expected = sanitizeSeekSeconds(
    computeExpectedPosition(playback, serverNowMs, wasPlaying),
  );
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
