/**
 * Content Security Policy builder for the MAROVE web app (R-013).
 *
 * Kept pure and dependency-free so it can be unit-tested under `node --test`.
 * `next.config.ts` calls it at build time with `NEXT_PUBLIC_SYNC_URL` and the
 * current mode.
 *
 * Documented relaxations:
 * - `script-src 'unsafe-inline'`: Next.js App Router inlines hydration/RSC
 *   bootstrap scripts; removing it requires nonce plumbing that is not yet in
 *   scope. `'unsafe-eval'` is added ONLY for local development (`next dev`).
 * - `style-src 'unsafe-inline'`: Next.js and Tailwind inject inline styles.
 * - YouTube origins are limited to the official IFrame Player API hosts
 *   (`www.youtube.com`, `www.youtube-nocookie.com`, `s.ytimg.com`, plus
 *   `i.ytimg.com` thumbnails).
 */

export const YOUTUBE_SCRIPT_ORIGINS = [
  "https://www.youtube.com",
  "https://s.ytimg.com",
] as const;

export const YOUTUBE_FRAME_ORIGINS = [
  "https://www.youtube.com",
  "https://www.youtube-nocookie.com",
] as const;

export const YOUTUBE_IMAGE_ORIGINS = [
  "https://i.ytimg.com",
  "https://www.youtube.com",
  "https://www.youtube-nocookie.com",
  "https://s.ytimg.com",
] as const;

export type CspOptions = {
  /** Public sync-server WebSocket URL (NEXT_PUBLIC_SYNC_URL). */
  syncUrl?: string | undefined;
  /** Local development mode (enables HMR/eval relaxations). */
  isDev?: boolean;
};

/**
 * Derives exact connect-src origins from the configured sync URL:
 * the ws(s) origin for the WebSocket hub plus the matching http(s) origin for
 * `GET /healthz` reachability checks from the browser. Rejects credentials,
 * non-ws schemes, and malformed URLs (returns an empty list).
 */
export function deriveSyncConnectSources(
  syncUrl: string | undefined,
): string[] {
  const value = syncUrl?.trim() ?? "";
  if (value === "") {
    return [];
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return [];
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    return [];
  }
  if (url.username !== "" || url.password !== "" || url.hostname === "") {
    return [];
  }
  const sources = new Set<string>();
  sources.add(url.origin);
  const httpUrl = new URL(url.origin);
  httpUrl.protocol = url.protocol === "wss:" ? "https:" : "http:";
  sources.add(httpUrl.origin);
  return [...sources];
}

export function buildContentSecurityPolicy(options: CspOptions = {}): string {
  const isDev = options.isDev === true;
  const connectSources = [
    "'self'",
    ...deriveSyncConnectSources(options.syncUrl),
  ];
  if (isDev) {
    // Next.js dev server HMR socket may bind to an arbitrary local port.
    connectSources.push("ws:", "wss:");
  }

  const scriptSources = [
    "'self'",
    "'unsafe-inline'",
    ...YOUTUBE_SCRIPT_ORIGINS,
  ];
  if (isDev) {
    scriptSources.push("'unsafe-eval'");
  }

  const directives: Array<[string, readonly string[]]> = [
    ["default-src", ["'self'"]],
    ["base-uri", ["'self'"]],
    ["object-src", ["'none'"]],
    ["frame-ancestors", ["'none'"]],
    ["form-action", ["'self'"]],
    ["script-src", scriptSources],
    ["style-src", ["'self'", "'unsafe-inline'"]],
    ["img-src", ["'self'", "data:", ...YOUTUBE_IMAGE_ORIGINS]],
    ["media-src", ["'self'", "https:", "blob:"]],
    ["font-src", ["'self'", "data:"]],
    ["frame-src", [...YOUTUBE_FRAME_ORIGINS]],
    ["connect-src", connectSources],
    ["manifest-src", ["'self'"]],
  ];

  return directives.map(([name, values]) => `${name} ${values.join(" ")}`).join("; ");
}
