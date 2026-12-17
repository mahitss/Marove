import assert from "node:assert/strict";
import test from "node:test";

import {
  computeClockSample,
  localTimeToServer,
  selectBestClockSample,
  serverTimeToLocal,
} from "./ntp.ts";

test("computes RTT and offset = serverTime - localTime", () => {
  const calibration = computeClockSample({
    clientSentAt: 1000,
    serverRecvAt: 2000,
    serverSentAt: 2010,
    clientReceivedAt: 1100,
  });

  // RTT = (1100 - 1000) - (2010 - 2000) = 90 ms
  // offset = ((2000 - 1000) + (2010 - 1100)) / 2 = 955 ms
  assert.deepEqual(calibration, { rttMs: 90, offsetMs: 955 });
});

test("computes a negative offset when the local clock is ahead", () => {
  const calibration = computeClockSample({
    clientSentAt: 5000,
    serverRecvAt: 1000,
    serverSentAt: 1020,
    clientReceivedAt: 5200,
  });

  // RTT = (5200 - 5000) - (1020 - 1000) = 180 ms
  // offset = ((1000 - 5000) + (1020 - 5200)) / 2 = -4090 ms
  assert.deepEqual(calibration, { rttMs: 180, offsetMs: -4090 });
});

test("rounds fractional milliseconds and clamps negative RTT to zero", () => {
  const fractional = computeClockSample({
    clientSentAt: 0,
    serverRecvAt: 100,
    serverSentAt: 105,
    clientReceivedAt: 111,
  });
  assert.deepEqual(fractional, { rttMs: 106, offsetMs: 47 });

  const inverted = computeClockSample({
    clientSentAt: 1000,
    serverRecvAt: 2000,
    serverSentAt: 2020,
    clientReceivedAt: 1005,
  });
  assert.equal(inverted.rttMs, 0);
  assert.equal(inverted.offsetMs, 1008);
});

test("selects the lowest-RTT sample and preserves order on ties", () => {
  assert.equal(selectBestClockSample([]), null);

  const first = { rttMs: 24, offsetMs: 10 };
  const best = { rttMs: 8, offsetMs: 12 };
  const second = { rttMs: 31, offsetMs: -4 };
  assert.deepEqual(selectBestClockSample([first, best, second]), best);

  const tied = { rttMs: 24, offsetMs: 99 };
  assert.deepEqual(selectBestClockSample([first, tied]), first);
});

test("converts timestamps between local and server clocks", () => {
  assert.equal(serverTimeToLocal(2000, 955), 1045);
  assert.equal(localTimeToServer(1045, 955), 2000);
  assert.equal(serverTimeToLocal(1020, -4090), 5110);
});
