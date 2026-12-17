import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { clearSessionCookie, readSessionCookie } from "@/lib/cookies";
import { signOutSupabase } from "@/lib/supabase/rest";

/**
 * Signs out the Supabase session (best effort) and clears the HttpOnly
 * session cookie. Always clears the local cookie even if Supabase is
 * unreachable.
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

  clearSessionCookie((name, value, options) =>
    cookieStore.set(name, value, options),
  );

  return NextResponse.json({ ok: true });
}
