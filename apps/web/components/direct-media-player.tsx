"use client";

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import { clampVolume, getStoredAudio, setStoredAudio } from "@/lib/audio";
import type { YouTubePlayerHandle } from "@/components/youtube-player";
import { inferDirectMediaKind, isValidDirectMediaUrl } from "@/lib/media";
import { localTimeToServer } from "@/lib/ntp";
import {
  DRIFT_CHECK_INTERVAL_MS,
  computeExpectedPosition,
  hasExcessiveDrift,
  type PlaybackState,
} from "@/lib/playback";
import {
  LISTENER_WATCHDOG_INTERVAL_MS,
  PROGRAMMATIC_STATE_SUPPRESSION_MS,
  sanitizeSeekSeconds,
} from "@/lib/player-sync";

type DirectMediaPlayerProps = {
  ref?: Ref<YouTubePlayerHandle>;
  url: string;
  title?: string;
  playback: PlaybackState | null;
  clockOffsetMs: number;
  isHost?: boolean;
  volume?: number;
  muted?: boolean;
  onEnded?: () => void;
  onHostPlaybackChange?: (action: "play" | "pause", position: number) => void;
  resyncSignal?: number;
};

/**
 * Native HTML5 `<audio>` / `<video>` player for uploaded `.mp3`, `.m4a`, and
 * `.mp4` tracks. Implements the same handle interface and sync behavior
 * (play/pause/seek, 3s drift guard, 1.8s Listener watchdog, anti-echo guard,
 * and autoplay recovery overlay) as `<YouTubePlayer />`.
 */
export function DirectMediaPlayer({
  ref,
  url,
  title,
  playback,
  clockOffsetMs,
  isHost = false,
  volume,
  muted,
  onEnded,
  onHostPlaybackChange,
  resyncSignal = 0,
}: DirectMediaPlayerProps) {
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement | null>(null);
  const playbackRef = useRef<PlaybackState | null>(playback);
  const clockOffsetRef = useRef(clockOffsetMs);
  const isHostRef = useRef(isHost);
  const ignoreEventsUntilRef = useRef(0);
  const watchdogFailuresRef = useRef(0);
  const onEndedRef = useRef(onEnded);
  const onHostPlaybackChangeRef = useRef(onHostPlaybackChange);
  const [needsActivation, setNeedsActivation] = useState(false);
  const [hasUserUnmuted, setHasUserUnmuted] = useState(isHost);
  const hasUserUnmutedRef = useRef(isHost);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const storedAudio = getStoredAudio();
  const volumeLevel = volume !== undefined ? volume : storedAudio.volume;
  const isMuted = muted !== undefined ? muted : storedAudio.muted;
  const validUrl = isValidDirectMediaUrl(url) ? url : "";
  const mediaKind = validUrl ? inferDirectMediaKind(validUrl) : "audio";

  useEffect(() => {
    playbackRef.current = playback;
    clockOffsetRef.current = clockOffsetMs;
    isHostRef.current = isHost;
    if (isHost) {
      hasUserUnmutedRef.current = true;
    }
    onEndedRef.current = onEnded;
    onHostPlaybackChangeRef.current = onHostPlaybackChange;
  }, [playback, clockOffsetMs, isHost, onEnded, onHostPlaybackChange]);

  const suppressEvents = useCallback(() => {
    ignoreEventsUntilRef.current =
      Date.now() + PROGRAMMATIC_STATE_SUPPRESSION_MS;
  }, []);

  const applySync = useCallback(
    (nextPlayback: PlaybackState | null) => {
      const el = mediaRef.current;
      if (!el || !nextPlayback) {
        return;
      }
      const serverNow = localTimeToServer(Date.now(), clockOffsetRef.current);
      const isPlaying = nextPlayback.action === "play";
      const targetTime = sanitizeSeekSeconds(
        computeExpectedPosition(nextPlayback, serverNow, isPlaying),
      );
      suppressEvents();
      if (Math.abs(el.currentTime - targetTime) > 0.15 || nextPlayback.action !== "play") {
        try {
          el.currentTime = targetTime;
        } catch {
          // Element may still be loading metadata.
        }
      }
      if (isPlaying) {
        if (!isHostRef.current && !hasUserUnmutedRef.current) {
          el.muted = true;
        }
        el.play()
          .then(() => {
            watchdogFailuresRef.current = 0;
            setNeedsActivation(false);
          })
          .catch(() => {
            setNeedsActivation(true);
          });
      } else if (nextPlayback.action === "pause") {
        watchdogFailuresRef.current = 0;
        setNeedsActivation(false);
        el.pause();
      }
    },
    [suppressEvents],
  );

  // Sync volume & mute.
  useEffect(() => {
    const el = mediaRef.current;
    if (!el) {
      return;
    }
    el.volume = clampVolume(volumeLevel) / 100;
    el.muted = !isHost && !hasUserUnmuted ? true : isMuted;
    if (isHost || hasUserUnmuted) {
      setStoredAudio({ volume: volumeLevel, muted: isMuted });
    }
  }, [volumeLevel, isMuted, isHost, hasUserUnmuted]);

  // Apply authoritative playback state on changes.
  useEffect(() => {
    applySync(playback);
  }, [
    playback,
    applySync,
  ]);

  // Resync on wake-up signal.
  useEffect(() => {
    if (resyncSignal > 0) {
      applySync(playbackRef.current);
    }
  }, [resyncSignal, applySync]);

  // Drift-correction loop (Listeners only while playing).
  useEffect(() => {
    const interval = window.setInterval(() => {
      const el = mediaRef.current;
      const current = playbackRef.current;
      if (!el || !current || isHostRef.current || current.action !== "play") {
        return;
      }
      if (el.paused || el.readyState < 2) {
        return;
      }
      const serverNow = localTimeToServer(Date.now(), clockOffsetRef.current);
      const expected = sanitizeSeekSeconds(
        computeExpectedPosition(current, serverNow, true),
      );
      if (hasExcessiveDrift(el.currentTime, expected)) {
        suppressEvents();
        el.currentTime = expected;
      }
    }, DRIFT_CHECK_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [suppressEvents]);

  // Listener playback watchdog (1.8s).
  useEffect(() => {
    const interval = window.setInterval(() => {
      const el = mediaRef.current;
      const current = playbackRef.current;
      if (!el || !current || isHostRef.current || current.action !== "play") {
        return;
      }
      if (!el.paused && !el.ended) {
        watchdogFailuresRef.current = 0;
        return;
      }
      if (watchdogFailuresRef.current >= 2) {
        setNeedsActivation(true);
        return;
      }
      watchdogFailuresRef.current += 1;
      applySync(current);
    }, LISTENER_WATCHDOG_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [applySync]);

  const resumePlayback = useCallback(() => {
    const el = mediaRef.current;
    if (!el) {
      return;
    }
    setNeedsActivation(false);
    hasUserUnmutedRef.current = true;
    setHasUserUnmuted(true);
    watchdogFailuresRef.current = 0;
    el.muted = false;
    el.volume = 1;
    applySync(playbackRef.current);
  }, [applySync]);

  useImperativeHandle(
    ref,
    () => ({
      getCurrentTime: () => {
        const current = mediaRef.current?.currentTime ?? 0;
        return Number.isFinite(current) && current > 0 ? current : 0;
      },
      getVolume: () => Math.round((mediaRef.current?.volume ?? 1) * 100),
      isMuted: () => mediaRef.current?.muted ?? isMuted,
      resumePlayback,
      resyncNow: () => applySync(playbackRef.current),
      setVolume: (next: number) => {
        if (mediaRef.current) {
          mediaRef.current.volume = clampVolume(next) / 100;
        }
      },
      mute: () => {
        if (mediaRef.current) {
          mediaRef.current.muted = true;
        }
      },
      unMute: () => {
        if (mediaRef.current) {
          mediaRef.current.muted = false;
        }
      },
    }),
    [applySync, isMuted, resumePlayback],
  );

  const handlePlay = () => {
    if (
      Date.now() < ignoreEventsUntilRef.current ||
      !isHostRef.current ||
      playbackRef.current?.action === "play"
    ) {
      return;
    }
    onHostPlaybackChangeRef.current?.(
      "play",
      sanitizeSeekSeconds(mediaRef.current?.currentTime ?? 0),
    );
  };

  const handlePause = () => {
    if (
      Date.now() < ignoreEventsUntilRef.current ||
      !isHostRef.current ||
      playbackRef.current?.action !== "play"
    ) {
      return;
    }
    onHostPlaybackChangeRef.current?.(
      "pause",
      sanitizeSeekSeconds(mediaRef.current?.currentTime ?? 0),
    );
  };

  const handleError = () => {
    setMediaError("Could not load this audio/video file.");
  };

  if (!validUrl) {
    return (
      <div className="flex aspect-video items-center justify-center rounded-2xl border border-neutral-200 bg-neutral-950 px-6 text-center text-sm text-white/70">
        Invalid direct media URL.
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="relative flex aspect-video w-full flex-col items-center justify-center overflow-hidden rounded-2xl border border-neutral-200 bg-neutral-950">
        {mediaKind === "video" ? (
          <video
            ref={mediaRef as Ref<HTMLVideoElement>}
            src={validUrl}
            controls={isHost}
            playsInline
            preload="metadata"
            onPlay={handlePlay}
            onPause={handlePause}
            onEnded={() => onEndedRef.current?.()}
            onLoadedMetadata={() => applySync(playbackRef.current)}
            onError={handleError}
            className="h-full w-full bg-black object-contain"
          />
        ) : (
          <div className="flex w-full max-w-md flex-col items-center gap-4 px-6 text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-white/50">
              Direct Audio
            </p>
            <p className="line-clamp-2 text-lg font-semibold text-white">
              {title || "Uploaded audio track"}
            </p>
            <audio
              ref={mediaRef as Ref<HTMLAudioElement>}
              src={validUrl}
              controls={isHost}
              preload="metadata"
              onPlay={handlePlay}
              onPause={handlePause}
              onEnded={() => onEndedRef.current?.()}
              onLoadedMetadata={() => applySync(playbackRef.current)}
              onError={handleError}
              className="w-full"
            />
          </div>
        )}

        {!isHost && !hasUserUnmuted && !needsActivation && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4">
            <button
              type="button"
              onClick={resumePlayback}
              className="pointer-events-auto inline-flex h-10 items-center gap-2 rounded-full bg-white px-5 text-sm font-semibold text-neutral-950 shadow-lg transition-colors hover:bg-neutral-200"
            >
              Tap to unmute
            </button>
          </div>
        )}

        {needsActivation && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-neutral-950/80 px-6 text-center backdrop-blur-xs">
            <p className="max-w-sm text-sm font-medium leading-6 text-white">
              Tap below to resume playback and sync audio with the host.
            </p>
            <button
              type="button"
              onClick={resumePlayback}
              className="inline-flex h-11 shrink-0 items-center justify-center rounded-full bg-white px-6 text-sm font-semibold text-neutral-950 shadow-sm transition-colors hover:bg-neutral-200"
            >
              Tap to resume sync
            </button>
          </div>
        )}
      </div>
      {mediaError && (
        <p role="alert" className="text-xs font-medium text-red-600">
          {mediaError}
        </p>
      )}
    </div>
  );
}
