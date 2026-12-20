"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { getSyncEnv } from "@/lib/env";
import {
  HEALTH_RETRY_DELAYS_MS,
  HEALTH_SLOW_HINT_MS,
  HEALTH_TIMEOUT_MS,
  getHealthRetryDelayMs,
  isRetryableHealthError,
  isRetryableHealthStatus,
} from "@/lib/health-check";
import {
  clearLastRoom,
  isStandaloneDisplayMode,
  readLastRoom,
  saveLastRoom,
  shouldAutoResumeLastRoom,
  type LastRoomState,
} from "@/lib/last-room";
import type { Playlist } from "@/lib/playlists";
import { generateRoomCode, isValidRoomCode, normalizeRoomCode } from "@/lib/room-code";

type HealthState =
  | { status: "checking"; waking?: boolean; retryAttempt?: number }
  | { status: "reachable"; latencyMs: number }
  | { status: "unreachable"; detail: string }
  | { status: "unconfigured"; detail: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function HomeActions() {
  const router = useRouter();
  const [joinCode, setJoinCode] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthState>({ status: "checking" });
  const [refreshCount, setRefreshCount] = useState(0);
  const [lastRoom, setLastRoom] = useState<LastRoomState | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState("");

  useEffect(() => {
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
          setPlaylists(data.playlists);
        }
      })
      .catch(() => {
        // Guests or offline users simply don't see saved playlists.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const saved = readLastRoom();
    if (!saved) {
      return;
    }
    const search =
      typeof window !== "undefined" ? window.location.search : "";
    if (shouldAutoResumeLastRoom(search, isStandaloneDisplayMode())) {
      router.replace(saved.path);
      return;
    }
    Promise.resolve().then(() => {
      setLastRoom(saved);
    });
  }, [router]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const env = getSyncEnv();

    if (!env.ok) {
      // Resolve outside the synchronous effect body so React does not warn
      // about cascading renders; the UI shows "Checking…" for one tick.
      Promise.resolve().then(() => {
        if (!cancelled) {
          setHealth({ status: "unconfigured", detail: env.reason });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    const startedAt = performance.now();
    const deadlineAt = startedAt + HEALTH_TIMEOUT_MS;
    const slowTimer = window.setTimeout(() => {
      if (!cancelled) {
        setHealth((current) =>
          current.status === "checking" ? { status: "checking", waking: true } : current,
        );
      }
    }, HEALTH_SLOW_HINT_MS);
    const timeout = window.setTimeout(() => {
      controller.abort();
    }, HEALTH_TIMEOUT_MS);
    let retryTimer: number | undefined;

    function runCheck(attempt: number) {
      // Use the same-origin BFF proxy so privacy/ad blockers never block
      // direct cross-origin fetches to *.onrender.com/healthz.
      fetch("/api/sync-health", {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
        headers: { Accept: "application/json" },
      })
        .then(async (response) => {
          if (!response.ok) {
            // Render Free returns transient 502/503/504 while waking from sleep.
            const nextDelay = getHealthRetryDelayMs(attempt);
            if (
              isRetryableHealthStatus(response.status) &&
              nextDelay !== null &&
              performance.now() + nextDelay < deadlineAt
            ) {
              throw new Error(`retry:${response.status}`);
            }
            throw new Error(`Health check returned HTTP ${response.status}.`);
          }
          const payload: unknown = await response.json();
          if (!isRecord(payload) || payload.status !== "ok") {
            throw new Error("Health check returned an unexpected response.");
          }
          if (!cancelled) {
            window.clearTimeout(slowTimer);
            window.clearTimeout(timeout);
            setHealth({
              status: "reachable",
              latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
            });
          }
        })
        .catch((error: unknown) => {
          if (cancelled) {
            return;
          }
          const isAbort =
            error instanceof DOMException && error.name === "AbortError";
          const message = error instanceof Error ? error.message : "";
          const nextDelay = getHealthRetryDelayMs(attempt);

          if (
            isRetryableHealthError(error) &&
            nextDelay !== null &&
            performance.now() + nextDelay < deadlineAt
          ) {
            setHealth({ status: "checking", waking: true, retryAttempt: attempt });
            retryTimer = window.setTimeout(() => {
              if (!cancelled) {
                runCheck(attempt + 1);
              }
            }, nextDelay);
            return;
          }

          window.clearTimeout(slowTimer);
          window.clearTimeout(timeout);
          const detail = isAbort
            ? "The health check timed out while waiting for the sync server."
            : error instanceof Error && !message.startsWith("retry:")
              ? error.message
              : "The sync server could not be reached.";
          setHealth({ status: "unreachable", detail });
        });
    }

    runCheck(1);

    return () => {
      cancelled = true;
      window.clearTimeout(slowTimer);
      window.clearTimeout(timeout);
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
      }
      controller.abort();
    };
  }, [refreshCount]);

  function handleCreateRoom() {
    const code = generateRoomCode();
    saveLastRoom({ roomCode: code });
    const suffix = selectedPlaylistId
      ? `?playlist=${encodeURIComponent(selectedPlaylistId)}`
      : "";
    router.push(`/room/${code}${suffix}`);
  }

  function handleRecheck() {
    const env = getSyncEnv();
    setHealth(
      env.ok
        ? { status: "checking" }
        : { status: "unconfigured", detail: env.reason },
    );
    setRefreshCount((count) => count + 1);
  }

  function handleJoinRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = normalizeRoomCode(joinCode);
    if (!isValidRoomCode(normalized)) {
      setJoinError(
        "Enter a valid room code: letters, digits, hyphens, or underscores (maximum 64 characters).",
      );
      return;
    }
    setJoinError(null);
    saveLastRoom({ roomCode: normalized });
    router.push(`/room/${normalized}`);
  }

  const dotClass =
    health.status === "reachable"
      ? "bg-emerald-600"
      : health.status === "checking"
        ? "bg-amber-500"
        : "bg-red-600";

  const statusLine =
    health.status === "checking"
      ? health.waking
        ? "Waking up sync server..."
        : "Checking sync server…"
      : health.status === "reachable"
        ? `Sync server reachable · ${health.latencyMs} ms`
        : health.status === "unreachable"
          ? "Sync server unreachable"
          : "Sync server not configured";

  const statusDetail =
    health.status === "checking"
      ? health.waking
        ? health.retryAttempt
          ? `The sync server is waking from sleep (cold starts can take 30–60s). Retrying (${health.retryAttempt}/${HEALTH_RETRY_DELAYS_MS.length})…`
          : "The sync server may be waking from sleep (cold starts can take 30–60s)."
        : "Checking sync server status."
      : health.status === "reachable"
        ? 'Sync server responded {"status":"ok"}.'
        : health.status === "unreachable"
          ? `${health.detail} Wait a moment and click Re-check if the server is waking from sleep, and confirm NEXT_PUBLIC_SYNC_URL points at it.`
          : health.detail;

  return (
    <div className="mt-10 max-w-3xl space-y-5">
      {lastRoom && (
        <div
          role="region"
          aria-label="Resume last room"
          className="flex flex-col gap-3 rounded-2xl border border-neutral-300 bg-white p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0">
            <p className="text-sm font-semibold text-neutral-950">
              Resume room{" "}
              <span className="font-mono tracking-wide">
                {lastRoom.roomCode}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-neutral-500">
              Pick up where you left off and resync with the room.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => router.push(lastRoom.path)}
              className="rounded-full px-4 text-xs font-semibold"
            >
              Resume room
            </Button>
            <button
              type="button"
              onClick={() => {
                clearLastRoom();
                setLastRoom(null);
              }}
              className="rounded-full px-2.5 py-1 text-xs font-medium text-neutral-500 underline decoration-neutral-300 underline-offset-4 hover:text-neutral-950 hover:decoration-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      <div
        role="status"
        aria-live="polite"
        data-health-status={health.status}
        className="flex flex-col gap-3 rounded-2xl border border-neutral-200 bg-neutral-50 p-4 sm:flex-row sm:items-start sm:justify-between"
      >
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className={`mt-2 size-2 shrink-0 rounded-full ${dotClass}`}
          />
          <div className="min-w-0">
            <p className="text-sm font-medium leading-6 text-neutral-900">
              {statusLine}
            </p>
            <p className="mt-0.5 break-words text-xs leading-5 text-neutral-500">
              {statusDetail}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleRecheck}
          disabled={health.status === "checking"}
          className="w-fit shrink-0 rounded-full px-3 py-1 text-xs font-semibold text-neutral-700 underline decoration-neutral-300 underline-offset-4 transition-colors hover:text-neutral-950 hover:decoration-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950 disabled:cursor-not-allowed disabled:text-neutral-400 disabled:no-underline"
        >
          {health.status === "checking" ? "Checking…" : "Re-check"}
        </button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section
          aria-labelledby="create-room-heading"
          className="rounded-2xl border border-neutral-200 bg-white p-6 sm:p-7"
        >
          <h2
            id="create-room-heading"
            className="text-base font-semibold text-neutral-950"
          >
            Start a listening room
          </h2>
          <p className="mt-2 text-sm leading-6 text-neutral-600">
            Generate a room code and become the room host. Share the code so
            listeners can join your synchronized session.
          </p>
          <div className="mt-5 space-y-3">
            {playlists.length > 0 && (
              <div>
                <label
                  htmlFor="start-playlist"
                  className="block text-xs font-medium uppercase tracking-[0.14em] text-neutral-500"
                >
                  Start with playlist (optional)
                </label>
                <select
                  id="start-playlist"
                  value={selectedPlaylistId}
                  onChange={(event) => setSelectedPlaylistId(event.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-neutral-300 bg-white px-3 text-sm text-neutral-950 outline-none focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10"
                >
                  <option value="">None (empty room)</option>
                  {playlists.map((playlist) => (
                    <option key={playlist.id} value={playlist.id}>
                      {playlist.name} ({playlist.items.length})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <Button
              type="button"
              onClick={handleCreateRoom}
              className="h-11 rounded-full px-5 text-sm font-semibold"
            >
              Create Room
            </Button>
          </div>
        </section>

        <section
          aria-labelledby="join-room-heading"
          className="rounded-2xl border border-neutral-200 bg-white p-6 sm:p-7"
        >
          <h2
            id="join-room-heading"
            className="text-base font-semibold text-neutral-950"
          >
            Join with a code
          </h2>
          <p className="mt-2 text-sm leading-6 text-neutral-600">
            Enter the room code shared by the host to join as a listener.
          </p>
          <form onSubmit={handleJoinRoom} className="mt-5 space-y-2" noValidate>
            <label
              htmlFor="join-code"
              className="block text-xs font-medium uppercase tracking-[0.14em] text-neutral-500"
            >
              Room code
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="join-code"
                name="room-code"
                type="text"
                value={joinCode}
                onChange={(event) => {
                  setJoinCode(event.target.value);
                  if (joinError) {
                    setJoinError(null);
                  }
                }}
                placeholder="ABCD-EFGH"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={64}
                aria-invalid={joinError ? true : undefined}
                aria-describedby={joinError ? "join-code-error" : undefined}
                className="h-11 w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-4 font-mono text-sm uppercase tracking-wider text-neutral-950 outline-none placeholder:text-neutral-400 focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10"
              />
              <Button
                type="submit"
                variant="outline"
                className="h-11 shrink-0 rounded-full border-neutral-300 px-5 text-sm font-semibold"
              >
                Join room
              </Button>
            </div>
            {joinError && (
              <p
                id="join-code-error"
                role="alert"
                className="text-xs font-medium text-red-600"
              >
                {joinError}
              </p>
            )}
          </form>
        </section>
      </div>
    </div>
  );
}
