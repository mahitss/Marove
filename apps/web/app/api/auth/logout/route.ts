import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { clearSessionCookie, readSessionCookie } from "@/lib/cookies";
import { signOutSupabase } from "@/lib/supabase/rest";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

/**
 * Signs out the Supabase session (best effort) and clears the HttpOnly
 * session cookie directly on the returned response. Always clears the local
 * cookie even if Supabase is unreachable.
 */
export async function POST(): Promise<NextResponse> {
  const cookieStore = await cookies();
  const session = readSessionCookie((name) =>
    cookieStore.get(name)?.value,
  );

  if (session) {
    try {
      await signOutSupabase(session.accessToken);
    } catch {
      // Best effort; the local cookie is cleared regardless.
    }
  }

  const response = NextResponse.json(
    { ok: true },
    { headers: NO_STORE_HEADERS },
  );
  clearSessionCookie((name, value, options) =>
    response.cookies.set(name, value, options),
  );

  return response;
}
