"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AuthButton } from "@/components/auth-button";
import { BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { saveLastRoom } from "@/lib/last-room";
import type { Playlist, PlaylistItem } from "@/lib/playlists";
import { generateRoomCode } from "@/lib/room-code";

const INPUT_CLASSES =
  "h-10 w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-3 text-sm text-neutral-950 outline-none placeholder:text-neutral-400 focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10 disabled:cursor-not-allowed disabled:bg-neutral-50 disabled:text-neutral-400";

export function PlaylistsClient() {
  const router = useRouter();
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [loading, setLoading] = useState(true);
  const [unauthorized, setUnauthorized] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [trackUrl, setTrackUrl] = useState("");
  const [trackTitle, setTrackTitle] = useState("");
  const [addingTrack, setAddingTrack] = useState(false);
  const [uploadingMedia, setUploadingMedia] = useState(false);

  const loadPlaylists = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/playlists", {
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (response.status === 401) {
        setUnauthorized(true);
        setPlaylists([]);
        return;
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        setError(body.error ?? "Could not load playlists.");
        return;
      }
      setUnauthorized(false);
      const data = (await response.json()) as { playlists: Playlist[] };
      setPlaylists(data.playlists);
      setActiveId((current) =>
        current && data.playlists.some((p) => p.id === current)
          ? current
          : (data.playlists[0]?.id ?? null),
      );
    } catch {
      setError("Network error while loading playlists.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlaylists();
  }, [loadPlaylists]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setError("Enter a playlist name.");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const response = await fetch("/api/playlists", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ name: trimmed }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        playlist?: Playlist;
        error?: string;
      };
      if (!response.ok || !body.playlist) {
        setError(body.error ?? "Could not create playlist.");
        return;
      }
      setNewName("");
      setPlaylists((prev) => [body.playlist!, ...prev]);
      setActiveId(body.playlist.id);
    } catch {
      setError("Network error while creating playlist.");
    } finally {
      setCreating(false);
    }
  }

  async function handleDeletePlaylist(id: string) {
    setError(null);
    try {
      const response = await fetch(`/api/playlists/${id}`, {
        method: "DELETE",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        setError(body.error ?? "Could not delete playlist.");
        return;
      }
      setPlaylists((prev) => {
        const next = prev.filter((p) => p.id !== id);
        if (activeId === id) {
          setActiveId(next[0]?.id ?? null);
        }
        return next;
      });
    } catch {
      setError("Network error while deleting playlist.");
    }
  }

  async function handleAddTrack(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeId) {
      return;
    }
    if (!trackUrl.trim()) {
      setError("Paste a YouTube link or 11-character video ID.");
      return;
    }
    setAddingTrack(true);
    setError(null);
    try {
      const response = await fetch(`/api/playlists/${activeId}/items`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          urlOrId: trackUrl,
          title: trackTitle.trim() || undefined,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        item?: PlaylistItem;
        error?: string;
      };
      if (!response.ok || !body.item) {
        setError(body.error ?? "Could not add track.");
        return;
      }
      setTrackUrl("");
      setTrackTitle("");
      setPlaylists((prev) =>
        prev.map((playlist) =>
          playlist.id === activeId
            ? { ...playlist, items: [...playlist.items, body.item!] }
            : playlist,
        ),
      );
    } catch {
      setError("Network error while adding track.");
    } finally {
      setAddingTrack(false);
    }
  }

  async function handleUploadTrack(file: File | null) {
    if (!activeId || !file) {
      return;
    }
    setUploadingMedia(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const uploadRes = await fetch("/api/media/upload", {
        method: "POST",
        body: formData,
      });
      const uploadBody = (await uploadRes.json().catch(() => ({}))) as {
        url?: string;
        filename?: string;
        error?: string;
      };
      if (!uploadRes.ok || !uploadBody.url) {
        setError(uploadBody.error ?? "Upload failed.");
        return;
      }
      const response = await fetch(`/api/playlists/${activeId}/items`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          sourceType: "direct",
          mediaUrl: uploadBody.url,
          title: trackTitle.trim() || file.name.replace(/\.[^.]+$/, ""),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        item?: PlaylistItem;
        error?: string;
      };
      if (!response.ok || !body.item) {
        setError(body.error ?? "Could not save uploaded track to playlist.");
        return;
      }
      setTrackTitle("");
      setPlaylists((prev) =>
        prev.map((playlist) =>
          playlist.id === activeId
            ? { ...playlist, items: [...playlist.items, body.item!] }
            : playlist,
        ),
      );
    } catch {
      setError("Network error while uploading media.");
    } finally {
      setUploadingMedia(false);
    }
  }

  async function handleRemoveTrack(playlistId: string, itemId: string) {
    setError(null);
    try {
      const response = await fetch(
        `/api/playlists/${playlistId}/items/${itemId}`,
        {
          method: "DELETE",
          headers: { Accept: "application/json" },
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        setError(body.error ?? "Could not remove track.");
        return;
      }
      setPlaylists((prev) =>
        prev.map((playlist) =>
          playlist.id === playlistId
            ? {
                ...playlist,
                items: playlist.items.filter((item) => item.id !== itemId),
              }
            : playlist,
        ),
      );
    } catch {
      setError("Network error while removing track.");
    }
  }

  function handleStartRoomWithPlaylist(playlistId: string) {
    const code = generateRoomCode();
    saveLastRoom({ roomCode: code });
    router.push(`/room/${code}?playlist=${encodeURIComponent(playlistId)}`);
  }

  const activePlaylist = playlists.find((p) => p.id === activeId) ?? null;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-6 sm:px-10 lg:px-12">
      <header className="flex flex-wrap items-center justify-between gap-4 pt-8">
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
        <div className="flex items-center gap-3">
          <ThemeToggle />
          <AuthButton />
        </div>
      </header>

      <section className="flex flex-1 flex-col py-12">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.24em] text-neutral-500">
              Your library
            </p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.03em] text-neutral-950 sm:text-4xl">
              Saved playlists
            </h1>
          </div>
          <Link
            href="/?home=1"
            className="text-sm font-medium text-neutral-700 underline decoration-neutral-300 underline-offset-4 hover:text-neutral-950 hover:decoration-neutral-950"
          >
            ← Back to home
          </Link>
        </div>

        {error && (
          <p
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700"
          >
            {error}
          </p>
        )}

        {loading ? (
          <p className="mt-10 text-sm text-neutral-500">Loading playlists…</p>
        ) : unauthorized ? (
          <div className="mt-10 rounded-2xl border border-neutral-200 bg-white p-8">
            <p className="text-sm text-neutral-700">
              Sign in to create and save personal YouTube playlists.
            </p>
            <div className="mt-5">
              <Button
                type="button"
                onClick={() => router.push("/login?next=/playlists")}
                className="rounded-full px-5 text-sm font-semibold"
              >
                Sign in
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-8 grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
            <div className="space-y-4">
              <form
                onSubmit={handleCreate}
                className="rounded-2xl border border-neutral-200 bg-white p-4 space-y-2"
              >
                <label
                  htmlFor="new-playlist-name"
                  className="block text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500"
                >
                  New playlist
                </label>
                <input
                  id="new-playlist-name"
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Late night vibes"
                  maxLength={120}
                  className={INPUT_CLASSES}
                />
                <Button
                  type="submit"
                  disabled={creating}
                  className="h-9 w-full rounded-lg text-xs font-semibold"
                >
                  {creating ? "Creating…" : "Create playlist"}
                </Button>
              </form>

              <div className="space-y-2">
                {playlists.length === 0 ? (
                  <p className="rounded-2xl border border-dashed border-neutral-300 px-4 py-6 text-center text-xs text-neutral-500">
                    No playlists yet. Create your first one above.
                  </p>
                ) : (
                  playlists.map((playlist) => {
                    const selected = playlist.id === activeId;
                    return (
                      <div
                        key={playlist.id}
                        className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 transition-colors ${
                          selected
                            ? "border-neutral-950 bg-neutral-950 text-white"
                            : "border-neutral-200 bg-white text-neutral-950 hover:border-neutral-400"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setActiveId(playlist.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <p className="truncate text-sm font-semibold">
                            {playlist.name}
                          </p>
                          <p
                            className={`text-xs ${
                              selected ? "text-white/70" : "text-neutral-500"
                            }`}
                          >
                            {playlist.items.length}{" "}
                            {playlist.items.length === 1 ? "track" : "tracks"}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeletePlaylist(playlist.id)}
                          aria-label={`Delete ${playlist.name}`}
                          className={`shrink-0 rounded-md px-2 py-1 text-xs font-medium ${
                            selected
                              ? "text-white/80 hover:bg-white/15 hover:text-white"
                              : "text-neutral-500 hover:bg-red-50 hover:text-red-600"
                          }`}
                        >
                          Delete
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-neutral-200 bg-white p-6">
              {!activePlaylist ? (
                <p className="text-sm text-neutral-500">
                  Select or create a playlist to add YouTube tracks.
                </p>
              ) : (
                <div className="space-y-6">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 pb-4">
                    <div className="min-w-0">
                      <h2 className="truncate text-xl font-semibold text-neutral-950">
                        {activePlaylist.name}
                      </h2>
                      <p className="text-xs text-neutral-500">
                        {activePlaylist.items.length}{" "}
                        {activePlaylist.items.length === 1 ? "track" : "tracks"}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() =>
                        handleStartRoomWithPlaylist(activePlaylist.id)
                      }
                      disabled={activePlaylist.items.length === 0}
                      className="rounded-full px-4 text-xs font-semibold"
                    >
                      Start room with playlist
                    </Button>
                  </div>

                  <form
                    onSubmit={handleAddTrack}
                    className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,180px)_auto_auto]"
                  >
                    <input
                      type="text"
                      value={trackUrl}
                      onChange={(e) => setTrackUrl(e.target.value)}
                      placeholder="YouTube URL or 11-char ID"
                      aria-label="YouTube URL or video ID"
                      className={INPUT_CLASSES}
                    />
                    <input
                      type="text"
                      value={trackTitle}
                      onChange={(e) => setTrackTitle(e.target.value)}
                      placeholder="Optional title"
                      aria-label="Optional track title"
                      maxLength={200}
                      className={INPUT_CLASSES}
                    />
                    <Button
                      type="submit"
                      disabled={addingTrack || uploadingMedia}
                      className="h-10 shrink-0 rounded-lg px-4 text-xs font-semibold"
                    >
                      {addingTrack ? "Adding…" : "Add track"}
                    </Button>
                    <label className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-neutral-300 bg-white px-3 text-xs font-semibold text-neutral-900 hover:bg-neutral-50">
                      {uploadingMedia ? "Uploading…" : "Upload Audio / Video"}
                      <input
                        type="file"
                        accept=".mp3,.m4a,.mp4,audio/mpeg,audio/mp4,audio/x-m4a,video/mp4"
                        disabled={uploadingMedia}
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0] ?? null;
                          e.target.value = "";
                          void handleUploadTrack(file);
                        }}
                      />
                    </label>
                  </form>

                  {activePlaylist.items.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-neutral-300 px-4 py-8 text-center text-sm text-neutral-500">
                      No tracks yet. Paste a YouTube link above to add one.
                    </p>
                  ) : (
                    <ol className="divide-y divide-neutral-200">
                      {activePlaylist.items.map((item, idx) => (
                        <li
                          key={item.id}
                          className="flex items-center justify-between gap-3 py-3"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <span className="w-6 shrink-0 font-mono text-xs text-neutral-400">
                              {idx + 1}.
                            </span>
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-neutral-950">
                                {item.title}
                              </p>
                              <p className="font-mono text-xs text-neutral-500">
                                {item.sourceType === "direct"
                                  ? "Direct audio/video"
                                  : item.videoId}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              void handleRemoveTrack(activePlaylist.id, item.id)
                            }
                            className="shrink-0 rounded-md px-2.5 py-1 text-xs font-medium text-neutral-500 hover:bg-red-50 hover:text-red-600"
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
