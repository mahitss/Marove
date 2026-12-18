export interface GoForwardError extends Error {
  status?: number;
}

/**
 * Forwards a server-side request to the Go sync server.
 * The sync URL is derived from NEXT_PUBLIC_SYNC_URL (public, not a secret).
 * Converts ws:// → http: and wss:// → https: so the BFF can call Go's HTTP
 * admin/auth endpoints over the same host and port.
 */
export function forwardToGo(path: string, init: RequestInit): Promise<Response> {
  const syncUrl = process.env.NEXT_PUBLIC_SYNC_URL;
  if (!syncUrl) {
    const error = new Error("sync_service_not_configured") as GoForwardError;
    error.status = 503;
    throw error;
  }

  const queryIndex = path.indexOf("?");
  const pathname = queryIndex === -1 ? path : path.slice(0, queryIndex);
  const search = queryIndex === -1 ? "" : path.slice(queryIndex);

  const base = new URL(syncUrl);
  base.protocol = base.protocol === "wss:" ? "https:" : "http:";
  base.pathname = pathname;
  base.search = search;
  base.hash = "";

  return fetch(base.toString(), { ...init, cache: "no-store" });
}
