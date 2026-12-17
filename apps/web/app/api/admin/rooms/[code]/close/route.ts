import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { readSessionCookie } from "@/lib/cookies";
import { forwardToGo } from "@/lib/go-client";
import { validateModerationReason, validateRoomCode } from "@/lib/admin-validation";

/**
 * Proxies POST /v1/admin/rooms/{code}/close to the Go sync server.
 * Requires a mandatory moderation reason (UX validation; Go validates too).
 * Go enforces Platform Admin authorization.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<NextResponse> {
  const token = await bearerToken();
  if (!token) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const { code } = await params;

  let body: { reason?: unknown };
  try {
    body = (await request.json()) as { reason?: unknown };
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const reason = validateModerationReason(body.reason);
  if ("error" in reason) {
    return NextResponse.json({ error: reason.error }, { status: 400 });
  }

  const room = validateRoomCode(code);
  if ("error" in room) {
    return NextResponse.json({ error: room.error }, { status: 400 });
  }

  try {
    const response = await forwardToGo(
      `/v1/admin/rooms/${encodeURIComponent(room.code)}/close`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reason: reason.reason }),
      },
    );
    const result = await response.json();
    return NextResponse.json(result, { status: response.status });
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
