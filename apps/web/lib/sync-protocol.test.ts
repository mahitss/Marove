import assert from "node:assert/strict";
import test from "node:test";

import {
  CLOCK_PROBE_COUNT,
  RECONNECT_MAX_ATTEMPTS,
  isQueueVoteDirection,
  isRateLimitedError,
  parseServerMessage,
  reconnectDelayMs,
} from "./sync-protocol.ts";

test("protocol clock probe count is three", () => {
  assert.equal(CLOCK_PROBE_COUNT, 3);
  assert.equal(RECONNECT_MAX_ATTEMPTS, 5);
});

test("parses every server message emitted by the Go hub", () => {
  assert.deepEqual(
    parseServerMessage(
      JSON.stringify({
        type: "session:ready",
        clientId: "c_abc123",
        serverTs: 1700000000000,
      }),
    ),
    {
      type: "session:ready",
      clientId: "c_abc123",
      serverTs: 1700000000000,
      authenticated: false,
    },
  );

  assert.deepEqual(
    parseServerMessage(
      JSON.stringify({
        type: "time:pong",
        clientSentAt: 10,
        serverRecvAt: 20,
        serverSentAt: 30,
      }),
    ),
    {
      type: "time:pong",
      clientSentAt: 10,
      serverRecvAt: 20,
      serverSentAt: 30,
    },
  );

  assert.deepEqual(
    parseServerMessage(
      JSON.stringify({
        type: "room:state",
        roomId: "ABCD-EFGH",
        revision: 4,
        hostId: "c_host",
        participants: ["c_host", "c_listener"],
        playback: {
          action: "play",
          position: 12.5,
          startAtServerTs: 1700000000250,
          videoId: "dQw4w9WgXcQ",
        },
        serverTs: 1700000000000,
      }),
    ),
    {
      type: "room:state",
      roomId: "ABCD-EFGH",
      revision: 4,
      hostId: "c_host",
      participants: ["c_host", "c_listener"],
      playback: {
        action: "play",
        position: 12.5,
        startAtServerTs: 1700000000250,
        videoId: "dQw4w9WgXcQ",
      },
      serverTs: 1700000000000,
    },
  );

  assert.deepEqual(
    parseServerMessage(
      JSON.stringify({
        type: "playback:sync",
        roomId: "ABCD-EFGH",
        revision: 5,
        action: "pause",
        position: 42,
        startAtServerTs: 1700000000250,
        senderId: "c_host",
        serverTs: 1700000000000,
        videoId: "dQw4w9WgXcQ",
      }),
    ),
    {
      type: "playback:sync",
      roomId: "ABCD-EFGH",
      revision: 5,
      action: "pause",
      position: 42,
      startAtServerTs: 1700000000250,
      senderId: "c_host",
      serverTs: 1700000000000,
      videoId: "dQw4w9WgXcQ",
    },
  );

  assert.deepEqual(
    parseServerMessage(
      JSON.stringify({ type: "room:left", roomId: "ABCD-EFGH" }),
    ),
    { type: "room:left", roomId: "ABCD-EFGH" },
  );

  assert.deepEqual(
    parseServerMessage(
      JSON.stringify({
        type: "error",
        code: "invalid_action",
        message: "action must be play, pause, or seek",
      }),
    ),
    {
      type: "error",
      code: "invalid_action",
      message: "action must be play, pause, or seek",
    },
  );

  assert.deepEqual(
    parseServerMessage(
      JSON.stringify({
        type: "error:forbidden",
        code: "forbidden",
        message: "only the room host may control playback",
      }),
    ),
    {
      type: "error:forbidden",
      code: "forbidden",
      message: "only the room host may control playback",
    },
  );
});

test("drops malformed, unknown, and unsafe messages", () => {
  for (const raw of [
    "",
    "not json",
    "null",
    "[]",
    JSON.stringify({}),
    JSON.stringify({ type: "unknown:thing" }),
    JSON.stringify({ type: "session:ready", clientId: "", serverTs: 1 }),
    JSON.stringify({ type: "time:pong", clientSentAt: "x" }),
    JSON.stringify({
      type: "room:state",
      roomId: "R",
      revision: 1,
      hostId: "h",
      participants: ["h", 4],
      playback: { action: "pause", position: 0, startAtServerTs: 0 },
      serverTs: 1,
    }),
    JSON.stringify({
      type: "room:state",
      roomId: "R",
      revision: 1,
      hostId: "h",
      participants: ["h"],
      playback: { action: "stop", position: 0, startAtServerTs: 0 },
      serverTs: 1,
    }),
    JSON.stringify({
      type: "playback:sync",
      roomId: "R",
      revision: 1,
      action: "play",
      position: -1,
      startAtServerTs: 0,
      senderId: "h",
      serverTs: 1,
    }),
    JSON.stringify({ type: "error", code: "x" }),
  ]) {
    assert.equal(parseServerMessage(raw), null, `expected null for ${raw}`);
  }
});

test("drops invalid videoId fields instead of trusting them", () => {
  const sync = parseServerMessage(
    JSON.stringify({
      type: "playback:sync",
      roomId: "R",
      revision: 1,
      action: "play",
      position: 0,
      startAtServerTs: 0,
      senderId: "h",
      serverTs: 1,
      videoId: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    }),
  );
  assert.ok(sync && sync.type === "playback:sync");
  assert.equal(sync.videoId, undefined);

  const state = parseServerMessage(
    JSON.stringify({
      type: "room:state",
      roomId: "R",
      revision: 1,
      hostId: "h",
      participants: ["h"],
      playback: {
        action: "pause",
        position: 0,
        startAtServerTs: 0,
        videoId: "<iframe>",
      },
      serverTs: 1,
    }),
  );
  assert.ok(state && state.type === "room:state");
  assert.equal(state.playback.videoId, undefined);
});

test("computes bounded exponential reconnect delays", () => {
  assert.equal(reconnectDelayMs(1), 500);
  assert.equal(reconnectDelayMs(2), 1000);
  assert.equal(reconnectDelayMs(3), 2000);
  assert.equal(reconnectDelayMs(4), 4000);
  assert.equal(reconnectDelayMs(5), 8000);
  assert.equal(reconnectDelayMs(6), 8000);
  assert.equal(reconnectDelayMs(100), 8000);
  assert.equal(reconnectDelayMs(0), 500);
});

test("parses queue:state broadcasts with validated items", () => {
  const parsed = parseServerMessage(
    JSON.stringify({
      type: "queue:state",
      roomId: "ABCD-EFGH",
      revision: 3,
      items: [
        {
          id: "c_host-1700000000000",
          videoId: "dQw4w9WgXcQ",
          addedBy: "user-123",
          position: 0,
          voteCount: 2,
          status: "queued",
        },
        {
          id: "c_other-1700000000001",
          videoId: "M7lc1UVf-VE",
          addedBy: "user-456",
          position: 1,
          voteCount: -1,
          status: "playing",
        },
      ],
      serverTs: 1700000000000,
    }),
  );
  assert.deepEqual(parsed, {
    type: "queue:state",
    roomId: "ABCD-EFGH",
    revision: 3,
    items: [
      {
        id: "c_host-1700000000000",
        videoId: "dQw4w9WgXcQ",
        addedBy: "user-123",
        position: 0,
        voteCount: 2,
        status: "queued",
      },
      {
        id: "c_other-1700000000001",
        videoId: "M7lc1UVf-VE",
        addedBy: "user-456",
        position: 1,
        voteCount: -1,
        status: "playing",
      },
    ],
    serverTs: 1700000000000,
  });

  assert.deepEqual(
    parseServerMessage(
      JSON.stringify({
        type: "queue:state",
        roomId: "ABCD-EFGH",
        revision: 4,
        items: [],
        serverTs: 1700000000000,
      }),
    ),
    {
      type: "queue:state",
      roomId: "ABCD-EFGH",
      revision: 4,
      items: [],
      serverTs: 1700000000000,
    },
  );
});

test("rejects queue:state with invalid YouTube IDs or malformed items", () => {
  const base = {
    type: "queue:state",
    roomId: "ABCD-EFGH",
    revision: 1,
    serverTs: 1700000000000,
  };
  const validItem = {
    id: "item-1",
    videoId: "dQw4w9WgXcQ",
    addedBy: "user-123",
    position: 0,
    voteCount: 0,
    status: "queued",
  };
  for (const badItem of [
    { ...validItem, videoId: "https://youtu.be/dQw4w9WgXcQ" },
    { ...validItem, videoId: "dQw4w9WgXcQ!" },
    { ...validItem, videoId: "short" },
    { ...validItem, videoId: "" },
    { ...validItem, id: "" },
    { ...validItem, addedBy: "" },
    { ...validItem, position: -1 },
    { ...validItem, position: "0" },
    { ...validItem, voteCount: "1" },
    { ...validItem, status: "deleted" },
    { ...validItem, status: "" },
    null,
  ]) {
    const raw = JSON.stringify({ ...base, items: [badItem] });
    assert.equal(
      parseServerMessage(raw),
      null,
      `expected null for ${JSON.stringify(badItem)}`,
    );
  }
  assert.equal(
    parseServerMessage(JSON.stringify({ ...base, items: "not-an-array" })),
    null,
  );
  assert.equal(
    parseServerMessage(JSON.stringify({ ...base, revision: -1, items: [] })),
    null,
  );
});

test("parses authenticated session:ready identity fields", () => {
  const parsed = parseServerMessage(
    JSON.stringify({
      type: "session:ready",
      clientId: "c_abc123",
      serverTs: 1700000000000,
      authenticated: true,
      userId: "user-123",
      displayName: "Listener",
      platformRole: "user",
    }),
  );
  assert.deepEqual(parsed, {
    type: "session:ready",
    clientId: "c_abc123",
    serverTs: 1700000000000,
    authenticated: true,
    userId: "user-123",
    displayName: "Listener",
    platformRole: "user",
  });
});

test("parses error rates and detects rate-limit errors", () => {
  const limited = parseServerMessage(
    JSON.stringify({
      type: "error:rate_limited",
      code: "rate_limited",
      message: "too many requests; slow down",
    }),
  );
  assert.deepEqual(limited, {
    type: "error:rate_limited",
    code: "rate_limited",
    message: "too many requests; slow down",
  });
  assert.ok(limited && limited.type === "error:rate_limited");
  assert.equal(isRateLimitedError(limited), true);
  assert.equal(
    isRateLimitedError({ type: "error", code: "rate_limited", message: "x" }),
    true,
  );
  assert.equal(
    isRateLimitedError({ type: "error", code: "forbidden", message: "x" }),
    false,
  );

  const unauthorized = parseServerMessage(
    JSON.stringify({
      type: "error:unauthorized",
      code: "unauthorized",
      message: "invalid, expired, or replayed ticket",
    }),
  );
  assert.deepEqual(unauthorized, {
    type: "error:unauthorized",
    code: "unauthorized",
    message: "invalid, expired, or replayed ticket",
  });

  assert.equal(isQueueVoteDirection("up"), true);
  assert.equal(isQueueVoteDirection("down"), true);
  assert.equal(isQueueVoteDirection("sideways"), false);
});
