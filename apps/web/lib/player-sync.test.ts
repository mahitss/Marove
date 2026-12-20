import assert from "node:assert/strict";
import test from "node:test";

import {
  ACTIVATION_CHECK_DELAY_MS,
  LISTENER_WATCHDOG_INTERVAL_MS,
  LISTENER_WATCHDOG_MAX_RETRIES,
  MAX_SCHEDULE_DELAY_MS,
  PLAY_RETRY_DELAY_MS,
  YT_PLAYER_STATE,
  buildYouTubePlayerVars,
  computeCueStartSeconds,
  computeScheduleDelayMs,
  executeRemotePlayback,
  readLivePlayerState,
  reconcilePausedFrame,
  runListenerPlaybackWatchdog,
  sanitizeSeekSeconds,
  sanitizeStartSeconds,
  shouldRetryListenerPlay,
  shouldRunDriftCorrection,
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
    setVolume(volume: number) {
      calls.push(`volume:${volume}`);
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

test("computeCueStartSeconds returns sanitized integer startSeconds", () => {
  assert.equal(
    computeCueStartSeconds(
      { action: "pause", position: 33.5, startAtServerTs: 10_000 },
      50_000,
    ),
    33,
  );
  assert.equal(
    computeCueStartSeconds(
      { action: "play", position: 20, startAtServerTs: 10_000 },
      25_800,
    ),
    35,
  );
  assert.equal(
    computeCueStartSeconds(
      { action: "pause", position: Number.NaN, startAtServerTs: 10_000 },
      25_000,
    ),
    0,
  );
  assert.equal(
    computeCueStartSeconds(
      { action: "pause", position: -12, startAtServerTs: 10_000 },
      25_000,
    ),
    0,
  );
});

test("buildYouTubePlayerVars keeps clean non-deprecated params and guards origin", () => {
  const httpsVars = buildYouTubePlayerVars("https://marove.vercel.app");
  assert.equal(httpsVars.enablejsapi, 1);
  assert.equal(httpsVars.playsinline, 1);
  assert.equal(httpsVars.rel, 0);
  assert.equal(httpsVars.origin, "https://marove.vercel.app");
  assert.equal("modestbranding" in httpsVars, false);

  const nullOriginVars = buildYouTubePlayerVars("null");
  assert.equal("origin" in nullOriginVars, false);
  assert.equal(nullOriginVars.enablejsapi, 1);
});

test("sanitizeSeekSeconds and sanitizeStartSeconds reject non-finite and negative values", () => {
  for (const bad of [Number.NaN, -1, -0.001, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]) {
    assert.equal(sanitizeSeekSeconds(bad), 0);
    assert.equal(sanitizeStartSeconds(bad), 0);
  }
  assert.equal(sanitizeSeekSeconds(42.75), 42.75);
  assert.equal(sanitizeStartSeconds(42.75), 42);
});

test("syncPlayerFromGesture unmutes, sets volume 100, seeks to expected timestamp, and plays", () => {
  const { player, calls } = makeMockPlayer(0);
  const expected = syncPlayerFromGesture({
    player,
    playback: { action: "play", position: 10, startAtServerTs: 10_000 },
    serverNowMs: 18_500,
  });

  assert.equal(expected, 18.5);
  assert.deepEqual(calls, ["unMute", "volume:100", "seek:18.5", "play"]);
});

test("shouldRunDriftCorrection skips host and only runs for playing listeners", () => {
  assert.equal(ACTIVATION_CHECK_DELAY_MS, 1000);
  assert.equal(
    shouldRunDriftCorrection({
      isHost: true,
      action: "play",
      playerState: YT_PLAYER_STATE.PLAYING,
    }),
    false,
  );
  assert.equal(
    shouldRunDriftCorrection({
      isHost: false,
      action: "play",
      playerState: YT_PLAYER_STATE.PLAYING,
    }),
    true,
  );
  assert.equal(
    shouldRunDriftCorrection({
      isHost: false,
      action: "pause",
      playerState: YT_PLAYER_STATE.PAUSED,
    }),
    false,
  );
  assert.equal(
    shouldRunDriftCorrection({
      isHost: false,
      action: "play",
      playerState: YT_PLAYER_STATE.BUFFERING,
    }),
    false,
  );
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

test("executeRemotePlayback with forceSeek always calls seekTo before playVideo", () => {
  const { player, calls } = makeMockPlayer(20);
  const result = executeRemotePlayback({
    player,
    playback: { action: "play", position: 20, startAtServerTs: 10_000 },
    playerState: YT_PLAYER_STATE.PLAYING,
    serverNowMs: 10_020,
    forceSeek: true,
  });

  assert.equal(result.calledPlay, true);
  assert.equal(result.calledPause, false);
  assert.equal(result.soughtTo, 20.02);
  assert.deepEqual(calls, ["seek:20.02", "play"]);
});

test("Play -> Pause -> Play cycle forces seekTo + playVideo on the second play", () => {
  const { player, calls } = makeMockPlayer(0);

  // 1. First play at 10s.
  executeRemotePlayback({
    player,
    playback: { action: "play", position: 10, startAtServerTs: 10_000 },
    playerState: YT_PLAYER_STATE.CUED,
    serverNowMs: 10_000,
    forceSeek: true,
  });
  // 2. Host pauses at 25.4s.
  executeRemotePlayback({
    player,
    playback: { action: "pause", position: 25.4, startAtServerTs: 25_400 },
    playerState: YT_PLAYER_STATE.PLAYING,
    serverNowMs: 25_400,
  });
  // 3. Second play at 25.4s while Listener is paused (even if timestamp matches).
  const resumed = executeRemotePlayback({
    player,
    playback: { action: "play", position: 25.4, startAtServerTs: 30_000 },
    playerState: YT_PLAYER_STATE.PAUSED,
    serverNowMs: 30_000,
    forceSeek: true,
  });

  assert.deepEqual(resumed, {
    soughtTo: 25.4,
    calledPlay: true,
    calledPause: false,
  });
  assert.deepEqual(calls, [
    "seek:10",
    "play",
    "pause",
    "seek:25.4",
    "seek:25.4",
    "play",
  ]);
});

test("readLivePlayerState and shouldRetryListenerPlay detect stuck listeners", () => {
  assert.equal(PLAY_RETRY_DELAY_MS, 400);
  assert.equal(
    readLivePlayerState({ getPlayerState: () => YT_PLAYER_STATE.PAUSED }, YT_PLAYER_STATE.PLAYING),
    YT_PLAYER_STATE.PAUSED,
  );
  assert.equal(
    readLivePlayerState({}, YT_PLAYER_STATE.PLAYING),
    YT_PLAYER_STATE.PLAYING,
  );
  assert.equal(shouldRetryListenerPlay(YT_PLAYER_STATE.PAUSED), true);
  assert.equal(shouldRetryListenerPlay(YT_PLAYER_STATE.CUED), true);
  assert.equal(shouldRetryListenerPlay(YT_PLAYER_STATE.UNSTARTED), true);
  assert.equal(shouldRetryListenerPlay(YT_PLAYER_STATE.PLAYING), false);
});

test("runListenerPlaybackWatchdog recovers dropped Listener and surfaces overlay after 2 failures", () => {
  assert.equal(LISTENER_WATCHDOG_INTERVAL_MS, 1800);
  assert.equal(LISTENER_WATCHDOG_MAX_RETRIES, 2);

  let state: number = YT_PLAYER_STATE.PAUSED;
  const { player, calls } = makeMockPlayer(12);
  player.getPlayerState = () => state;

  const playback = {
    action: "play" as const,
    position: 20,
    startAtServerTs: 10_000,
  };

  // Attempt 1: dropped to PAUSED while room is playing -> seekTo + playVideo.
  const first = runListenerPlaybackWatchdog({
    player,
    isHost: false,
    playback,
    fallbackState: YT_PLAYER_STATE.PLAYING,
    serverNowMs: 15_000,
    consecutiveFailures: 0,
  });
  assert.equal(first.action, "retry");
  assert.equal(first.nextFailures, 1);
  assert.equal(first.targetTime, 25);
  assert.deepEqual(calls, ["seek:25", "play"]);

  // Attempt 2: still PAUSED -> second auto-resume retry.
  const second = runListenerPlaybackWatchdog({
    player,
    isHost: false,
    playback,
    fallbackState: YT_PLAYER_STATE.PLAYING,
    serverNowMs: 16_800,
    consecutiveFailures: first.nextFailures,
  });
  assert.equal(second.action, "retry");
  assert.equal(second.nextFailures, 2);
  assert.equal(second.targetTime, 26.8);

  // After 2 failed retries -> surface "Tap to resume sync" overlay instead of looping.
  const blocked = runListenerPlaybackWatchdog({
    player,
    isHost: false,
    playback,
    fallbackState: YT_PLAYER_STATE.PLAYING,
    serverNowMs: 18_600,
    consecutiveFailures: second.nextFailures,
  });
  assert.equal(blocked.action, "needs_activation");
  assert.equal(blocked.nextFailures, 2);

  // Once playing again -> resets failure count to 0 and no-ops.
  state = YT_PLAYER_STATE.PLAYING;
  const healthy = runListenerPlaybackWatchdog({
    player,
    isHost: false,
    playback,
    fallbackState: YT_PLAYER_STATE.PAUSED,
    serverNowMs: 20_000,
    consecutiveFailures: blocked.nextFailures,
  });
  assert.equal(healthy.action, "noop");
  assert.equal(healthy.nextFailures, 0);

  // Never triggers on Host.
  state = YT_PLAYER_STATE.PAUSED;
  const hostCheck = runListenerPlaybackWatchdog({
    player,
    isHost: true,
    playback,
    fallbackState: YT_PLAYER_STATE.PAUSED,
    serverNowMs: 20_000,
    consecutiveFailures: 0,
  });
  assert.equal(hostCheck.action, "noop");
  assert.equal(hostCheck.nextFailures, 0);
});

test("executeRemotePlayback sanitizes NaN and negative positions before seekTo", () => {
  const nanCase = makeMockPlayer(10);
  const nanResult = executeRemotePlayback({
    player: nanCase.player,
    playback: { action: "pause", position: Number.NaN, startAtServerTs: 10_000 },
    playerState: YT_PLAYER_STATE.PLAYING,
    serverNowMs: 10_000,
  });
  assert.equal(nanResult.soughtTo, 0);
  assert.deepEqual(nanCase.calls, ["pause", "seek:0"]);

  const negCase = makeMockPlayer(10);
  const negResult = executeRemotePlayback({
    player: negCase.player,
    playback: { action: "seek", position: -5, startAtServerTs: 10_000 },
    playerState: YT_PLAYER_STATE.PAUSED,
    serverNowMs: 10_000,
  });
  assert.equal(negResult.soughtTo, 0);
  assert.deepEqual(negCase.calls, ["seek:0"]);
});
