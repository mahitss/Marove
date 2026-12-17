export type SyncEnvResult =
  | {
      ok: true;
      syncUrl: string;
      healthUrl: string;
    }
  | {
      ok: false;
      reason: string;
    };

/**
 * Validates a public sync-server WebSocket URL and derives the HTTP health URL.
 * Only ws:// and wss:// are accepted. Credentials, queries, and fragments are
 * rejected so tokens never end up in URLs or client-side logs.
 */
export function parseSyncEnv(rawValue: string | undefined): SyncEnvResult {
  const value = rawValue?.trim() ?? "";
  if (value === "") {
    return {
      ok: false,
      reason:
        "NEXT_PUBLIC_SYNC_URL is not configured. Set it to the sync server WebSocket URL (for example ws://localhost:8080/ws).",
    };
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return {
      ok: false,
      reason: "NEXT_PUBLIC_SYNC_URL is not a valid URL.",
    };
  }

  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    return {
      ok: false,
      reason: "NEXT_PUBLIC_SYNC_URL must use the ws:// or wss:// scheme.",
    };
  }

  if (url.username !== "" || url.password !== "") {
    return {
      ok: false,
      reason: "NEXT_PUBLIC_SYNC_URL must not contain credentials.",
    };
  }

  if (url.hostname === "") {
    return {
      ok: false,
      reason: "NEXT_PUBLIC_SYNC_URL must include a host.",
    };
  }

  if (url.search !== "" || url.hash !== "") {
    return {
      ok: false,
      reason:
        "NEXT_PUBLIC_SYNC_URL must not contain a query string or fragment.",
    };
  }

  const health = new URL(url.toString());
  health.protocol = url.protocol === "wss:" ? "https:" : "http:";
  health.pathname = "/healthz";
  health.search = "";
  health.hash = "";

  return {
    ok: true,
    syncUrl: url.toString(),
    healthUrl: health.toString(),
  };
}

/**
 * Reads NEXT_PUBLIC_SYNC_URL. The literal property access lets Next.js inline
 * the public value into client bundles. This URL is not a secret.
 */
export function getSyncEnv(): SyncEnvResult {
  return parseSyncEnv(process.env.NEXT_PUBLIC_SYNC_URL);
}
