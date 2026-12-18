import assert from "node:assert/strict";
import test from "node:test";

import {
  computeExpectedPosition,
  hasExcessiveDrift,
} from "./playback.ts";

test("computes advancing expected position for play actions", () => {
  const playback = {
    action: "play" as const,
    position: 10,
    startAtServerTs: 100_000,
  };

  assert.equal(
    computeExpectedPosition(playback, 102_500, true),
    12.5,
  );
  assert.equal(
    computeExpectedPosition(playback, 99_000, false),
    10,
  );
  assert.equal(
    computeExpectedPosition(
      { action: "play", position: 10, startAtServerTs: 0 },
      102_500,
      true,
    ),
    10,
  );
});

test("keeps pause and paused seek positions fixed", () => {
  const paused = {
    action: "pause" as const,
    position: 42,
    startAtServerTs: 100_000,
  };
  assert.equal(computeExpectedPosition(paused, 500_000, true), 42);

  const seekPaused = {
    action: "seek" as const,
    position: 30,
    startAtServerTs: 100_000,
  };
  assert.equal(computeExpectedPosition(seekPaused, 103_000, false), 30);
});

test("advances a seek action while the player is playing", () => {
  const seekPlaying = {
    action: "seek" as const,
    position: 30,
    startAtServerTs: 100_000,
  };
  assert.equal(
    computeExpectedPosition(seekPlaying, 103_000, true),
    33,
  );
});

test("flags drift only when it exceeds 250 ms", () => {
  assert.equal(hasExcessiveDrift(10.25, 10), false);
  assert.equal(hasExcessiveDrift(9.75, 10), false);
  assert.equal(hasExcessiveDrift(10.251, 10), true);
  assert.equal(hasExcessiveDrift(9.749, 10), true);
  assert.equal(hasExcessiveDrift(10.5, 10, 0.5), false);
  assert.equal(hasExcessiveDrift(10.6, 10, 0.5), true);
});

test("computeExpectedPosition advances from position using ms-elapsed (no unit mismatch)", () => {
  const playback = {
    action: "play" as const,
    position: 10,
    startAtServerTs: 100_000,
  };
  // 250 ms elapsed -> +0.25s
  assert.equal(computeExpectedPosition(playback, 100_250, true), 10.25);
  // 1000 ms elapsed -> +1s
  assert.equal(computeExpectedPosition(playback, 101_000, true), 11);
  // paused does not advance regardless of elapsed
  assert.equal(
    computeExpectedPosition({ ...playback, action: "pause" }, 101_000, true),
    10,
  );
});

test("hasExcessiveDrift flags the buffering-restart scenario (current 0 vs advancing expected)", () => {
  // YouTube getCurrentTime() returns 0 while buffering; expected keeps advancing.
  assert.equal(hasExcessiveDrift(0, 10.25), true);
  assert.equal(hasExcessiveDrift(0, 0.1), false);
  assert.equal(hasExcessiveDrift(0, 0.251), true);
});
