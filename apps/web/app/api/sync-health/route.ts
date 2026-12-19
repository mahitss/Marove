import { NextResponse } from "next/server";

import { getSyncEnv } from "@/lib/env";

const UPSTREAM_TIMEOUT_MS = 10_000;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Same-origin health proxy for the Go sync server.
 *
 * Browsers with privacy/ad blockers (e.g. Brave, Comet) may block direct
 * cross-origin fetches to `*.onrender.com/healthz` with ERR_BLOCKED_BY_CLIENT.
 * Fetching server-side keeps the browser check strictly same-origin while
 * still returning honest live status from the sync server.
 */
export async function GET(): Promise<NextResponse> {
  const env = getSyncEnv();
  if (!env.ok) {
    return NextResponse.json(
      { status: "unconfigured", error: env.reason },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const response = await fetch(env.healthUrl, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });

    if (!response.ok) {
      return NextResponse.json(
        { status: "unavailable", upstreamStatus: response.status },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }

    const payload: unknown = await response.json().catch(() => null);
    if (!isRecord(payload) || payload.status !== "ok") {
      return NextResponse.json(
        { status: "unavailable", error: "unexpected_response" },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      { status: "ok" },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    const isAbort =
      error instanceof DOMException && error.name === "AbortError";
    return NextResponse.json(
      {
        status: "unavailable",
        error: isAbort ? "upstream_timeout" : "upstream_unreachable",
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  } finally {
    clearTimeout(timeout);
  }
}
