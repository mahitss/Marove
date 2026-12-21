"use client";

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  DRIFT_CHECK_INTERVAL_MS,
  computeExpectedPosition,
  hasExcessiveDrift,
  type PlaybackState,
} from "@/lib/playback";
import { localTimeToServer } from "@/lib/ntp";
import {
  ACTIVATION_CHECK_DELAY_MS,
  LISTENER_WATCHDOG_INTERVAL_MS,
  PAUSED_SETTLE_DELAY_MS,
  PLAY_RETRY_DELAY_MS,
  PROGRAMMATIC_STATE_SUPPRESSION_MS,
  SEEK_DEADBAND_SECONDS,
  YT_PLAYER_STATE as YT_STATE,
  buildYouTubePlayerVars,
  computeCueStartSeconds,
  computeScheduleDelayMs,
  executeRemotePlayback,
  readLivePlayerState,
  reconcilePausedFrame,
  runListenerPlaybackWatchdog,
  sanitizeSeekSeconds,
  sanitizeStartSeconds,
  shouldRetryListenerPlay,
  shouldRunDriftCorrection,
  syncPlayerFromGesture,
} from "@/lib/player-sync";
import { clampVolume, getStoredAudio, setStoredAudio } from "@/lib/audio";
import { isValidYouTubeVideoId } from "@/lib/youtube";

const YOUTUBE_API_URL = "https://www.youtube.com/iframe_api";
const YOUTUBE_API_TIMEOUT_MS = 12000;
const CUE_FALLBACK_DELAY_MS = 600;

type YouTubePlayerLike = {
  playVideo(): void;
  pauseVideo(): void;
  stopVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  cueVideoById(options: { videoId: string; startSeconds?: number }): void;
  getCurrentTime(): number;
  getPlayerState(): number;
  setVolume(volume: number): void;
  mute(): void;
  unMute(): void;
  getVolume(): number;
  isMuted(): boolean;
  getVideoData?(): { title?: string; video_id?: string };
  destroy(): void;
};

type YouTubePlayerEvent = {
  target: YouTubePlayerLike;
  data: number;
};

type YouTubeNamespace = {
  Player: new (
    element: string | HTMLElement,
    options: {
      width?: string | number;
      height?: string | number;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: { target: YouTubePlayerLike }) => void;
        onStateChange?: (event: YouTubePlayerEvent) => void;
        onError?: (event: YouTubePlayerEvent) => void;
      };
    },
  ) => YouTubePlayerLike;
};

declare global {
  interface Window {
    YT?: YouTubeNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let youtubeApiPromise: Promise<YouTubeNamespace> | null = null;
let playerMountCounter = 0;

/** Loads the official YouTube IFrame Player API script once. */
function loadYouTubeIframeApi(): Promise<YouTubeNamespace> {
  if (typeof window === "undefined") {
    return Promise.reject(
      new Error("YouTube IFrame API is only available in the browser."),
    );
  }
  if (window.YT?.Player) {
    return Promise.resolve(window.YT);
  }
  if (youtubeApiPromise) {
    return youtubeApiPromise;
  }

  youtubeApiPromise = new Promise<YouTubeNamespace>((resolve, reject) => {
    let settled = false;
    let timeout = 0;

    const finish = (api: YouTubeNamespace | null, error?: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeout);
      if (api) {
        resolve(api);
      } else {
        youtubeApiPromise = null;
        reject(error ?? new Error("YouTube IFrame API failed to load."));
      }
    };

    timeout = window.setTimeout(() => {
      finish(
        null,
        new Error(
          "Timed out loading the YouTube IFrame API. Check your network or content blocker.",
        ),
      );
    }, YOUTUBE_API_TIMEOUT_MS);

    const previousCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      try {
        previousCallback?.();
      } catch {
        // A third-party callback must not prevent our resolve.
      }
      if (window.YT?.Player) {
        finish(window.YT);
      } else {
        finish(null, new Error("YouTube IFrame API loaded without a Player constructor."));
      }
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[data-marove-youtube-api="true"]',
    );
    if (existingScript) {
      existingScript.addEventListener(
        "error",
        () => {
          finish(null, new Error("Could not load the YouTube IFrame API script."));
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement("script");
    script.src = YOUTUBE_API_URL;
    script.async = true;
    script.dataset.maroveYoutubeApi = "true";
    script.addEventListener(
      "error",
      () => {
        script.remove();
        finish(
          null,
          new Error("Could not load the YouTube IFrame API script. Check your network or content blocker."),
        );
      },
      { once: true },
    );
    document.head.appendChild(script);
  });

  return youtubeApiPromise;
}

function youtubeErrorMessage(code: number): string {
  switch (code) {
    case 2:
      return "YouTube rejected the player parameters.";
    case 5:
      return "The YouTube HTML5 player could not play this video.";
    case 100:
      return "This YouTube video is unavailable, private, or removed.";
    case 101:
    case 150:
      return "The video owner does not allow playback in embedded players.";
    default:
      return `The YouTube player reported an error (code ${code}).`;
  }
}

function safeGetCurrentTime(player: YouTubePlayerLike): number {
  try {
    const current = player.getCurrentTime();
    return Number.isFinite(current) && current > 0 ? current : 0;
  } catch {
    return 0;
  }
}

export type YouTubePlayerHandle = {
  /** Current local player time in seconds, or 0 before the player is ready. */
  getCurrentTime(): number;
  /** Current local volume level (0-100). */
  getVolume(): number;
  /** Whether the local player is muted. */
  isMuted(): boolean;
  /** Retries playback inside a user gesture when autoplay was blocked. */
  resumePlayback(): void;
  /** Re-aligns the player immediately to the latest synced room timestamp. */
  resyncNow(): void;
  /** Sets the local volume level (0-100). */
  setVolume(volume: number): void;
  /** Mutes the local player. */
  mute(): void;
  /** Unmutes the local player. */
  unMute(): void;
};

type YouTubePlayerProps = {
  ref?: Ref<YouTubePlayerHandle>;
  /** Active room video ID. Must be an exact 11-character ID, never a URL. */
  videoId: string | null;
  /** Authoritative room playback snapshot from the sync server. */
  playback: PlaybackState | null;
  /** serverTime - localTime in milliseconds from NTP calibration. */
  clockOffsetMs: number;
  /** True when the current client is the authoritative room host. */
  isHost?: boolean;
  /** Local volume level 0-100 (default 100). Not broadcast over WebSocket. */
  volume?: number;
  /** Whether the local player is muted (default false). Not broadcast over WebSocket. */
  muted?: boolean;
  /** Fired once when the video reaches its end (ENDED state). */
  onEnded?: () => void;
  /** Fired when the Host directly clicks pause/play inside the YouTube iframe. */
  onHostPlaybackChange?: (action: "play" | "pause", position: number) => void;
  /** Incremented by the room hook on wake-up/resume to force an immediate seek. */
  resyncSignal?: number;
  /** Reports the loaded YouTube video title when available for Media Session. */
  onVideoTitleChange?: (title: string | null) => void;
};

/**
 * Thin wrapper around the YouTube IFrame Player API.
 *
 * Only validated 11-character video IDs ever reach the player; user-supplied
 * URLs are never rendered in an iframe. Playback follows the authoritative
 * playback state and re-checks drift every ~3 seconds.
 */
export function YouTubePlayer({
  ref,
  videoId,
  playback,
  clockOffsetMs,
  isHost = false,
  volume,
  muted,
  onEnded,
  onHostPlaybackChange,
  resyncSignal = 0,
  onVideoTitleChange,
}: YouTubePlayerProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YouTubePlayerLike | null>(null);
  const playerReadyRef = useRef(false);
  const playerStateRef = useRef<number>(YT_STATE.UNSTARTED);
  const loadedVideoIdRef = useRef<string | null>(null);
  const videoIdRef = useRef<string | null>(null);
  const playbackRef = useRef<PlaybackState | null>(null);
  const clockOffsetRef = useRef(clockOffsetMs);
  const isHostRef = useRef(isHost);
  const ignoreStateChangeUntilRef = useRef(0);
  const applyPlaybackRef = useRef<((playback: PlaybackState | null) => void) | null>(null);
  const applyTimerRef = useRef<number | null>(null);
  const pausedSettleTimerRef = useRef<number | null>(null);
  const playRetryTimerRef = useRef<number | null>(null);
  const activationTimerRef = useRef<number | null>(null);
  const playerVarsRef = useRef<Record<string, string | number> | null>(null);
  const error2RecoveryAttemptedForRef = useRef<string | null>(null);
  const cuePendingRef = useRef(false);
  const lastAppliedPlaybackRef = useRef<PlaybackState | null>(null);
  const lastIsPlayingRef = useRef<boolean | null>(null);
  const pendingDesiredRef = useRef<{
    videoId: string | null;
    isPlaying: boolean;
    targetTime: number;
    playback: PlaybackState;
  } | null>(null);
  const lastSeekAtRef = useRef(0);
  const watchdogFailuresRef = useRef(0);
  const seekCooldownMs = DRIFT_CHECK_INTERVAL_MS;

  // Local audio state (per-user, never broadcast over WebSocket).
  // Falls back to persisted localStorage values when props are not provided.
  const storedAudio = getStoredAudio();
  const volumeLevel = volume !== undefined ? volume : storedAudio.volume;
  const isMuted = muted !== undefined ? muted : storedAudio.muted;

  const lastAppliedVolumeRef = useRef<number | null>(null);
  const lastAppliedMutedRef = useRef<boolean | null>(null);
  // Ensures onEnded fires at most once per video play session.
  const endedFiredRef = useRef(false);
  // Refs keep the latest callback/values for the player-load effect,
  // which cannot list them as dependencies without re-mounting the player.
  const volumeLevelRef = useRef(volumeLevel);
  const isMutedRef = useRef(isMuted);
  const onEndedRef = useRef(onEnded);
  const onHostPlaybackChangeRef = useRef(onHostPlaybackChange);
  const onVideoTitleChangeRef = useRef(onVideoTitleChange);
  useEffect(() => {
    volumeLevelRef.current = volumeLevel;
    isMutedRef.current = isMuted;
    onEndedRef.current = onEnded;
    onHostPlaybackChangeRef.current = onHostPlaybackChange;
    onVideoTitleChangeRef.current = onVideoTitleChange;
  }, [volumeLevel, isMuted, onEnded, onHostPlaybackChange, onVideoTitleChange]);

  const [viewState, setViewState] = useState<"loading" | "ready" | "error">("loading");
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [needsActivation, setNeedsActivation] = useState(false);
  // Listeners start muted until their first tap so browsers allow autoplay
  // immediately in sync. Hosts always stay unmuted by default.
  const [hasUserUnmuted, setHasUserUnmuted] = useState(isHost);
  const hasUserUnmutedRef = useRef(isHost);
  useEffect(() => {
    if (isHost) {
      hasUserUnmutedRef.current = true;
    }
  }, [isHost]);

  const normalizedVideoId =
    videoId && isValidYouTubeVideoId(videoId) ? videoId : null;
  const playbackAction = playback?.action ?? null;
  const playbackPosition = playback?.position ?? null;
  const playbackStartAt = playback?.startAtServerTs ?? null;
  const playbackVideoId = playback?.videoId ?? null;

  const clearApplyTimer = useCallback(() => {
    if (applyTimerRef.current !== null) {
      window.clearTimeout(applyTimerRef.current);
      applyTimerRef.current = null;
    }
    if (pausedSettleTimerRef.current !== null) {
      window.clearTimeout(pausedSettleTimerRef.current);
      pausedSettleTimerRef.current = null;
    }
    if (playRetryTimerRef.current !== null) {
      window.clearTimeout(playRetryTimerRef.current);
      playRetryTimerRef.current = null;
    }
  }, []);

  const clearActivationTimer = useCallback(() => {
    if (activationTimerRef.current !== null) {
      window.clearTimeout(activationTimerRef.current);
      activationTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    isHostRef.current = isHost;
  }, [isHost]);

  const suppressStateChanges = useCallback(() => {
    ignoreStateChangeUntilRef.current =
      Date.now() + PROGRAMMATIC_STATE_SUPPRESSION_MS;
  }, []);

  const scheduleActivationCheck = useCallback(() => {
    clearActivationTimer();
    activationTimerRef.current = window.setTimeout(() => {
      activationTimerRef.current = null;
      const state = playerStateRef.current;
      const latestPlayback = playbackRef.current;
      if (latestPlayback?.action !== "play") {
        return;
      }
      if (state !== YT_STATE.PLAYING) {
        setNeedsActivation(true);
      }
    }, ACTIVATION_CHECK_DELAY_MS);
  }, [clearActivationTimer]);

  const applyPlayback = useCallback(
    (nextPlayback: PlaybackState | null) => {
      clearApplyTimer();
      if (!nextPlayback) {
        return;
      }
      const targetVideoId =
        nextPlayback.videoId && isValidYouTubeVideoId(nextPlayback.videoId)
          ? nextPlayback.videoId
          : videoIdRef.current;
      const desiredIsPlaying = nextPlayback.action === "play";
      const desiredServerNow = localTimeToServer(
        Date.now(),
        clockOffsetRef.current,
      );
      const desiredTargetTime = sanitizeSeekSeconds(
        computeExpectedPosition(
          nextPlayback,
          desiredServerNow,
          desiredIsPlaying,
        ),
      );
      pendingDesiredRef.current = {
        videoId: targetVideoId,
        isPlaying: desiredIsPlaying,
        targetTime: desiredTargetTime,
        playback: nextPlayback,
      };

      const player = playerRef.current;
      if (!player || !playerReadyRef.current) {
        return;
      }

      const liveState = readLivePlayerState(player, playerStateRef.current);
      const prevIsPlaying = lastIsPlayingRef.current;
      const isPlayPauseFlip =
        nextPlayback.action !== "seek" &&
        prevIsPlaying !== null &&
        prevIsPlaying !== desiredIsPlaying;
      const needsPlayRestart =
        nextPlayback.action === "play" && liveState !== YT_STATE.PLAYING;

      // Skip re-applying an identical playback snapshot so repeated
      // playback:sync broadcasts or React re-renders do not re-seek /
      // re-play the video and cause a restart loop. Never skip when
      // isPlaying flipped true <-> false or when an incoming play arrives
      // while the live iframe is not actually PLAYING.
      if (
        !isPlayPauseFlip &&
        !needsPlayRestart &&
        lastAppliedPlaybackRef.current &&
        nextPlayback.action === lastAppliedPlaybackRef.current.action &&
        nextPlayback.position === lastAppliedPlaybackRef.current.position &&
        nextPlayback.startAtServerTs === lastAppliedPlaybackRef.current.startAtServerTs &&
        nextPlayback.videoId === lastAppliedPlaybackRef.current.videoId
      ) {
        return;
      }

      if (!targetVideoId || !isValidYouTubeVideoId(targetVideoId)) {
        if (loadedVideoIdRef.current !== null) {
          loadedVideoIdRef.current = null;
          lastIsPlayingRef.current = null;
          try {
            player.stopVideo();
          } catch {
            // Player may be mid-teardown.
          }
        }
        setNeedsActivation(false);
        return;
      }

      if (loadedVideoIdRef.current !== targetVideoId) {
        loadedVideoIdRef.current = targetVideoId;
        error2RecoveryAttemptedForRef.current = null;
        watchdogFailuresRef.current = 0;
        cuePendingRef.current = true;
        setRuntimeError(null);
        const serverNow = localTimeToServer(Date.now(), clockOffsetRef.current);
        const startSeconds = sanitizeStartSeconds(
          computeCueStartSeconds(nextPlayback, serverNow),
        );
        try {
          suppressStateChanges();
          player.cueVideoById({
            videoId: targetVideoId,
            startSeconds,
          });
        } catch {
          setRuntimeError("The YouTube player could not load this video.");
        }
        // Fallback: if the CUED event does not fire (slow network or player
        // quirk), apply the pending action anyway after a short delay.
        applyTimerRef.current = window.setTimeout(() => {
          applyTimerRef.current = null;
          if (cuePendingRef.current) {
            cuePendingRef.current = false;
            applyPlaybackRef.current?.(playbackRef.current);
          }
        }, CUE_FALLBACK_DELAY_MS);
        return;
      }

      lastAppliedPlaybackRef.current = nextPlayback;
      if (nextPlayback.action === "play" || nextPlayback.action === "pause") {
        lastIsPlayingRef.current = desiredIsPlaying;
      }

      const delay = computeScheduleDelayMs(
        nextPlayback,
        Date.now(),
        clockOffsetRef.current,
      );

      const applyNow = () => {
        const activePlayer = playerRef.current;
        if (!activePlayer || !playerReadyRef.current) {
          return;
        }
        if (nextPlayback.action === "pause") {
          clearActivationTimer();
          setNeedsActivation(false);
        }
        const serverNow = localTimeToServer(Date.now(), clockOffsetRef.current);
        const currentState = readLivePlayerState(
          activePlayer,
          playerStateRef.current,
        );
        playerStateRef.current = currentState;
        const targetTime = sanitizeSeekSeconds(
          computeExpectedPosition(
            nextPlayback,
            serverNow,
            nextPlayback.action === "play",
          ),
        );
        console.log(
          `[sync-ws] applied ${nextPlayback.action} isPlaying=${nextPlayback.action === "play"} targetTime=${targetTime.toFixed(2)} playerState=${currentState} deltaMs=${Math.round(serverNow - nextPlayback.startAtServerTs)}`,
        );
        // Ensure Listeners start muted for guaranteed autoplay before first gesture.
        if (
          nextPlayback.action === "play" &&
          !isHostRef.current &&
          !hasUserUnmutedRef.current
        ) {
          try {
            activePlayer.mute();
          } catch {
            // Ignore transient player errors.
          }
        }
        suppressStateChanges();
        executeRemotePlayback({
          player: activePlayer,
          playback: nextPlayback,
          playerState: currentState,
          serverNowMs: serverNow,
          forceSeek:
            isPlayPauseFlip ||
            (nextPlayback.action === "play" &&
              currentState !== YT_STATE.PLAYING),
        });
        if (nextPlayback.action === "play") {
          if (!isHostRef.current) {
            const expectedStartAt = nextPlayback.startAtServerTs;
            playRetryTimerRef.current = window.setTimeout(() => {
              playRetryTimerRef.current = null;
              const retryPlayer = playerRef.current;
              const latest = playbackRef.current;
              if (
                !retryPlayer ||
                !playerReadyRef.current ||
                !latest ||
                latest.action !== "play" ||
                latest.startAtServerTs !== expectedStartAt
              ) {
                return;
              }
              const retryState = readLivePlayerState(
                retryPlayer,
                playerStateRef.current,
              );
              playerStateRef.current = retryState;
              if (shouldRetryListenerPlay(retryState)) {
                const retryServerNow = localTimeToServer(
                  Date.now(),
                  clockOffsetRef.current,
                );
                const retryTarget = sanitizeSeekSeconds(
                  computeExpectedPosition(latest, retryServerNow, true),
                );
                console.log(
                  `[sync-apply] retry isPlaying=true targetTime=${retryTarget.toFixed(2)} playerState=${retryState}`,
                );
                suppressStateChanges();
                executeRemotePlayback({
                  player: retryPlayer,
                  playback: latest,
                  playerState: retryState,
                  serverNowMs: retryServerNow,
                  forceSeek: true,
                });
                scheduleActivationCheck();
              }
            }, PLAY_RETRY_DELAY_MS);
          } else {
            scheduleActivationCheck();
          }
        } else if (nextPlayback.action === "pause") {
          const targetTime = sanitizeSeekSeconds(nextPlayback.position);
          const pausedVideoId = nextPlayback.videoId;
          pausedSettleTimerRef.current = window.setTimeout(() => {
            pausedSettleTimerRef.current = null;
            const latest = playbackRef.current;
            const settledPlayer = playerRef.current;
            if (
              !settledPlayer ||
              !playerReadyRef.current ||
              !latest ||
              latest.action !== "pause" ||
              latest.position !== nextPlayback.position ||
              latest.videoId !== pausedVideoId
            ) {
              return;
            }
            suppressStateChanges();
            reconcilePausedFrame({
              player: settledPlayer,
              targetTime,
            });
          }, PAUSED_SETTLE_DELAY_MS);
        }
      };

      if (delay > 0) {
        applyTimerRef.current = window.setTimeout(() => {
          applyTimerRef.current = null;
          applyNow();
        }, delay);
      } else {
        applyNow();
      }
    },
    [
      clearActivationTimer,
      clearApplyTimer,
      scheduleActivationCheck,
      suppressStateChanges,
    ],
  );

  useEffect(() => {
    applyPlaybackRef.current = applyPlayback;
  }, [applyPlayback]);

  // Keep the latest values in refs so async player callbacks always read the
  // newest authoritative state and calibrated clock offset.
  useEffect(() => {
    clockOffsetRef.current = clockOffsetMs;
  }, [clockOffsetMs]);

  useEffect(() => {
    videoIdRef.current = normalizedVideoId;
    if (!normalizedVideoId) {
      onVideoTitleChangeRef.current?.(null);
    }
  }, [normalizedVideoId]);

  // Apply local volume/mute to the YouTube player whenever they change.
  // Guarded by playerReadyRef so no API calls happen before initialization.
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !playerReadyRef.current) {
      return;
    }
    const vol = volumeLevel;
    const mut = !isHost && !hasUserUnmuted ? true : isMuted;
    if (lastAppliedVolumeRef.current !== vol) {
      lastAppliedVolumeRef.current = vol;
      try {
        player.setVolume(vol);
      } catch {
        // Ignore transient player errors; retried on next change.
      }
    }
    if (lastAppliedMutedRef.current !== mut) {
      lastAppliedMutedRef.current = mut;
      if (mut) {
        try {
          player.mute();
        } catch {
          // Ignore transient player errors.
        }
      } else {
        try {
          player.unMute();
        } catch {
          // Ignore transient player errors.
        }
      }
    }
    // Persist per-user audio state (never broadcast over WebSocket).
    if (isHost || hasUserUnmuted) {
      setStoredAudio({ volume: vol, muted: mut });
    }
  }, [volumeLevel, isMuted, isHost, hasUserUnmuted]);

  useEffect(() => {
    const nextPlayback: PlaybackState | null =
      playbackAction === null ||
      playbackPosition === null ||
      playbackStartAt === null
        ? null
        : {
            action: playbackAction,
            position: playbackPosition,
            startAtServerTs: playbackStartAt,
            ...(playbackVideoId ? { videoId: playbackVideoId } : {}),
          };
    playbackRef.current = nextPlayback;
    if (nextPlayback) {
      const targetVideoId =
        nextPlayback.videoId && isValidYouTubeVideoId(nextPlayback.videoId)
          ? nextPlayback.videoId
          : videoIdRef.current;
      const isPlaying = nextPlayback.action === "play";
      const serverNow = localTimeToServer(Date.now(), clockOffsetRef.current);
      pendingDesiredRef.current = {
        videoId: targetVideoId,
        isPlaying,
        targetTime: sanitizeSeekSeconds(
          computeExpectedPosition(nextPlayback, serverNow, isPlaying),
        ),
        playback: nextPlayback,
      };
    } else {
      pendingDesiredRef.current = null;
      lastIsPlayingRef.current = null;
    }
    // Defer the player side effects to a timer callback (still within the
    // same frame) so React state updates stay out of the synchronous effect
    // body. A newer playback update cancels this pending apply.
    const timer = window.setTimeout(() => {
      applyPlayback(nextPlayback);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    playbackAction,
    playbackPosition,
    playbackStartAt,
    playbackVideoId,
    applyPlayback,
  ]);

  // Load the IFrame API and create the player on mount. A fresh child div is
  // created per run so React StrictMode remounts never reuse a replaced node.
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) {
      return;
    }
    let cancelled = false;
    playerMountCounter += 1;
    const mount = document.createElement("div");
    mount.id = `marove-youtube-player-${playerMountCounter}`;
    mount.className = "h-full w-full";
    wrapper.appendChild(mount);

    loadYouTubeIframeApi()
      .then((api) => {
        if (cancelled) {
          return;
        }
        const playerVars = buildYouTubePlayerVars(window.location.origin);
        playerVarsRef.current = playerVars;
        // Clear any leftover iframe from a previous StrictMode mount.
        wrapper.replaceChildren(mount);
        const player = new api.Player(mount.id, {
          width: "100%",
          height: "100%",
          playerVars,
          events: {
            onReady: (event) => {
              if (cancelled) {
                try {
                  event.target.destroy();
                } catch {
                  // Best-effort teardown of late-ready StrictMode player.
                }
                return;
              }
              playerRef.current = event.target;
              playerReadyRef.current = true;
              setViewState("ready");
              // Apply the latest desired state captured before onReady fired.
              const desiredPlayback =
                pendingDesiredRef.current?.playback ?? playbackRef.current;
              applyPlaybackRef.current?.(desiredPlayback);
              // Apply initial local volume/mute once the player is ready.
              try {
                player.setVolume(volumeLevelRef.current);
              } catch {
                // Ignore transient player errors; the effect retries.
              }
              if (isMutedRef.current || (!isHostRef.current && !hasUserUnmutedRef.current)) {
                try {
                  player.mute();
                } catch {
                  // Ignore transient player errors.
                }
              } else {
                try {
                  player.unMute();
                } catch {
                  // Ignore transient player errors.
                }
              }
            },
            onStateChange: (event) => {
              if (cancelled) {
                return;
              }
              const newState = event.data;
              playerStateRef.current = newState;
              const isSuppressed =
                cuePendingRef.current ||
                Date.now() < ignoreStateChangeUntilRef.current;
              if (newState === YT_STATE.PLAYING) {
                clearActivationTimer();
                setNeedsActivation(false);
                setRuntimeError(null);
                error2RecoveryAttemptedForRef.current = null;
                watchdogFailuresRef.current = 0;
                // Allow onEnded to fire again for the next play session.
                endedFiredRef.current = false;
                if (
                  !isSuppressed &&
                  isHostRef.current &&
                  playbackRef.current &&
                  playbackRef.current.action !== "play"
                ) {
                  const pos = sanitizeSeekSeconds(
                    safeGetCurrentTime(event.target),
                  );
                  onHostPlaybackChangeRef.current?.("play", pos);
                }
                try {
                  const title = event.target.getVideoData?.()?.title?.trim();
                  if (title) {
                    onVideoTitleChangeRef.current?.(title);
                  }
                } catch {
                  // Video metadata is best-effort for Media Session display.
                }
              }
              if (
                newState === YT_STATE.PAUSED &&
                !isSuppressed &&
                isHostRef.current &&
                playbackRef.current?.action === "play"
              ) {
                const pos = sanitizeSeekSeconds(
                  safeGetCurrentTime(event.target),
                );
                onHostPlaybackChangeRef.current?.("pause", pos);
              }
              if (newState === YT_STATE.CUED) {
                try {
                  const title = event.target.getVideoData?.()?.title?.trim();
                  if (title) {
                    onVideoTitleChangeRef.current?.(title);
                  }
                } catch {
                  // Video metadata is best-effort for Media Session display.
                }
                if (cuePendingRef.current) {
                  cuePendingRef.current = false;
                  applyPlaybackRef.current?.(
                    pendingDesiredRef.current?.playback ?? playbackRef.current,
                  );
                }
              }
              if (
                (newState === YT_STATE.UNSTARTED ||
                  newState === YT_STATE.PAUSED ||
                  newState === YT_STATE.CUED) &&
                !isHostRef.current &&
                playbackRef.current?.action === "play"
              ) {
                scheduleActivationCheck();
              }
              if (newState === YT_STATE.ENDED && !endedFiredRef.current) {
                endedFiredRef.current = true;
                onEndedRef.current?.();
              }
            },
            onError: (event) => {
              if (cancelled) {
                return;
              }
              if (event.data === 2) {
                const offendingVideoId =
                  videoIdRef.current ?? loadedVideoIdRef.current;
                console.warn(
                  "[MAROVE YouTubePlayer] Error 2 (invalid player parameters)",
                  {
                    videoId: offendingVideoId,
                    playerVars: playerVarsRef.current,
                    playback: playbackRef.current,
                  },
                );
                if (
                  offendingVideoId &&
                  isValidYouTubeVideoId(offendingVideoId) &&
                  error2RecoveryAttemptedForRef.current !== offendingVideoId
                ) {
                  error2RecoveryAttemptedForRef.current = offendingVideoId;
                  const latestPlayback = playbackRef.current;
                  const serverNow = localTimeToServer(
                    Date.now(),
                    clockOffsetRef.current,
                  );
                  const safeStartSeconds = latestPlayback
                    ? computeCueStartSeconds(latestPlayback, serverNow)
                    : 0;
                  try {
                    loadedVideoIdRef.current = offendingVideoId;
                    cuePendingRef.current = true;
                    setRuntimeError(null);
                    clearApplyTimer();
                    event.target.cueVideoById({
                      videoId: offendingVideoId,
                      startSeconds: safeStartSeconds,
                    });
                    applyTimerRef.current = window.setTimeout(() => {
                      applyTimerRef.current = null;
                      if (cuePendingRef.current) {
                        cuePendingRef.current = false;
                        applyPlaybackRef.current?.(playbackRef.current);
                      }
                    }, CUE_FALLBACK_DELAY_MS);
                    return;
                  } catch (recoveryError) {
                    console.warn(
                      "[MAROVE YouTubePlayer] Error 2 recovery re-cue failed",
                      recoveryError,
                    );
                  }
                }
              }
              setRuntimeError(youtubeErrorMessage(event.data));
            },
          },
        });
        playerRef.current = player;
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setViewState("error");
        setApiError(
          error instanceof Error
            ? error.message
            : "Could not load the YouTube IFrame API.",
        );
      });

    return () => {
      cancelled = true;
      clearApplyTimer();
      clearActivationTimer();
      playerReadyRef.current = false;
      playerStateRef.current = YT_STATE.UNSTARTED;
      loadedVideoIdRef.current = null;
      lastIsPlayingRef.current = null;
      lastAppliedPlaybackRef.current = null;
      cuePendingRef.current = false;
      const player = playerRef.current;
      playerRef.current = null;
      if (player) {
        try {
          player.destroy();
        } catch {
          // Player teardown is best-effort.
        }
      }
      // YouTube replaces `mount` with an <iframe>, so clear the entire wrapper
      // to guarantee no detached player keeps playing behind a new mount.
      wrapper.replaceChildren();
    };
  }, [clearActivationTimer, clearApplyTimer]);

  // Drift-correction loop: compare local player time against the expected
  // server position every ~3s and seek when drift exceeds 250ms.
  useEffect(() => {
    const interval = window.setInterval(() => {
      const player = playerRef.current;
      const currentPlayback = playbackRef.current;
      const targetVideoId = videoIdRef.current;
      if (
        !player ||
        !playerReadyRef.current ||
        !currentPlayback ||
        !targetVideoId ||
        loadedVideoIdRef.current !== targetVideoId
      ) {
        return;
      }
      const state = playerStateRef.current;
      // Hosts are the authoritative clock source and must never be repeatedly
      // sought by the drift loop (which stalls playback under clock skew).
      // Listeners only correct drift while actively playing.
      if (
        !shouldRunDriftCorrection({
          isHost: isHostRef.current,
          action: currentPlayback.action,
          playerState: state,
        })
      ) {
        return;
      }
      const serverNow = localTimeToServer(Date.now(), clockOffsetRef.current);
      const expected = sanitizeSeekSeconds(
        computeExpectedPosition(
          currentPlayback,
          serverNow,
          state === YT_STATE.PLAYING,
        ),
      );
      const current = safeGetCurrentTime(player);
      // Do not correct drift while the player is buffering or restarting;
      // getCurrentTime() is unreliable (often 0) and would cause seek loops.
      if (
        state === YT_STATE.PLAYING &&
        (playerRef.current?.getPlayerState?.() ?? 0) === YT_STATE.BUFFERING
      ) {
        return;
      }
      if (hasExcessiveDrift(current, expected)) {
        const now = Date.now();
        if (now - lastSeekAtRef.current < seekCooldownMs) {
          return;
        }
        lastSeekAtRef.current = now;
        try {
          suppressStateChanges();
          player.seekTo(expected, true);
          if (state === YT_STATE.PLAYING) {
            player.playVideo();
          }
        } catch {
          // Ignore transient player errors; the next tick retries.
        }
      }
    }, DRIFT_CHECK_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [suppressStateChanges]);

  // Continuous Listener playback watchdog: every ~1.8s while the room is
  // playing, check live player.getPlayerState() and auto-recover if the
  // Listener dropped to PAUSED / CUED / UNSTARTED. Surfaces the
  // "Tap to resume sync" overlay after 2 consecutive failed auto-resumes.
  useEffect(() => {
    const interval = window.setInterval(() => {
      const player = playerRef.current;
      const currentPlayback = playbackRef.current;
      const targetVideoId = videoIdRef.current;
      if (
        !player ||
        !playerReadyRef.current ||
        !currentPlayback ||
        !targetVideoId ||
        loadedVideoIdRef.current !== targetVideoId ||
        cuePendingRef.current
      ) {
        return;
      }
      const serverNow = localTimeToServer(Date.now(), clockOffsetRef.current);
      const decision = runListenerPlaybackWatchdog({
        player,
        isHost: isHostRef.current,
        playback: currentPlayback,
        fallbackState: playerStateRef.current,
        serverNowMs: serverNow,
        consecutiveFailures: watchdogFailuresRef.current,
      });
      playerStateRef.current = decision.liveState;
      watchdogFailuresRef.current = decision.nextFailures;
      if (decision.action === "retry") {
        suppressStateChanges();
        console.log(
          `[sync-watchdog] auto-resume attempt=${decision.nextFailures} targetTime=${(decision.targetTime ?? 0).toFixed(2)} playerState=${decision.liveState}`,
        );
      } else if (decision.action === "needs_activation") {
        setNeedsActivation(true);
      }
    }, LISTENER_WATCHDOG_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [suppressStateChanges]);

  const resyncNow = useCallback(() => {
    const player = playerRef.current;
    const currentPlayback = playbackRef.current;
    const targetVideoId = videoIdRef.current;
    if (
      !player ||
      !playerReadyRef.current ||
      !currentPlayback ||
      !targetVideoId ||
      loadedVideoIdRef.current !== targetVideoId
    ) {
      return;
    }

    lastAppliedPlaybackRef.current = null;
    const serverNow = localTimeToServer(Date.now(), clockOffsetRef.current);
    if (currentPlayback.action === "play") {
      const expected = sanitizeSeekSeconds(
        computeExpectedPosition(currentPlayback, serverNow, true),
      );
      const current = safeGetCurrentTime(player);
      suppressStateChanges();
      if (
        playerStateRef.current !== YT_STATE.PLAYING ||
        Math.abs(current - expected) > SEEK_DEADBAND_SECONDS
      ) {
        try {
          player.seekTo(expected, true);
        } catch {
          // Ignore transient player errors; drift loop retries.
        }
      }
      try {
        player.playVideo();
      } catch {
        // Respect mobile autoplay restrictions; activation banner handles resume.
      }
      scheduleActivationCheck();
      return;
    }

    applyPlayback(currentPlayback);
  }, [applyPlayback, scheduleActivationCheck, suppressStateChanges]);

  // Re-sync immediately when returning from mobile background / screen lock.
  useEffect(() => {
    if (resyncSignal <= 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      resyncNow();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [resyncSignal, resyncNow]);

  useEffect(() => {
    const onVisibilityOrPageShow = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      resyncNow();
    };
    document.addEventListener("visibilitychange", onVisibilityOrPageShow);
    window.addEventListener("pageshow", onVisibilityOrPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityOrPageShow);
      window.removeEventListener("pageshow", onVisibilityOrPageShow);
    };
  }, [resyncNow]);

  const resumePlayback = useCallback(() => {
    const player = playerRef.current;
    const currentPlayback = playbackRef.current;
    if (!player) {
      return;
    }
    setNeedsActivation(false);
    hasUserUnmutedRef.current = true;
    setHasUserUnmuted(true);
    lastAppliedMutedRef.current = false;
    watchdogFailuresRef.current = 0;
    lastAppliedPlaybackRef.current = null;

    if (currentPlayback) {
      const serverNow = localTimeToServer(Date.now(), clockOffsetRef.current);
      suppressStateChanges();
      syncPlayerFromGesture({
        player,
        playback: currentPlayback,
        serverNowMs: serverNow,
      });
      if (currentPlayback.action === "play") {
        scheduleActivationCheck();
      }
      return;
    }

    try {
      if (!isMutedRef.current) {
        player.unMute();
      }
    } catch {
      // Ignore transient player errors.
    }
    try {
      player.playVideo();
    } catch {
      // scheduleActivationCheck below re-surfaces the overlay if needed.
    }
    scheduleActivationCheck();
  }, [scheduleActivationCheck, suppressStateChanges]);

  useImperativeHandle(
    ref,
    () => ({
      getCurrentTime: () =>
        playerRef.current ? safeGetCurrentTime(playerRef.current) : 0,
      getVolume: () =>
        playerRef.current ? playerRef.current.getVolume() : volumeLevel,
      isMuted: () =>
        playerRef.current ? playerRef.current.isMuted() : isMuted,
      resumePlayback,
      resyncNow,
      setVolume: (nextVolume: number) => {
        const player = playerRef.current;
        if (player) {
          try {
            player.setVolume(clampVolume(nextVolume));
          } catch {
            // Ignore transient player errors.
          }
        }
      },
      mute: () => {
        const player = playerRef.current;
        if (player) {
          try {
            player.mute();
          } catch {
            // Ignore transient player errors.
          }
        }
      },
      unMute: () => {
        const player = playerRef.current;
        if (player) {
          try {
            player.unMute();
          } catch {
            // Ignore transient player errors.
          }
        }
      },
    }),
    [resumePlayback, resyncNow, volumeLevel, isMuted],
  );

  return (
    <div className="space-y-2">
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-neutral-200 bg-neutral-950">
        <div
          ref={wrapperRef}
          className="absolute inset-0 [&_iframe]:absolute [&_iframe]:inset-0 [&_iframe]:h-full [&_iframe]:w-full"
        />

        {/* Host-only mode: prevent Listeners from accidentally pausing locally inside the iframe. */}
        {!isHost && normalizedVideoId && viewState === "ready" && !needsActivation && (
          <div
            aria-hidden="true"
            className="absolute inset-0 z-10 cursor-default bg-transparent"
          />
        )}

        {!normalizedVideoId && viewState !== "error" && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6 text-center text-sm font-medium text-white/70">
            {viewState === "loading"
              ? "Loading YouTube player…"
              : "Waiting for the host to load a YouTube video."}
          </div>
        )}

        {viewState === "error" && (
          <div
            role="alert"
            className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm leading-6 text-white/80"
          >
            {apiError ?? "The YouTube player could not be loaded."}
          </div>
        )}

        {/* Floating muted-autoplay unmute pill for Listeners prior to first interaction */}
        {!isHost &&
          !hasUserUnmuted &&
          normalizedVideoId &&
          viewState === "ready" &&
          !needsActivation && (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4">
              <button
                type="button"
                onClick={resumePlayback}
                className="pointer-events-auto inline-flex h-10 items-center gap-2 rounded-full bg-white px-5 text-sm font-semibold text-neutral-950 shadow-lg transition-colors hover:bg-neutral-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                Tap to unmute
              </button>
            </div>
          )}

        {needsActivation && normalizedVideoId && viewState === "ready" && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-neutral-950/80 px-6 text-center backdrop-blur-xs">
            <p className="max-w-sm text-sm font-medium leading-6 text-white">
              Tap below to resume playback and sync audio with the host.
            </p>
            <button
              type="button"
              onClick={resumePlayback}
              className="inline-flex h-11 shrink-0 items-center justify-center rounded-full bg-white px-6 text-sm font-semibold text-neutral-950 shadow-sm transition-colors hover:bg-neutral-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              Tap to resume sync
            </button>
          </div>
        )}
      </div>

      {runtimeError && viewState !== "error" && (
        <p role="alert" className="text-xs font-medium text-red-600">
          {runtimeError}
        </p>
      )}
    </div>
  );
}
