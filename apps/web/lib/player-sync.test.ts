import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_SCHEDULE_DELAY_MS,
  YT_PLAYER_STATE,
  computeCueStartSeconds,
  computeScheduleDelayMs,
  executeRemotePlayback,
  reconcilePausedFrame,
  syncPlayerFromGesture,
  type SyncablePlayer,
} from "./player-sync.ts";

function makeMockPlayer(initialTime = 0) {
  const calls: string[] = [];
  let currentTime = initialTime;
  const player: SyncablePlayer = {
    playVideo() {
      calls.push("play");
    },
    pauseVideo() {
      calls.push("pause");
    },
    seekTo(seconds: number) {
      currentTime = seconds;
      calls.push(`seek:${seconds}`);
    },
    getCurrentTime() {
      return currentTime;
    },
    unMute() {
      calls.push("unMute");
    },
  };
  return { player, calls };
}

test("computeScheduleDelayMs runs pause and seek immediately and clamps play delay", () => {
  const now = 10_000;
  // Even with a badly skewed clock, pause and seek execute immediately.
  assert.equal(
    computeScheduleDelayMs(
      { action: "pause", position: 15, startAtServerTs: now + 5000 },
      now,
      0,
    ),
    0,
  );
  assert.equal(
    computeScheduleDelayMs(
      { action: "seek", position: 30, startAtServerTs: now + 5000 },
      now,
      0,
    ),
    0,
  );
  // Play honours short lead time.
  assert.equal(
    computeScheduleDelayMs(
      { action: "play", position: 0, startAtServerTs: now + 250 },
      now,
      0,
    ),
    250,
  );
  // Play clamps runaway delay caused by skewed/uncalibrated clocks.
  assert.equal(
    computeScheduleDelayMs(
      { action: "play", position: 0, startAtServerTs: now + 9000 },
      now,
      0,
    ),
    MAX_SCHEDULE_DELAY_MS,
  );
  // Past/immediate play executes at 0 ms.
  assert.equal(
    computeScheduleDelayMs(
      { action: "play", position: 0, startAtServerTs: now - 100 },
      now,
      0,
    ),
    0,
  );
});

test("host pause immediately pauses listener and seeks to exact timestamp", () => {
  const { player, calls } = makeMockPlayer(44.2);
  const result = executeRemotePlayback({
    player,
    playback: { action: "pause", position: 42.5, startAtServerTs: 10_250 },
    playerState: YT_PLAYER_STATE.PLAYING,
    serverNowMs: 10_000,
  });

  assert.deepEqual(result, {
    soughtTo: 42.5,
    calledPlay: false,
    calledPause: true,
  });
  assert.deepEqual(calls, ["pause", "seek:42.5"]);
});

test("host pause during mid-transition buffering pauses before and after seek", () => {
  const { player, calls } = makeMockPlayer(12);
  executeRemotePlayback({
    player,
    playback: { action: "pause", position: 18.75, startAtServerTs: 10_250 },
    playerState: YT_PLAYER_STATE.BUFFERING,
    serverNowMs: 10_000,
  });

  assert.deepEqual(calls, ["pause", "seek:18.75", "pause"]);
});

test("host play seeks listener to expected timestamp and starts playback", () => {
  const { player, calls } = makeMockPlayer(0);
  const result = executeRemotePlayback({
    player,
    playback: { action: "play", position: 20, startAtServerTs: 10_000 },
    playerState: YT_PLAYER_STATE.PAUSED,
    serverNowMs: 12_000,
  });

  assert.deepEqual(result, {
    soughtTo: 22,
    calledPlay: true,
    calledPause: false,
  });
  assert.deepEqual(calls, ["seek:22", "play"]);
});

test("host seek preserves paused/playing state and aligns exact timestamp", () => {
  const paused = makeMockPlayer(5);
  executeRemotePlayback({
    player: paused.player,
    playback: { action: "seek", position: 95.5, startAtServerTs: 10_250 },
    playerState: YT_PLAYER_STATE.PAUSED,
    serverNowMs: 10_000,
  });
  assert.deepEqual(paused.calls, ["seek:95.5"]);

  const playing = makeMockPlayer(5);
  executeRemotePlayback({
    player: playing.player,
    playback: { action: "seek", position: 95.5, startAtServerTs: 10_000 },
    playerState: YT_PLAYER_STATE.PLAYING,
    serverNowMs: 11_000,
  });
  assert.deepEqual(playing.calls, ["seek:96.5", "play"]);
});

test("computeCueStartSeconds uses exact paused position and advancing play position", () => {
  assert.equal(
    computeCueStartSeconds(
      { action: "pause", position: 33.5, startAtServerTs: 10_000 },
      50_000,
    ),
    33.5,
  );
  assert.equal(
    computeCueStartSeconds(
      { action: "play", position: 20, startAtServerTs: 10_000 },
      25_000,
    ),
    35,
  );
});

test("syncPlayerFromGesture unmutes, seeks to expected timestamp, and plays", () => {
  const { player, calls } = makeMockPlayer(0);
  const expected = syncPlayerFromGesture({
    player,
    playback: { action: "play", position: 10, startAtServerTs: 10_000 },
    serverNowMs: 18_500,
  });

  assert.equal(expected, 18.5);
  assert.deepEqual(calls, ["unMute", "seek:18.5", "play"]);
});

test("paused event forces seekTo even when within the normal 250ms playing drift guard", () => {
  // Player is at 42.60s; host paused at 42.50s (0.10s diff < 0.25s drift guard).
  const { player, calls } = makeMockPlayer(42.6);
  const result = executeRemotePlayback({
    player,
    playback: { action: "pause", position: 42.5, startAtServerTs: 10_250 },
    playerState: YT_PLAYER_STATE.PAUSED,
    serverNowMs: 10_000,
  });

  assert.deepEqual(result, {
    soughtTo: 42.5,
    calledPlay: false,
    calledPause: true,
  });
  assert.deepEqual(calls, ["pause", "seek:42.5"]);
});

test("reconcilePausedFrame re-seeks once if settled drift exceeds 0.15s", () => {
  const drifted = makeMockPlayer(42.7);
  assert.equal(
    reconcilePausedFrame({ player: drifted.player, targetTime: 42.5 }),
    true,
  );
  assert.deepEqual(drifted.calls, ["seek:42.5", "pause"]);

  const aligned = makeMockPlayer(42.58);
  assert.equal(
    reconcilePausedFrame({ player: aligned.player, targetTime: 42.5 }),
    false,
  );
  assert.deepEqual(aligned.calls, []);
});
