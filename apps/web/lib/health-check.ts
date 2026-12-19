export const HEALTH_TIMEOUT_MS = 60_000;
export const HEALTH_SLOW_HINT_MS = 3_000;
/** Backoff delays (ms) for automatic retries after failed /healthz attempts. */
export const HEALTH_RETRY_DELAYS_MS = [2_000, 4_000, 8_000] as const;

export function getHealthRetryDelayMs(failedAttempt: number): number | null {
  if (!Number.isInteger(failedAttempt) || failedAttempt < 1) {
    return null;
  }
  const index = failedAttempt - 1;
  return index < HEALTH_RETRY_DELAYS_MS.length
    ? HEALTH_RETRY_DELAYS_MS[index]
    : null;
}

export function isRetryableHealthStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

export function isRetryableHealthError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") {
    return false;
  }
  if (error instanceof TypeError) {
    return true;
  }
  if (error instanceof Error) {
    return (
      error.message.startsWith("retry:") ||
      error.message === "Failed to fetch" ||
      error.message === "Load failed" ||
      error.message.toLowerCase().includes("networkerror")
    );
  }
  return false;
}
