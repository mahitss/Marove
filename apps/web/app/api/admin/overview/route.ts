import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { readSessionCookie } from "@/lib/cookies";
import { forwardToGo } from "@/lib/go-client";

/**
 * Proxies GET /v1/admin/overview to the Go sync server.
 * The caller's Supabase access token is forwarded as a Bearer header
 * server-side; Go performs the Platform Admin authorization check.
 */
export async function GET(): Promise<NextResponse> {
  const token = await bearerToken();
  if (!token) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  try {
    const response = await forwardToGo("/v1/admin/overview", {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = await response.json();
    return NextResponse.json(body, { status: response.status });
  } catch (error) {
    return goErrorResponse(error);
  }
}

async function bearerToken(): Promise<string | null> {
  const cookieStore = await cookies();
  const session = readSessionCookie((name) =>
    cookieStore.get(name)?.value,
  );
  return session?.accessToken ?? null;
}

function goErrorResponse(error: unknown): NextResponse {
  const goError = error as { status?: number; message?: string };
  return NextResponse.json(
    { error: goError.message ?? "sync_service_unreachable" },
    { status: goError.status ?? 502 },
  );
}
