import assert from "node:assert/strict";
import test from "node:test";

import {
  bindMediaSessionHandlers,
  updateMediaSessionMetadata,
  updateMediaSessionPlaybackState,
} from "./media-session.ts";

class FakeMediaMetadata {
  title: string;
  artist: string;
  album: string;
  artwork: ReadonlyArray<MediaImage>;

  constructor(init: MediaMetadataInit = {}) {
    this.title = init.title ?? "";
    this.artist = init.artist ?? "";
    this.album = init.album ?? "";
    this.artwork = init.artwork ?? [];
  }
}

test("media session helpers no-op cleanly when unsupported", () => {
  assert.equal(
    updateMediaSessionMetadata(
      { title: "Track" },
      { navigatorLike: {}, MediaMetadataImpl: FakeMediaMetadata as unknown as typeof MediaMetadata },
    ),
    false,
  );
  assert.equal(updateMediaSessionPlaybackState("playing", {}), false);
  const cleanup = bindMediaSessionHandlers({ onPlay: () => {} }, {});
  cleanup();
});

test("media session metadata and playback state update accurately", () => {
  const session = {
    metadata: null as MediaMetadata | null,
    playbackState: "none" as "none" | "paused" | "playing",
    setActionHandler: () => {},
  };

  assert.equal(
    updateMediaSessionMetadata(
      {
        title: "Test Track",
        artist: "MAROVE",
        album: "Room ABCD-EFGH",
        artwork: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        navigatorLike: { mediaSession: session },
        MediaMetadataImpl: FakeMediaMetadata as unknown as typeof MediaMetadata,
      },
    ),
    true,
  );
  const meta = session.metadata as unknown as FakeMediaMetadata;
  assert.equal(meta.title, "Test Track");
  assert.equal(meta.artist, "MAROVE");
  assert.equal(meta.album, "Room ABCD-EFGH");
  assert.equal(meta.artwork.length, 1);

  assert.equal(updateMediaSessionPlaybackState("playing", { mediaSession: session }), true);
  assert.equal(session.playbackState, "playing");

  assert.equal(
    updateMediaSessionMetadata(null, { navigatorLike: { mediaSession: session } }),
    true,
  );
  assert.equal(session.metadata, null);
});

test("bindMediaSessionHandlers registers handlers, ignores unsupported actions, and clears on cleanup", () => {
  const registered = new Map<
    string,
    ((details?: { seekTime?: number }) => void) | null
  >();
  const session = {
    metadata: null as MediaMetadata | null,
    setActionHandler(
      action: "play" | "pause" | "nexttrack" | "seekto",
      handler: ((details?: { seekTime?: number }) => void) | null,
    ) {
      if (action === "nexttrack") {
        throw new TypeError("unsupported action");
      }
      registered.set(action, handler);
    },
  };

  let played = 0;
  let paused = 0;
  const seeks: number[] = [];
  const cleanup = bindMediaSessionHandlers(
    {
      onPlay: () => {
        played += 1;
      },
      onPause: () => {
        paused += 1;
      },
      onSeekTo: (seconds) => {
        seeks.push(seconds);
      },
      onNextTrack: () => {},
    },
    { mediaSession: session },
  );

  registered.get("play")?.();
  registered.get("pause")?.();
  registered.get("seekto")?.({ seekTime: 42.5 });
  registered.get("seekto")?.({ seekTime: -5 });
  registered.get("seekto")?.({ seekTime: Number.NaN });
  registered.get("seekto")?.(undefined);
  assert.equal(played, 1);
  assert.equal(paused, 1);
  assert.deepEqual(seeks, [42.5]);

  cleanup();
  assert.equal(registered.get("play"), null);
  assert.equal(registered.get("pause"), null);
  assert.equal(registered.get("seekto"), null);
});
