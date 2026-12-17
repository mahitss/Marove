import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { readSessionCookie } from "@/lib/cookies";
import { forwardToGo } from "@/lib/go-client";

/**
 * Proxies GET /v1/admin/audit-logs to the Go sync server.
 * Read-only admin audit view; Go enforces Platform Admin authorization.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const token = await bearerToken();
  if (!token) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const url = new URL(request.url);
  const limit = url.searchParams.get("limit");
  const query = limit ? `?limit=${encodeURIComponent(limit)}` : "";

  try {
    const response = await forwardToGo(`/v1/admin/audit-logs${query}`, {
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
