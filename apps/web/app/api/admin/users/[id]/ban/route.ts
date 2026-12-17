import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { readSessionCookie } from "@/lib/cookies";
import { forwardToGo } from "@/lib/go-client";
import { validateModerationReason, validateUserId } from "@/lib/admin-validation";

/**
 * Proxies POST /v1/admin/users/{id}/ban to the Go sync server.
 * Requires a mandatory moderation reason (UX validation; Go validates too).
 * Go enforces Platform Admin authorization.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const token = await bearerToken();
  if (!token) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const { id } = await params;

  let body: { reason?: unknown; expiresAt?: unknown };
  try {
    body = (await request.json()) as { reason?: unknown; expiresAt?: unknown };
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const reason = validateModerationReason(body.reason);
  if ("error" in reason) {
    return NextResponse.json({ error: reason.error }, { status: 400 });
  }

  const user = validateUserId(id);
  if ("error" in user) {
    return NextResponse.json({ error: user.error }, { status: 400 });
  }

  const expiresAt =
    typeof body.expiresAt === "string" && body.expiresAt.length > 0
      ? body.expiresAt
      : null;

  try {
    const response = await forwardToGo(
      `/v1/admin/users/${encodeURIComponent(user.id)}/ban`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reason: reason.reason, expiresAt }),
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
