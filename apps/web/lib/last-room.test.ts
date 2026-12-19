import assert from "node:assert/strict";
import test from "node:test";

import {
  LAST_ROOM_STORAGE_KEY,
  LAST_ROOM_TTL_MS,
  clearLastRoom,
  readLastRoom,
  saveLastRoom,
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
