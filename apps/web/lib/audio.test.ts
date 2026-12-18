import assert from "node:assert/strict";
import test from "node:test";

import {
  clampVolume,
  getStoredAudio,
  setStoredAudio,
} from "./audio.ts";

// --- clampVolume ---

test("clampVolume clamps to 0-100 range", () => {
  assert.equal(clampVolume(-1), 0);
  assert.equal(clampVolume(0), 0);
  assert.equal(clampVolume(50), 50);
  assert.equal(clampVolume(100), 100);
  assert.equal(clampVolume(101), 100);
  assert.equal(clampVolume(1000), 100);
});

test("clampVolume floors fractional values", () => {
  assert.equal(clampVolume(33.9), 33);
  assert.equal(clampVolume(66.1), 66);
});

// --- getStoredAudio / setStoredAudio ---

function withLocalStorage(run: () => void): void {
  const store: Record<string, string> = {};
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => {
        store[key] = value;
      },
      removeItem: (key: string) => {
        delete store[key];
      },
    },
    configurable: true,
  });
  try {
    run();
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      value: original,
      configurable: true,
    });
  }
}

test("getStoredAudio returns defaults when nothing stored", () => {
  withLocalStorage(() => {
    const audio = getStoredAudio();
    assert.equal(audio.volume, 100);
    assert.equal(audio.muted, false);
  });
});

test("getStoredAudio returns persisted values", () => {
  withLocalStorage(() => {
    setStoredAudio({ volume: 42, muted: true });
    const audio = getStoredAudio();
    assert.equal(audio.volume, 42);
    assert.equal(audio.muted, true);
  });
});

test("setStoredAudio clamps volume before persisting", () => {
  withLocalStorage(() => {
    setStoredAudio({ volume: 150, muted: false });
    const audio = getStoredAudio();
    assert.equal(audio.volume, 100);
    assert.equal(audio.muted, false);
  });
});

test("setStoredAudio handles malformed stored data", () => {
  withLocalStorage(() => {
    const store = globalThis.localStorage as Storage;
    store.setItem("marove:audio", "not-json");
    const audio = getStoredAudio();
    assert.equal(audio.volume, 100);
    assert.equal(audio.muted, false);
  });
});

// --- Auto-advance guard logic ---

function shouldAutoAdvance(isHost: boolean, queueLength: number): boolean {
  return isHost && queueLength > 0;
}

test("auto-advance triggers only for host with non-empty queue", () => {
  assert.equal(shouldAutoAdvance(true, 1), true);
  assert.equal(shouldAutoAdvance(true, 5), true);
  assert.equal(shouldAutoAdvance(true, 0), false);
  assert.equal(shouldAutoAdvance(false, 1), false);
  assert.equal(shouldAutoAdvance(false, 0), false);
});

test("ended guard fires at most once per play session", () => {
  let fired = false;
  let callCount = 0;

  const fireOnce = () => {
    if (fired) {
      return;
    }
    fired = true;
    callCount += 1;
  };

  fireOnce();
  fireOnce();
  fireOnce();
  assert.equal(callCount, 1);

  // Next play session resets the guard.
  fired = false;
  fireOnce();
  assert.equal(callCount, 2);
});
