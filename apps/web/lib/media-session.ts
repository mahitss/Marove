export type MediaSessionTrackMetadata = {
  title: string;
  artist?: string;
  album?: string;
  artwork?: ReadonlyArray<{
    src: string;
    sizes?: string;
    type?: string;
  }>;
};

export type MediaSessionHandlers = {
  onPlay?: () => void;
  onPause?: () => void;
  onNextTrack?: () => void;
  onSeekTo?: (seekTimeSeconds: number) => void;
};

type MediaSessionAction = "play" | "pause" | "nexttrack" | "seekto";

type MediaSessionActionHandler = (details?: { seekTime?: number }) => void;

type MediaSessionLike = {
  metadata: MediaMetadata | null;
  playbackState?: "none" | "paused" | "playing";
  setActionHandler(
    action: MediaSessionAction,
    handler: MediaSessionActionHandler | null,
  ): void;
};

type MediaMetadataCtor = new (init?: MediaMetadataInit) => MediaMetadata;

function getMediaSession(
  nav: { mediaSession?: MediaSessionLike } | undefined = typeof navigator !==
  "undefined"
    ? (navigator as { mediaSession?: MediaSessionLike })
    : undefined,
): MediaSessionLike | null {
  if (!nav || !nav.mediaSession) {
    return null;
  }
  return nav.mediaSession;
}

/**
 * Updates navigator.mediaSession metadata when supported by the browser.
 * Pass null to clear metadata when no track is loaded.
 */
export function updateMediaSessionMetadata(
  info: MediaSessionTrackMetadata | null,
  options?: {
    navigatorLike?: { mediaSession?: MediaSessionLike };
    MediaMetadataImpl?: MediaMetadataCtor;
  },
): boolean {
  const session = getMediaSession(options?.navigatorLike);
  if (!session) {
    return false;
  }
  if (!info) {
    session.metadata = null;
    return true;
  }
  const Ctor =
    options?.MediaMetadataImpl ??
    (typeof MediaMetadata !== "undefined" ? MediaMetadata : undefined);
  if (!Ctor) {
    return false;
  }
  try {
    session.metadata = new Ctor({
      title: info.title,
      artist: info.artist ?? "MAROVE",
      album: info.album ?? "Listening Room",
      artwork: info.artwork ? [...info.artwork] : undefined,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Updates navigator.mediaSession.playbackState safely.
 */
export function updateMediaSessionPlaybackState(
  state: "none" | "paused" | "playing",
  navigatorLike?: { mediaSession?: MediaSessionLike },
): boolean {
  const session = getMediaSession(navigatorLike);
  if (!session) {
    return false;
  }
  try {
    session.playbackState = state;
    return true;
  } catch {
    return false;
  }
}

/**
 * Registers Media Session action handlers (`play`, `pause`, `nexttrack`,
 * `seekto`) and returns a cleanup function that clears them. Unsupported
 * actions are ignored.
 */
export function bindMediaSessionHandlers(
  handlers: MediaSessionHandlers,
  navigatorLike?: { mediaSession?: MediaSessionLike },
): () => void {
  const session = getMediaSession(navigatorLike);
  if (!session || typeof session.setActionHandler !== "function") {
    return () => {};
  }

  const seekHandler: MediaSessionActionHandler | null = handlers.onSeekTo
    ? (details) => {
        const raw = details?.seekTime;
        if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
          return;
        }
        handlers.onSeekTo?.(raw);
      }
    : null;

  const actions: Array<[MediaSessionAction, MediaSessionActionHandler | null]> =
    [
      ["play", handlers.onPlay ?? null],
      ["pause", handlers.onPause ?? null],
      ["nexttrack", handlers.onNextTrack ?? null],
      ["seekto", seekHandler],
    ];

  for (const [action, handler] of actions) {
    try {
      session.setActionHandler(action, handler);
    } catch {
      // Ignore action types unsupported by the current browser/OS.
    }
  }

  return () => {
    for (const [action] of actions) {
      try {
        session.setActionHandler(action, null);
      } catch {
        // Ignore cleanup errors for unsupported action types.
      }
    }
  };
}
