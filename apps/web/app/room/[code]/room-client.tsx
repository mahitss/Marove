"use client";

import Link from "next/link";
import { useRef, useEffect, useState, type FormEvent } from "react";
import { BrandMark } from "@/components/brand-mark";
import { AuthButton } from "@/components/auth-button";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/theme-toggle";
import { DirectMediaPlayer } from "@/components/direct-media-player";
import {
  YouTubePlayer,
  type YouTubePlayerHandle,
} from "@/components/youtube-player";
import { DRIFT_THRESHOLD_SECONDS } from "@/lib/playback";
import { isValidRoomCode, normalizeRoomCode } from "@/lib/room-code";
import {
  isRateLimitedError,
  RECONNECT_MAX_ATTEMPTS,
  type ErrorMessage,
  type QueueItem,
  type QueueVoteDirection,
} from "@/lib/sync-protocol";
import {
  useSyncRoom,
  type RoomConnectionStatus,
} from "@/lib/use-sync-room";
import { isValidDirectMediaUrl } from "@/lib/media";
import { extractYouTubeVideoId, isValidYouTubeVideoId } from "@/lib/youtube";
import { getStoredAudio, setStoredAudio } from "@/lib/audio";
import {
  bindMediaSessionHandlers,
  updateMediaSessionMetadata,
  updateMediaSessionPlaybackState,
} from "@/lib/media-session";
import {
  clearLastRoom,
  readLastRoom,
  saveLastRoom,
} from "@/lib/last-room";
import type { Playlist } from "@/lib/playlists";

const DRIFT_TOLERANCE_MS = Math.round(DRIFT_THRESHOLD_SECONDS * 1000);

const tabBaseClasses =
  "inline-flex h-9 flex-1 items-center justify-center rounded-lg px-3 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950";

function serverErrorTitle(error: ErrorMessage): string {
  if (isRateLimitedError(error)) {
    return "Rate limited";
  }
  if (error.type === "error:forbidden") {
    return "Action not allowed";
  }
  if (error.type === "error:unauthorized") {
    return "Sign-in required";
  }
  if (error.code === "offline") {
    return "Not connected";
  }
  return "Sync error";
}

const INPUT_CLASSES =
  "h-10 w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-3 text-sm text-neutral-950 outline-none placeholder:text-neutral-400 focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:bg-neutral-50 disabled:text-neutral-400";

function connectionDotClass(status: RoomConnectionStatus): string {
  switch (status) {
    case "connected":
      return "bg-emerald-600";
    case "connecting":
    case "reconnecting":
      return "bg-amber-500";
    case "disconnected":
    case "unconfigured":
      return "bg-red-600";
    default:
      return "bg-red-600";
  }
}

function connectionLabel(status: RoomConnectionStatus, attempt: number): string {
  switch (status) {
    case "connected":
      return "Connected";
    case "connecting":
      return "Connecting…";
    case "reconnecting":
      return `Reconnecting (attempt ${attempt} of ${RECONNECT_MAX_ATTEMPTS})`;
    case "disconnected":
      return "Disconnected";
    case "unconfigured":
      return "Sync URL not configured";
    default:
      return "Unknown";
  }
}

function roleBadgeClasses(
  role: "host" | "listener" | "guest" | "pending",
): string {
  switch (role) {
    case "host":
      return "bg-neutral-950 text-white";
    case "listener":
      return "border border-neutral-300 bg-white text-neutral-900";
    case "guest":
      return "border border-neutral-300 bg-neutral-50 text-neutral-700";
    case "pending":
      return "border border-neutral-200 bg-neutral-50 text-neutral-600";
  }
}

export function RoomClient({ code }: { code: string }) {
  const normalizedCode = normalizeRoomCode(code);
  const validCode = isValidRoomCode(normalizedCode);

  const {
    snapshot,
    sendControl,
    sendQueueAdd,
    sendQueueAddDirect,
    sendQueueVote,
    sendQueueRemove,
    sendQueueSkip,
    reconnectNow,
  } = useSyncRoom(validCode ? normalizedCode : null);
  const playerRef = useRef<YouTubePlayerHandle | null>(null);
  const [loadInput, setLoadInput] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [seekInput, setSeekInput] = useState("");
  const [seekError, setSeekError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"queue" | "listeners">("queue");
  const [queueInput, setQueueInput] = useState("");
  const [queueInputError, setQueueInputError] = useState<string | null>(null);
  const [uploadingQueueMedia, setUploadingQueueMedia] = useState(false);
  const [savedPlaylists, setSavedPlaylists] = useState<Playlist[]>([]);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState("");
  const [playlistStatus, setPlaylistStatus] = useState<string | null>(null);
  const autoLoadedPlaylistRef = useRef<string | null>(null);
  const [trackTitleInfo, setTrackTitleInfo] = useState<{
    videoId: string;
    title: string;
  } | null>(null);

  // Local per-user audio state, persisted to localStorage.
  const storedAudio = getStoredAudio();
  const [volume, setVolume] = useState(storedAudio.volume);
  const [muted, setMuted] = useState(storedAudio.muted);

  useEffect(() => {
    setStoredAudio({ volume, muted });
  }, [volume, muted]);

  const persistedVideoId =
    snapshot.playback?.videoId && isValidYouTubeVideoId(snapshot.playback.videoId)
      ? snapshot.playback.videoId
      : undefined;
  const lastRoomHydratedRef = useRef<string | null>(null);

  // Restore last active UI tab for this room after client mount (avoids SSR mismatch),
  // and only start writing updates after restoration completes so mount doesn't
  // overwrite the saved tab back to "queue".
  useEffect(() => {
    if (!validCode) {
      return;
    }
    const saved = readLastRoom();
    const restoredTab =
      saved && saved.roomCode === normalizedCode && saved.activeTab === "listeners"
        ? "listeners"
        : "queue";
    if (restoredTab === "listeners") {
      Promise.resolve().then(() => {
        setActiveTab("listeners");
        lastRoomHydratedRef.current = normalizedCode;
      });
    } else {
      lastRoomHydratedRef.current = normalizedCode;
      saveLastRoom({
        roomCode: normalizedCode,
        activeTab: "queue",
        videoId: persistedVideoId,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [validCode, normalizedCode]);

  // Continuously persist active room and basic UI state so OS kills / PWA cold
  // restarts can resume back into this room.
  useEffect(() => {
    if (!validCode || lastRoomHydratedRef.current !== normalizedCode) {
      return;
    }
    const persist = () => {
      saveLastRoom({
        roomCode: normalizedCode,
        activeTab,
        videoId: persistedVideoId,
      });
    };
    persist();
    const onVisibilityChange = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        persist();
      }
    };
    window.addEventListener("pagehide", persist);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", persist);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [validCode, normalizedCode, activeTab, persistedVideoId]);

  const activeDirectUrl =
    snapshot.playback?.sourceType === "direct" &&
    snapshot.playback.url &&
    isValidDirectMediaUrl(snapshot.playback.url)
      ? snapshot.playback.url
      : null;
  const activeVideoId =
    !activeDirectUrl &&
    snapshot.playback?.videoId &&
    isValidYouTubeVideoId(snapshot.playback.videoId)
      ? snapshot.playback.videoId
      : null;
  const activeMediaTitle =
    activeDirectUrl && snapshot.playback?.title
      ? snapshot.playback.title
      : activeVideoId && trackTitleInfo?.videoId === activeVideoId
        ? trackTitleInfo.title
        : null;
  const activeIsPlaying =
    Boolean(activeVideoId || activeDirectUrl) &&
    snapshot.playback?.action === "play";
  const canHostControl =
    validCode &&
    snapshot.status === "connected" &&
    snapshot.sessionId !== null &&
    snapshot.authenticated &&
    snapshot.roomState !== null &&
    snapshot.sessionId === snapshot.roomState.hostId;
  const hasQueuedNext = (snapshot.queue?.items ?? []).some(
    (item) =>
      item.status === "queued" &&
      (isValidYouTubeVideoId(item.videoId) ||
        (item.sourceType === "direct" &&
          Boolean(item.url && isValidDirectMediaUrl(item.url)))),
  );

  const mediaHandlersRef = useRef<{
    play: () => void;
    pause: () => void;
    next: () => void;
    seekTo: (seconds: number) => void;
  }>({
    play: () => {},
    pause: () => {},
    next: () => {},
    seekTo: () => {},
  });

  useEffect(() => {
    mediaHandlersRef.current = {
      play: () => {
        const position = Math.max(0, playerRef.current?.getCurrentTime() ?? 0);
        sendControl("play", position);
      },
      pause: () => {
        const position = Math.max(0, playerRef.current?.getCurrentTime() ?? 0);
        sendControl("pause", position);
      },
      next: () => {
        sendQueueSkip();
      },
      seekTo: (seconds: number) => {
        if (!Number.isFinite(seconds) || seconds < 0) {
          return;
        }
        sendControl("seek", seconds);
      },
    };
  }, [sendControl, sendQueueSkip]);

  useEffect(() => {
    if (!validCode) {
      return;
    }
    if (!activeVideoId && !activeDirectUrl) {
      updateMediaSessionMetadata(null);
      updateMediaSessionPlaybackState("none");
      return;
    }
    updateMediaSessionMetadata({
      title:
        activeMediaTitle ??
        (activeVideoId ? `YouTube · ${activeVideoId}` : "Direct media"),
      artist: "MAROVE",
      album: `Room ${normalizedCode}`,
      artwork: [
        { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      ],
    });
    updateMediaSessionPlaybackState(activeIsPlaying ? "playing" : "paused");
  }, [
    validCode,
    activeVideoId,
    activeDirectUrl,
    activeMediaTitle,
    activeIsPlaying,
    normalizedCode,
  ]);

  useEffect(() => {
    if (!validCode || !canHostControl || (!activeVideoId && !activeDirectUrl)) {
      return bindMediaSessionHandlers({});
    }
    return bindMediaSessionHandlers({
      onPlay: () => mediaHandlersRef.current.play(),
      onPause: () => mediaHandlersRef.current.pause(),
      onSeekTo: (seconds) => mediaHandlersRef.current.seekTo(seconds),
      onNextTrack: hasQueuedNext
        ? () => mediaHandlersRef.current.next()
        : undefined,
    });
  }, [validCode, canHostControl, activeVideoId, activeDirectUrl, hasQueuedNext]);

  useEffect(() => {
    if (!validCode || !canHostControl) {
      return;
    }
    let cancelled = false;
    fetch("/api/playlists", {
      cache: "no-store",
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok || cancelled) {
          return;
        }
        const data = (await response.json()) as { playlists?: Playlist[] };
        if (!cancelled && Array.isArray(data.playlists)) {
          setSavedPlaylists(data.playlists);
          setSelectedPlaylistId((current) =>
            current && data.playlists!.some((p) => p.id === current)
              ? current
              : (data.playlists![0]?.id ?? ""),
          );
        }
      })
      .catch(() => {
        // Best-effort fetch for Host playlist picker.
      });
    return () => {
      cancelled = true;
    };
  }, [validCode, canHostControl]);

  useEffect(() => {
    if (!validCode || !canHostControl || typeof window === "undefined") {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const playlistId = params.get("playlist");
    if (!playlistId || autoLoadedPlaylistRef.current === playlistId) {
      return;
    }
    autoLoadedPlaylistRef.current = playlistId;
    let cancelled = false;
    fetch(`/api/playlists/${encodeURIComponent(playlistId)}`, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok || cancelled) {
          return;
        }
        const data = (await response.json()) as { playlist?: Playlist };
        const items = (data.playlist?.items ?? []).filter(
          (item) =>
            (item.sourceType === "direct" &&
              Boolean(item.mediaUrl && isValidDirectMediaUrl(item.mediaUrl))) ||
            isValidYouTubeVideoId(item.videoId),
        );
        if (cancelled || items.length === 0) {
          return;
        }
        for (const item of items) {
          if (item.sourceType === "direct" && item.mediaUrl) {
            sendQueueAddDirect(item.mediaUrl, item.title);
          } else {
            sendQueueAdd(item.videoId);
          }
        }
        if (!activeVideoId && !activeDirectUrl) {
          const first = items[0];
          if (first.sourceType === "direct" && first.mediaUrl) {
            sendControl("pause", 0, undefined, {
              url: first.mediaUrl,
              title: first.title,
            });
          } else {
            sendControl("pause", 0, first.videoId);
          }
        }
        setPlaylistStatus(`Loaded "${data.playlist?.name ?? "playlist"}" (${items.length} tracks).`);
        params.delete("playlist");
        const nextQuery = params.toString();
        window.history.replaceState(
          null,
          "",
          `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}`,
        );
      })
      .catch(() => {
        // Leave room usable if playlist load fails.
      });
    return () => {
      cancelled = true;
    };
  }, [
    validCode,
    canHostControl,
    activeVideoId,
    activeDirectUrl,
    sendQueueAdd,
    sendQueueAddDirect,
    sendControl,
  ]);

  useEffect(() => {
    return () => {
      updateMediaSessionMetadata(null);
      updateMediaSessionPlaybackState("none");
    };
  }, []);

  if (!validCode) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-6 sm:px-10 lg:px-12">
        <header className="flex items-center justify-between gap-4 pt-8">
          <Link
            href="/"
            aria-label="MAROVE home"
            className="inline-flex items-center gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950"
          >
            <BrandMark />
            <span className="text-sm font-semibold uppercase tracking-[0.22em] text-neutral-950">
              Marove
            </span>
          </Link>
        </header>
        <section className="flex flex-1 flex-col justify-center py-16">
          <p className="text-xs font-semibold uppercase tracking-[0.24em] text-neutral-500">
            Invalid room link
          </p>
          <h1 className="mt-4 text-3xl font-semibold tracking-[-0.03em] text-neutral-950 sm:text-4xl">
            This room code is not valid.
          </h1>
          <p className="mt-4 max-w-xl text-sm leading-6 text-neutral-600">
            Room codes are 1–64 characters using letters, digits, hyphens, or
            underscores (for example ABCD-EFGH). No connection was attempted.
          </p>
          <div className="mt-8">
            <Link
              href="/"
              className="inline-flex items-center rounded-md text-sm font-medium text-neutral-700 underline decoration-neutral-300 underline-offset-4 transition-colors hover:text-neutral-950 hover:decoration-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950"
            >
              ← Back to MAROVE
            </Link>
          </div>
        </section>
      </main>
    );
  }

  const connected =
    snapshot.status === "connected" && snapshot.sessionId !== null;
  const authenticated = snapshot.authenticated;
  const isHost =
    authenticated &&
    snapshot.sessionId !== null &&
    snapshot.roomState !== null &&
    snapshot.sessionId === snapshot.roomState.hostId;

  const playback = snapshot.playback;
  const videoId =
    playback?.videoId && isValidYouTubeVideoId(playback.videoId)
      ? playback.videoId
      : null;
  const hasVideo = videoId !== null || activeDirectUrl !== null;

  const role: "host" | "listener" | "guest" | "pending" =
    snapshot.roomState && snapshot.sessionId
      ? !authenticated
        ? "guest"
        : isHost
          ? "host"
          : "listener"
      : "pending";

  const roleLabel =
    role === "host"
      ? "Host"
      : role === "listener"
        ? "Listener"
        : role === "guest"
          ? "Guest · read-only"
          : snapshot.status === "unconfigured"
            ? "Sync offline"
            : snapshot.status === "disconnected"
              ? "Offline"
              : snapshot.status === "reconnecting"
                ? "Reconnecting…"
                : "Joining room…";

  let telemetryLabel: string;
  let telemetryDotClass: string;
  if (snapshot.status === "connected" && snapshot.calibration) {
    telemetryLabel = `Synced · ${snapshot.calibration.rttMs}ms RTT`;
    telemetryDotClass = "bg-emerald-600";
  } else if (snapshot.status === "connected") {
    telemetryLabel = "Connected · calibrating clock…";
    telemetryDotClass = "bg-amber-500";
  } else if (snapshot.status === "connecting") {
    telemetryLabel = "Connecting to sync server…";
    telemetryDotClass = "bg-amber-500";
  } else if (snapshot.status === "reconnecting") {
    telemetryLabel = `Reconnecting · attempt ${snapshot.reconnectAttempt} of ${RECONNECT_MAX_ATTEMPTS}`;
    telemetryDotClass = "bg-amber-500";
  } else if (snapshot.status === "unconfigured") {
    telemetryLabel = "Sync server not configured";
    telemetryDotClass = "bg-red-600";
  } else {
    telemetryLabel = "Sync offline";
    telemetryDotClass = "bg-red-600";
  }

  const connectionReason =
    snapshot.status === "unconfigured"
      ? "Sync server URL is not configured."
      : snapshot.status === "reconnecting"
        ? "Reconnecting to the sync server."
        : "Not connected to the sync server.";

  const transportDisabledReason = !connected
    ? connectionReason
    : !authenticated
      ? "Guests are read-only. Sign in to control playback."
      : !isHost
        ? "Only the host can control playback."
        : !hasVideo
          ? "Load a YouTube video first."
          : null;

  const loaderDisabledReason = !connected
    ? connectionReason
    : !authenticated
      ? "Guests are read-only. Sign in as the host to load or change the YouTube video."
      : !isHost
        ? "Only the host can load or change the YouTube video."
        : null;

  const participants = snapshot.roomState?.participants ?? [];
  const queueItems: QueueItem[] = (snapshot.queue?.items ?? []).filter(
    (item) =>
      item.status !== "removed" &&
      (isValidYouTubeVideoId(item.videoId) ||
        (item.sourceType === "direct" &&
          Boolean(item.url && isValidDirectMediaUrl(item.url)))),
  );

  function handlePlay() {
    if (transportDisabledReason !== null) {
      return;
    }
    setSeekError(null);
    const livePos = playerRef.current?.getCurrentTime() ?? 0;
    const knownPos = playback?.position ?? 0;
    const position = Math.max(0, livePos > 0 ? livePos : knownPos);
    sendControl("play", position);
  }

  function handlePause() {
    if (transportDisabledReason !== null) {
      return;
    }
    setSeekError(null);
    const position = Math.max(0, playerRef.current?.getCurrentTime() ?? 0);
    sendControl("pause", position);
  }

  function handleSeek(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (transportDisabledReason !== null) {
      return;
    }
    const value = Number(seekInput);
    if (seekInput.trim() === "" || !Number.isFinite(value) || value < 0) {
      setSeekError("Enter a seek position in seconds (0 or greater).");
      return;
    }
    setSeekError(null);
    sendControl("seek", value);
  }

  function handleLoadVideo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loaderDisabledReason !== null) {
      return;
    }
    const extracted = extractYouTubeVideoId(loadInput);
    if (!extracted) {
      setLoadError("Enter a valid YouTube URL or an 11-character video ID.");
      return;
    }
    setLoadError(null);
    setSeekError(null);
    const sent = sendControl("pause", 0, extracted);
    if (sent) {
      setLoadInput("");
      setSeekInput("");
    }
  }

  function handleQueueAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connected || !authenticated) {
      return;
    }
    const extracted = extractYouTubeVideoId(queueInput);
    if (!extracted) {
      setQueueInputError(
        "Enter a valid YouTube URL or an 11-character video ID.",
      );
      return;
    }
    setQueueInputError(null);
    if (sendQueueAdd(extracted)) {
      setQueueInput("");
    }
  }

  function handleQueueVote(itemId: string, direction: QueueVoteDirection) {
    if (!connected || !authenticated) {
      return;
    }
    sendQueueVote(itemId, direction);
  }

  function handleQueueRemove(itemId: string) {
    if (!connected || !isHost) {
      return;
    }
    sendQueueRemove(itemId);
  }

  function handleQueueSkip() {
    if (!connected || !isHost) {
      return;
    }
    sendQueueSkip();
  }

  function handleLoadSavedPlaylist() {
    if (!connected || !isHost || !selectedPlaylistId) {
      return;
    }
    const playlist = savedPlaylists.find((p) => p.id === selectedPlaylistId);
    if (!playlist) {
      return;
    }
    const validItems = playlist.items.filter(
      (item) =>
        (item.sourceType === "direct" &&
          Boolean(item.mediaUrl && isValidDirectMediaUrl(item.mediaUrl))) ||
        isValidYouTubeVideoId(item.videoId),
    );
    if (validItems.length === 0) {
      setPlaylistStatus("This playlist has no valid tracks yet.");
      return;
    }
    for (const item of validItems) {
      if (item.sourceType === "direct" && item.mediaUrl) {
        sendQueueAddDirect(item.mediaUrl, item.title);
      } else {
        sendQueueAdd(item.videoId);
      }
    }
    if (!activeVideoId && !activeDirectUrl) {
      const first = validItems[0];
      if (first.sourceType === "direct" && first.mediaUrl) {
        sendControl("pause", 0, undefined, {
          url: first.mediaUrl,
          title: first.title,
        });
      } else {
        sendControl("pause", 0, first.videoId);
      }
    }
    setPlaylistStatus(
      `Loaded "${playlist.name}" (${validItems.length} ${validItems.length === 1 ? "track" : "tracks"}).`,
    );
  }

  async function handleUploadQueueMedia(file: File | null) {
    if (!connected || !authenticated || !file) {
      return;
    }
    setUploadingQueueMedia(true);
    setQueueInputError(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const response = await fetch("/api/media/upload", {
        method: "POST",
        body: formData,
      });
      const body = (await response.json().catch(() => ({}))) as {
        url?: string;
        error?: string;
      };
      if (!response.ok || !body.url) {
        setQueueInputError(body.error ?? "Media upload failed.");
        return;
      }
      const title = file.name.replace(/\.[^.]+$/, "");
      sendQueueAddDirect(body.url, title);
      if (isHost && !activeVideoId && !activeDirectUrl) {
        sendControl("pause", 0, undefined, { url: body.url, title });
      }
    } catch {
      setQueueInputError("Network error while uploading media.");
    } finally {
      setUploadingQueueMedia(false);
    }
  }

  // Auto-advance to the next queued track when the current video ends.
  // Only the host with a non-empty queue triggers the skip.
  function handleVideoEnded() {
    if (!isHost || queueItems.length === 0) {
      return;
    }
    handleQueueSkip();
  }

  function handleHostPlaybackChange(action: "play" | "pause", position: number) {
    if (!isHost || !connected || !authenticated || !hasVideo) {
      return;
    }
    const safePosition = Number.isFinite(position) && position > 0 ? position : 0;
    sendControl(action, safePosition);
  }

  const connectionStatusLine = connectionLabel(
    snapshot.status,
    snapshot.reconnectAttempt,
  );

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col px-6 sm:px-10 lg:px-12">
      <header className="flex flex-wrap items-center justify-between gap-4 py-8">
        <Link
          href="/?home=1"
          aria-label="MAROVE home"
          className="inline-flex items-center gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950"
        >
          <BrandMark />
          <span className="text-sm font-semibold uppercase tracking-[0.22em] text-neutral-950">
            Marove
          </span>
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs font-medium uppercase tracking-[0.14em] text-neutral-500">
            Room
          </span>
          <span
            data-room-code={normalizedCode}
            className="rounded-lg border border-neutral-200 bg-white px-2.5 py-1 font-mono text-sm font-semibold tracking-wide text-neutral-950"
          >
            {normalizedCode}
          </span>
          <ThemeToggle />
          <AuthButton />
          <Link
            href="/"
            onClick={() => clearLastRoom()}
            className="rounded-md text-xs font-medium text-neutral-600 underline decoration-neutral-300 underline-offset-4 transition-colors hover:text-neutral-950 hover:decoration-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950"
          >
            Leave room
          </Link>
        </div>
      </header>

      {snapshot.envError && (
        <div
          role="alert"
          className="mb-6 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm leading-6 text-red-800"
        >
          <p className="font-semibold">Sync server not configured</p>
          <p className="mt-1">{snapshot.envError}</p>
          <p className="mt-1 text-red-700">
            Set NEXT_PUBLIC_SYNC_URL in apps/web/.env.local (for example
            ws://localhost:8080/ws) and restart the web app.
          </p>
        </div>
      )}

      {snapshot.serverError && (
        <div
          role="alert"
          data-server-error-type={snapshot.serverError.type}
          data-server-error-code={snapshot.serverError.code ?? ""}
          className={`mb-6 rounded-2xl border px-4 py-3 text-sm leading-6 ${
            isRateLimitedError(snapshot.serverError)
              ? "border-amber-300 bg-amber-50 text-amber-900"
              : "border-red-200 bg-red-50 text-red-800"
          }`}
        >
          <p className="font-semibold">
            {serverErrorTitle(snapshot.serverError)}
          </p>
          <p className="mt-1">
            {snapshot.serverError.message}
            {snapshot.serverError.code ? ` (${snapshot.serverError.code})` : ""}
          </p>
        </div>
      )}

      <div className="grid flex-1 gap-6 pb-10 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start">
        <div className="min-w-0 space-y-5">
          <section
            aria-label="Room player"
            className="rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                role="status"
                aria-live="polite"
                data-sync-status={snapshot.status}
                className="inline-flex items-center gap-2 rounded-full border border-neutral-200 bg-neutral-50 px-3 py-1 text-xs font-medium text-neutral-800"
              >
                <span
                  aria-hidden="true"
                  className={`size-2 rounded-full ${telemetryDotClass}`}
                />
                {telemetryLabel}
              </span>
              <span
                data-room-role={role}
                className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${roleBadgeClasses(role)}`}
              >
                {roleLabel}
              </span>
            </div>

            <div className="mt-4">
              {activeDirectUrl ? (
                <DirectMediaPlayer
                  ref={playerRef}
                  url={activeDirectUrl}
                  title={snapshot.playback?.title}
                  playback={playback}
                  clockOffsetMs={snapshot.calibration?.offsetMs ?? 0}
                  isHost={isHost}
                  volume={volume}
                  muted={muted}
                  onEnded={handleVideoEnded}
                  onHostPlaybackChange={handleHostPlaybackChange}
                  resyncSignal={snapshot.resumeCount}
                />
              ) : (
                <YouTubePlayer
                  ref={playerRef}
                  videoId={videoId}
                  playback={playback}
                  clockOffsetMs={snapshot.calibration?.offsetMs ?? 0}
                  isHost={isHost}
                  volume={volume}
                  muted={muted}
                  onEnded={handleVideoEnded}
                  onHostPlaybackChange={handleHostPlaybackChange}
                  resyncSignal={snapshot.resumeCount}
                  onVideoTitleChange={(title) => {
                    if (!videoId || !title) {
                      setTrackTitleInfo(null);
                      return;
                    }
                    setTrackTitleInfo({ videoId, title });
                  }}
                />
              )}
            </div>

            {snapshot.calibration && (
              <p className="mt-2 text-xs text-neutral-500">
                Clock offset{" "}
                <span className="font-mono text-neutral-700">
                  {snapshot.calibration.offsetMs >= 0 ? "+" : ""}
                  {snapshot.calibration.offsetMs} ms
                </span>{" "}
                · drift guard ±{DRIFT_TOLERANCE_MS} ms
              </p>
            )}
          </section>

          <section
            aria-labelledby="transport-heading"
            className="rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="transport-heading"
                className="text-sm font-semibold text-neutral-950"
              >
                Playback controls
              </h2>
              <span className="text-xs text-neutral-500">
                {isHost ? "Host controls" : "Read-only for listeners"}
              </span>
            </div>

            <p className="mt-2 text-xs leading-5 text-neutral-500">
              {transportDisabledReason
                ? transportDisabledReason
                : loaderDisabledReason
                  ? "You are the host. Playback controls are live; load a video below."
                  : "You are the host. Play, pause, seek, and video changes apply to everyone in the room."}
            </p>

            <div className="mt-4 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  onClick={handlePlay}
                  disabled={transportDisabledReason !== null}
                  title={transportDisabledReason ?? undefined}
                  className="h-10 rounded-lg px-4 text-sm font-semibold"
                >
                  Play
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handlePause}
                  disabled={transportDisabledReason !== null}
                  title={transportDisabledReason ?? undefined}
                  className="h-10 rounded-lg border-neutral-300 px-4 text-sm font-semibold"
                >
                  Pause
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setMuted((prev) => !prev)}
                  title={muted ? "Unmute" : "Mute"}
                  className="h-10 rounded-lg border-neutral-300 px-3 text-sm font-semibold"
                >
                  {muted ? "Unmute" : "Mute"}
                </Button>
                <label
                  htmlFor="volume-slider"
                  className="hidden sm:block text-xs font-medium uppercase tracking-[0.14em] text-neutral-500"
                >
                  Volume
                </label>
                <input
                  id="volume-slider"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  value={volume}
                  onChange={(event) => {
                    setVolume(Number(event.target.value));
                  }}
                  className="w-24 h-2 bg-neutral-200 rounded-lg appearance-none cursor-pointer accent-neutral-950 dark:bg-neutral-700 dark:accent-white disabled:cursor-not-allowed disabled:opacity-50"
                />
                <span
                  className="text-xs font-mono text-neutral-500 dark:text-neutral-400"
                >
                  {volume}%
                </span>
              </div>

              <form
                onSubmit={handleSeek}
                className="flex flex-col gap-2 sm:flex-row sm:items-end"
                noValidate
              >
                <div className="min-w-0 flex-1">
                  <label
                    htmlFor="seek-seconds"
                    className="block text-xs font-medium uppercase tracking-[0.14em] text-neutral-500"
                  >
                    Seek to (seconds)
                  </label>
                  <input
                    id="seek-seconds"
                    name="seek-seconds"
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step={0.1}
                    value={seekInput}
                    onChange={(event) => {
                      setSeekInput(event.target.value);
                      if (seekError) {
                        setSeekError(null);
                      }
                    }}
                    placeholder="0"
                    disabled={transportDisabledReason !== null}
                    title={transportDisabledReason ?? undefined}
                    className={`mt-1 ${INPUT_CLASSES}`}
                  />
                </div>
                <Button
                  type="submit"
                  variant="outline"
                  disabled={transportDisabledReason !== null}
                  title={transportDisabledReason ?? undefined}
                  className="h-10 shrink-0 rounded-lg border-neutral-300 px-4 text-sm font-semibold"
                >
                  Seek
                </Button>
              </form>
              {seekError && (
                <p role="alert" className="text-xs font-medium text-red-600">
                  {seekError}
                </p>
              )}

              <div className="border-t border-neutral-200 pt-4">
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">
                  YouTube video
                </p>
                <form
                  onSubmit={handleLoadVideo}
                  className="mt-2 space-y-2"
                  noValidate
                >
                  <label htmlFor="youtube-url" className="sr-only">
                    YouTube URL or video ID
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      id="youtube-url"
                      name="youtube-url"
                      type="text"
                      value={loadInput}
                      onChange={(event) => {
                        setLoadInput(event.target.value);
                        if (loadError) {
                          setLoadError(null);
                        }
                      }}
                      placeholder="YouTube URL or 11-character video ID"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={loaderDisabledReason !== null}
                      title={loaderDisabledReason ?? undefined}
                      aria-invalid={loadError ? true : undefined}
                      aria-describedby={loadError ? "youtube-url-error" : undefined}
                      className={INPUT_CLASSES}
                    />
                    <Button
                      type="submit"
                      variant="outline"
                      disabled={loaderDisabledReason !== null}
                      title={loaderDisabledReason ?? undefined}
                      className="h-10 shrink-0 rounded-lg border-neutral-300 px-4 text-sm font-semibold"
                    >
                      Load video
                    </Button>
                  </div>
                  {loadError && (
                    <p
                      id="youtube-url-error"
                      role="alert"
                      className="text-xs font-medium text-red-600"
                    >
                      {loadError}
                    </p>
                  )}
                </form>
                {loaderDisabledReason && (
                  <p className="mt-2 text-xs leading-5 text-neutral-500">
                    {loaderDisabledReason}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-neutral-200 pt-4 text-xs text-neutral-500">
                <span>
                  Video:{" "}
                  {hasVideo ? (
                    <span className="font-mono text-neutral-800">{videoId}</span>
                  ) : (
                    "none loaded"
                  )}
                </span>
                {playback && (
                  <span>
                    Server state:{" "}
                    <span className="font-medium text-neutral-700">
                      {playback.action}
                    </span>{" "}
                    at {playback.position.toFixed(1)}s
                  </span>
                )}
              </div>
            </div>
          </section>
        </div>

        <aside className="space-y-5">
          <section
            aria-labelledby="connection-heading"
            className="rounded-2xl border border-neutral-200 bg-white p-5"
          >
            <h2
              id="connection-heading"
              className="text-sm font-semibold text-neutral-950"
            >
              Connection
            </h2>
            <div className="mt-3 flex items-center gap-2 text-sm">
              <span
                aria-hidden="true"
                className={`size-2 shrink-0 rounded-full ${connectionDotClass(snapshot.status)}`}
              />
              <span className="font-medium text-neutral-900">
                {connectionStatusLine}
              </span>
            </div>
            {snapshot.statusReason &&
              (snapshot.status === "reconnecting" ||
                snapshot.status === "disconnected") && (
                <p className="mt-2 break-words text-xs leading-5 text-neutral-500">
                  {snapshot.statusReason}
                </p>
              )}
            {snapshot.status === "reconnecting" && (
              <p className="mt-2 text-xs leading-5 text-neutral-500">
                Retrying automatically with bounded exponential backoff.
              </p>
            )}
            {snapshot.status === "disconnected" && !snapshot.envError && (
              <Button
                type="button"
                variant="outline"
                onClick={reconnectNow}
                className="mt-4 h-9 rounded-full border-neutral-300 px-4 text-xs font-semibold"
              >
                Reconnect now
              </Button>
            )}
            {snapshot.calibration && (
              <dl className="mt-4 space-y-1 border-t border-neutral-200 pt-3 text-xs text-neutral-500">
                <div className="flex items-center justify-between gap-3">
                  <dt>Clock offset</dt>
                  <dd className="font-mono text-neutral-800">
                    {snapshot.calibration.offsetMs >= 0 ? "+" : ""}
                    {snapshot.calibration.offsetMs} ms
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt>Round-trip time</dt>
                  <dd className="font-mono text-neutral-800">
                    {snapshot.calibration.rttMs} ms
                  </dd>
                </div>
              </dl>
            )}
          </section>

          <section
            aria-label="Queue and listeners"
            className="rounded-2xl border border-neutral-200 bg-white p-5"
          >
            <div
              role="tablist"
              aria-label="Queue and listeners"
              className="flex gap-1 rounded-xl border border-neutral-200 bg-neutral-50 p-1"
            >
              <button
                type="button"
                role="tab"
                id="queue-tab"
                aria-selected={activeTab === "queue"}
                aria-controls="queue-panel"
                onClick={() => setActiveTab("queue")}
                className={`${tabBaseClasses} ${
                  activeTab === "queue"
                    ? "bg-white text-neutral-950 shadow-sm"
                    : "text-neutral-600 hover:text-neutral-950"
                }`}
              >
                Queue
                <span className="ml-1.5 text-[11px] font-medium text-neutral-500">
                  {snapshot.queue ? queueItems.length : "—"}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                id="listeners-tab"
                aria-selected={activeTab === "listeners"}
                aria-controls="listeners-panel"
                onClick={() => setActiveTab("listeners")}
                className={`${tabBaseClasses} ${
                  activeTab === "listeners"
                    ? "bg-white text-neutral-950 shadow-sm"
                    : "text-neutral-600 hover:text-neutral-950"
                }`}
              >
                Listeners
                <span className="ml-1.5 text-[11px] font-medium text-neutral-500">
                  {snapshot.roomState ? participants.length : "—"}
                </span>
              </button>
            </div>

            {activeTab === "queue" ? (
              <div
                role="tabpanel"
                id="queue-panel"
                aria-labelledby="queue-tab"
                className="mt-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-sm font-semibold text-neutral-950">
                    Queue
                  </h2>
                  <span
                    data-queue-count={queueItems.length}
                    className="text-xs font-medium text-neutral-500"
                  >
                    {snapshot.queue
                      ? `${queueItems.length} ${queueItems.length === 1 ? "item" : "items"}`
                      : "—"}
                  </span>
                </div>

                {!authenticated && (
                  <p className="mt-3 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs leading-5 text-neutral-600">
                    <span className="font-medium text-neutral-900">
                      Guest mode (read-only).
                    </span>{" "}
                    <Link
                      href="/login"
                      className="font-medium text-neutral-950 underline decoration-neutral-300 underline-offset-4 hover:decoration-neutral-950"
                    >
                      Sign in
                    </Link>{" "}
                    to add tracks and vote.
                  </p>
                )}

                {isHost && (
                  <div className="mt-3 space-y-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={handleQueueSkip}
                      disabled={!connected}
                      title={!connected ? connectionReason : undefined}
                      className="h-9 w-full rounded-lg border-neutral-300 px-3 text-xs font-semibold"
                    >
                      Skip to next track
                    </Button>
                    {savedPlaylists.length > 0 && (
                      <div className="flex gap-2">
                        <select
                          aria-label="Select saved playlist"
                          value={selectedPlaylistId}
                          onChange={(event) =>
                            setSelectedPlaylistId(event.target.value)
                          }
                          className="h-9 min-w-0 flex-1 rounded-lg border border-neutral-300 bg-white px-2.5 text-xs text-neutral-950 outline-none focus-visible:border-neutral-950"
                        >
                          {savedPlaylists.map((playlist) => (
                            <option key={playlist.id} value={playlist.id}>
                              {playlist.name} ({playlist.items.length})
                            </option>
                          ))}
                        </select>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={handleLoadSavedPlaylist}
                          disabled={!connected || !selectedPlaylistId}
                          className="h-9 shrink-0 rounded-lg border-neutral-300 px-3 text-xs font-semibold"
                        >
                          Load playlist
                        </Button>
                      </div>
                    )}
                    {playlistStatus && (
                      <p className="text-xs text-neutral-600">
                        {playlistStatus}
                      </p>
                    )}
                  </div>
                )}

                {authenticated && (
                  <form
                    onSubmit={handleQueueAdd}
                    className="mt-3 space-y-2"
                    noValidate
                  >
                    <label htmlFor="queue-youtube-url" className="sr-only">
                      Add YouTube link or video ID to queue
                    </label>
                    <input
                      id="queue-youtube-url"
                      name="queue-youtube-url"
                      type="text"
                      value={queueInput}
                      onChange={(event) => {
                        setQueueInput(event.target.value);
                        if (queueInputError) {
                          setQueueInputError(null);
                        }
                      }}
                      placeholder="YouTube link or video ID"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={!connected}
                      aria-invalid={queueInputError ? true : undefined}
                      aria-describedby={
                        queueInputError ? "queue-youtube-url-error" : undefined
                      }
                      className={INPUT_CLASSES}
                    />
                    <div className="flex gap-2">
                      <Button
                        type="submit"
                        variant="outline"
                        disabled={!connected || uploadingQueueMedia}
                        title={!connected ? connectionReason : undefined}
                        className="h-9 flex-1 rounded-lg border-neutral-300 px-3 text-xs font-semibold"
                      >
                        Add to queue
                      </Button>
                      <label className="inline-flex h-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-neutral-300 bg-white px-3 text-xs font-semibold text-neutral-900 hover:bg-neutral-50">
                        {uploadingQueueMedia
                          ? "Uploading…"
                          : "Upload Audio / Video"}
                        <input
                          type="file"
                          accept=".mp3,.m4a,.mp4,audio/mpeg,audio/mp4,audio/x-m4a,video/mp4"
                          disabled={!connected || uploadingQueueMedia}
                          className="sr-only"
                          onChange={(event) => {
                            const file = event.target.files?.[0] ?? null;
                            event.target.value = "";
                            void handleUploadQueueMedia(file);
                          }}
                        />
                      </label>
                    </div>
                    {queueInputError && (
                      <p
                        id="queue-youtube-url-error"
                        role="alert"
                        className="text-xs font-medium text-red-600"
                      >
                        {queueInputError}
                      </p>
                    )}
                  </form>
                )}

                {queueItems.length > 0 ? (
                  <ol className="mt-4 space-y-2" aria-label="Room queue">
                    {queueItems.map((item) => (
                      <li
                        key={item.id}
                        data-queue-item-id={item.id}
                        data-video-id={item.videoId}
                        className="rounded-xl border border-neutral-200 bg-white p-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-neutral-500">
                              #{item.position + 1} · {item.status}
                            </p>
                            <p className="mt-0.5 break-all font-mono text-sm font-semibold text-neutral-950">
                              {item.sourceType === "direct"
                                ? item.title || "Uploaded media"
                                : item.videoId}
                            </p>
                            <p className="mt-1 truncate text-xs text-neutral-500">
                              Added by{" "}
                              <span className="font-mono text-neutral-700">
                                {item.addedBy === snapshot.userId
                                  ? "you"
                                  : item.addedBy}
                              </span>
                            </p>
                          </div>
                          <span
                            aria-label={`Vote count ${item.voteCount}`}
                            className="shrink-0 rounded-full border border-neutral-200 px-2 py-0.5 text-xs font-semibold text-neutral-800"
                          >
                            {item.voteCount}
                          </span>
                        </div>
                        {authenticated && (
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleQueueVote(item.id, "up")}
                              disabled={!connected}
                              aria-label={`Upvote ${item.videoId}`}
                              className="inline-flex h-8 items-center rounded-lg border border-neutral-300 px-2.5 text-xs font-semibold text-neutral-800 transition-colors hover:border-neutral-950 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              ▲ Upvote
                            </button>
                            <button
                              type="button"
                              onClick={() => handleQueueVote(item.id, "down")}
                              disabled={!connected}
                              aria-label={`Downvote ${item.videoId}`}
                              className="inline-flex h-8 items-center rounded-lg border border-neutral-300 px-2.5 text-xs font-semibold text-neutral-800 transition-colors hover:border-neutral-950 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              ▼ Downvote
                            </button>
                            {isHost && (
                              <button
                                type="button"
                                onClick={() => handleQueueRemove(item.id)}
                                disabled={!connected}
                                aria-label={`Remove ${item.videoId} from queue`}
                                className="ml-auto inline-flex h-8 items-center rounded-lg border border-red-200 px-2.5 text-xs font-semibold text-red-700 transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                  </ol>
                ) : snapshot.status === "connected" ? (
                  <p className="mt-4 rounded-lg border border-dashed border-neutral-200 px-3 py-4 text-center text-xs leading-5 text-neutral-500">
                    The queue is empty.
                    {authenticated
                      ? " Add the first track with a YouTube link above."
                      : " Sign in to add the first track."}
                  </p>
                ) : (
                  <p className="mt-4 rounded-lg border border-dashed border-neutral-200 px-3 py-4 text-center text-xs leading-5 text-neutral-500">
                    {snapshot.status === "connecting" ||
                    snapshot.status === "reconnecting"
                      ? "Loading queue…"
                      : "Queue unavailable while disconnected."}
                  </p>
                )}
              </div>
            ) : (
              <div
                role="tabpanel"
                id="listeners-panel"
                aria-labelledby="listeners-tab"
                className="mt-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-sm font-semibold text-neutral-950">
                    Listeners
                  </h2>
                  <span
                    data-participant-count={participants.length}
                    className="text-xs font-medium text-neutral-500"
                  >
                    {snapshot.roomState
                      ? `${participants.length} in room`
                      : "—"}
                  </span>
                </div>
                {participants.length === 0 ? (
                  <p className="mt-3 text-xs leading-5 text-neutral-500">
                    {snapshot.status === "connected"
                      ? "Waiting for the server to confirm room membership…"
                      : "Listener list appears after the sync server confirms room membership."}
                  </p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {participants.map((participantId) => (
                      <li
                        key={participantId}
                        className="flex items-center justify-between gap-3 rounded-lg border border-neutral-200 px-3 py-2"
                      >
                        <span className="min-w-0 break-all font-mono text-xs text-neutral-700">
                          {participantId}
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          {participantId === snapshot.sessionId && (
                            <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-medium text-neutral-700">
                              You
                            </span>
                          )}
                          {participantId === snapshot.roomState?.hostId && (
                            <span className="rounded-full bg-neutral-950 px-2 py-0.5 text-[11px] font-medium text-white">
                              Host
                            </span>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
        </aside>
      </div>
    </main>
  );
}
