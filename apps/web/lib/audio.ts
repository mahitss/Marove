const AUDIO_STORAGE_KEY = "marove:audio";

export type AudioState = {
  /** Volume level from 0 to 100. */
  volume: number;
  /** Whether the player is muted. */
  muted: boolean;
};

const DEFAULT_AUDIO: AudioState = { volume: 100, muted: false };

function clampVolume(volume: number): number {
  return Math.min(100, Math.max(0, Math.floor(volume)));
}

export { clampVolume };

function getLocalStorage(): Storage | null {
  if (typeof globalThis === "undefined") {
    return null;
  }
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

/** Reads the persisted audio state from localStorage, without side effects. */
export function getStoredAudio(): AudioState {
  const storage = getLocalStorage();
  if (!storage) {
    return DEFAULT_AUDIO;
  }
  try {
    const raw = storage.getItem(AUDIO_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_AUDIO;
    }
    const parsed = JSON.parse(raw) as Partial<AudioState>;
    return {
      volume: clampVolume(
        typeof parsed.volume === "number" ? parsed.volume : DEFAULT_AUDIO.volume,
      ),
      muted: typeof parsed.muted === "boolean" ? parsed.muted : DEFAULT_AUDIO.muted,
    };
  } catch {
    // localStorage unavailable or malformed; fall back to defaults.
    return DEFAULT_AUDIO;
  }
}

/** Persists the audio state to localStorage. */
export function setStoredAudio(audio: AudioState): void {
  const storage = getLocalStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(
      AUDIO_STORAGE_KEY,
      JSON.stringify({
        volume: clampVolume(audio.volume),
        muted: !!audio.muted,
      }),
    );
  } catch {
    // localStorage unavailable; ignore.
  }
}
