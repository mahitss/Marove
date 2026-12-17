export const CLOCK_PROBE_COUNT = 3;

export type ClockSample = {
  clientSentAt: number;
  serverRecvAt: number;
  serverSentAt: number;
  clientReceivedAt: number;
};

export type ClockCalibration = {
  /** Round-trip network delay in milliseconds. */
  rttMs: number;
  /** serverTime - localTime in milliseconds. */
  offsetMs: number;
};

/**
 * NTP-style four-timestamp calculation.
 *
 * clientSentAt (t0) and clientReceivedAt (t3) use the local clock;
 * serverRecvAt (t1) and serverSentAt (t2) use the server clock.
 *
 *   RTT    = (t3 - t0) - (t2 - t1)
 *   offset = ((t1 - t0) + (t2 - t3)) / 2
 */
export function computeClockSample(sample: ClockSample): ClockCalibration {
  const roundTripMs =
    sample.clientReceivedAt -
    sample.clientSentAt -
    (sample.serverSentAt - sample.serverRecvAt);
  const rawOffsetMs =
    (sample.serverRecvAt -
      sample.clientSentAt +
      (sample.serverSentAt - sample.clientReceivedAt)) /
    2;

  return {
    rttMs: Math.max(0, Math.round(roundTripMs)),
    offsetMs: Math.round(rawOffsetMs),
  };
}

/** Chooses the lowest-RTT calibration sample, or null when none exist. */
export function selectBestClockSample(
  samples: readonly ClockCalibration[],
): ClockCalibration | null {
  if (samples.length === 0) {
    return null;
  }
  let best = samples[0];
  for (const sample of samples.slice(1)) {
    if (sample.rttMs < best.rttMs) {
      best = sample;
    }
  }
  return best;
}

/** Converts a server timestamp (Unix ms) into the local clock domain. */
export function serverTimeToLocal(serverTs: number, offsetMs: number): number {
  return serverTs - offsetMs;
}

/** Converts a local timestamp (Unix ms) into the server clock domain. */
export function localTimeToServer(localTs: number, offsetMs: number): number {
  return localTs + offsetMs;
}
