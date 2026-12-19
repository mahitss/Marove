import assert from "node:assert/strict";
import test from "node:test";

import {
  LAST_ROOM_STORAGE_KEY,
  LAST_ROOM_TTL_MS,
  clearLastRoom,
  readLastRoom,
  saveLastRoom,
  shouldAutoResumeLastRoom,
} from "./last-room.ts";

function makeMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

test("saveLastRoom and readLastRoom round-trip validated state", () => {
  const storage = makeMemoryStorage();
  const now = 1_700_000_000_000;

  assert.equal(
    saveLastRoom(
      {
        roomCode: "abcd-efgh",
        activeTab: "listeners",
        videoId: "dQw4w9WgXcQ",
        updatedAt: now,
      },
      storage,
    ),
    true,
  );
  assert.deepEqual(readLastRoom(storage, now + 1000), {
    roomCode: "ABCD-EFGH",
    path: "/room/ABCD-EFGH",
    activeTab: "listeners",
    videoId: "dQw4w9WgXcQ",
    updatedAt: now,
  });
});

test("saveLastRoom drops invalid video IDs and rejects invalid room codes", () => {
  const storage = makeMemoryStorage();
  const now = 1_700_000_000_000;

  assert.equal(saveLastRoom({ roomCode: "bad code!", updatedAt: now }, storage), false);
  assert.equal(readLastRoom(storage, now), null);

  assert.equal(
    saveLastRoom(
      { roomCode: "ROOM-1", videoId: "not-a-valid-id", updatedAt: now },
      storage,
    ),
    true,
  );
  assert.deepEqual(readLastRoom(storage, now), {
    roomCode: "ROOM-1",
    path: "/room/ROOM-1",
    activeTab: "queue",
    updatedAt: now,
  });
});

test("readLastRoom expires stale entries and ignores malformed JSON", () => {
  const storage = makeMemoryStorage();
  const now = 1_700_000_000_000;

  saveLastRoom({ roomCode: "ROOM-1", updatedAt: now }, storage);
  assert.equal(readLastRoom(storage, now + LAST_ROOM_TTL_MS + 1), null);

  storage.setItem(LAST_ROOM_STORAGE_KEY, "not-json");
  assert.equal(readLastRoom(storage, now), null);
});

test("clearLastRoom removes persisted room state", () => {
  const storage = makeMemoryStorage();
  const now = 1_700_000_000_000;

  saveLastRoom({ roomCode: "ROOM-1", updatedAt: now }, storage);
  clearLastRoom(storage);
  assert.equal(readLastRoom(storage, now), null);
});

test("shouldAutoResumeLastRoom auto-redirects unless explicitly viewing home", () => {
  assert.equal(shouldAutoResumeLastRoom("", true), true);
  assert.equal(shouldAutoResumeLastRoom("", false), true);
  assert.equal(shouldAutoResumeLastRoom("?utm=pwa", false), true);
  assert.equal(shouldAutoResumeLastRoom("?home=1", true), false);
  assert.equal(shouldAutoResumeLastRoom("?home=1", false), false);
});

test("readLastRoom stays backward compatible with legacy entries lacking path", () => {
  const storage = makeMemoryStorage();
  const now = 1_700_000_000_000;
  storage.setItem(
    LAST_ROOM_STORAGE_KEY,
    JSON.stringify({ roomCode: "old-room", activeTab: "queue", updatedAt: now }),
  );
  assert.deepEqual(readLastRoom(storage, now), {
    roomCode: "OLD-ROOM",
    path: "/room/OLD-ROOM",
    activeTab: "queue",
    updatedAt: now,
  });
});
