"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { BrandMark } from "@/components/brand-mark";
import { Button } from "@/components/ui/button";
import {
  YouTubePlayer,
  type YouTubePlayerHandle,
} from "@/components/youtube-player";
import { DRIFT_THRESHOLD_SECONDS } from "@/lib/playback";
import { isValidRoomCode, normalizeRoomCode } from "@/lib/room-code";
import { RECONNECT_MAX_ATTEMPTS } from "@/lib/sync-protocol";
import {
  useSyncRoom,
  type RoomConnectionStatus,
} from "@/lib/use-sync-room";
import { extractYouTubeVideoId, isValidYouTubeVideoId } from "@/lib/youtube";

const DRIFT_TOLERANCE_MS = Math.round(DRIFT_THRESHOLD_SECONDS * 1000);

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

function roleBadgeClasses(role: "host" | "listener" | "pending"): string {
  switch (role) {
    case "host":
      return "bg-neutral-950 text-white";
    case "listener":
      return "border border-neutral-300 bg-white text-neutral-900";
    case "pending":
      return "border border-neutral-200 bg-neutral-50 text-neutral-600";
  }
}

export function RoomClient({ code }: { code: string }) {
  const normalizedCode = normalizeRoomCode(code);
  const validCode = isValidRoomCode(normalizedCode);

  const { snapshot, sendControl, reconnectNow } = useSyncRoom(
    validCode ? normalizedCode : null,
  );
  const playerRef = useRef<YouTubePlayerHandle | null>(null);
  const [loadInput, setLoadInput] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [seekInput, setSeekInput] = useState("");
  const [seekError, setSeekError] = useState<string | null>(null);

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
  const isHost =
    snapshot.sessionId !== null &&
    snapshot.roomState !== null &&
    snapshot.sessionId === snapshot.roomState.hostId;

  const playback = snapshot.playback;
  const videoId =
    playback?.videoId && isValidYouTubeVideoId(playback.videoId)
      ? playback.videoId
      : null;
  const hasVideo = videoId !== null;

  const role: "host" | "listener" | "pending" =
    snapshot.roomState && snapshot.sessionId
      ? isHost
        ? "host"
        : "listener"
      : "pending";

  const roleLabel =
    role === "host"
      ? "Host"
      : role === "listener"
        ? "Listener"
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
    : !isHost
      ? "Only the host can control playback."
      : !hasVideo
        ? "Load a YouTube video first."
        : null;

  const loaderDisabledReason = !connected
    ? connectionReason
    : !isHost
      ? "Only the host can load or change the YouTube video."
      : null;

  const participants = snapshot.roomState?.participants ?? [];

  function handlePlay() {
    if (transportDisabledReason !== null) {
      return;
    }
    setSeekError(null);
    const position = Math.max(0, playerRef.current?.getCurrentTime() ?? 0);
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

  const connectionStatusLine = connectionLabel(
    snapshot.status,
    snapshot.reconnectAttempt,
  );

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col px-6 sm:px-10 lg:px-12">
      <header className="flex flex-wrap items-center justify-between gap-4 py-8">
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
          <Link
            href="/"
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
              <YouTubePlayer
                ref={playerRef}
                videoId={videoId}
                playback={playback}
                clockOffsetMs={snapshot.calibration?.offsetMs ?? 0}
              />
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

            {snapshot.serverError && (
              <p
                role="alert"
                className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium leading-5 text-red-700"
              >
                {snapshot.serverError.message}
                {snapshot.serverError.code
                  ? ` (${snapshot.serverError.code})`
                  : ""}
              </p>
            )}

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
            aria-labelledby="listeners-heading"
            className="rounded-2xl border border-neutral-200 bg-white p-5"
          >
            <div className="flex items-center justify-between gap-3">
              <h2
                id="listeners-heading"
                className="text-sm font-semibold text-neutral-950"
              >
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
          </section>
        </aside>
      </div>
    </main>
  );
}
