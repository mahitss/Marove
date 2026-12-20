import assert from "node:assert/strict";
import test from "node:test";

import {
  SESSION_COOKIE_MAX_AGE_SECONDS,
  readSessionCookie,
  writeSessionCookie,
} from "../cookies.ts";
import { resolveSupabaseSession } from "./session.ts";

test("resolveSupabaseSession refreshes proactively when access token is expiring", async () => {
  const nowMs = 1_700_000_000_000;
  let refreshCalled = 0;
  let verifyTokenSeen = "";

  const result = await resolveSupabaseSession(
    {
      accessToken: "old-at",
      refreshToken: "old-rt",
      expiresAt: nowMs + 30_000,
    },
    {
      nowMs,
      refreshSession: async (rt) => {
        refreshCalled += 1;
        assert.equal(rt, "old-rt");
        return {
          session: {
            accessToken: "new-at",
            refreshToken: "new-rt",
            expiresIn: 3600,
          },
        };
      },
      verifyUser: async (at) => {
        verifyTokenSeen = at;
        return { user: { id: "user-1", email: "u@example.com" } };
      },
    },
  );

  assert.equal(refreshCalled, 1);
  assert.equal(verifyTokenSeen, "new-at");
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.rotated, true);
    assert.equal(result.session.accessToken, "new-at");
    assert.equal(result.session.refreshToken, "new-rt");
    assert.equal(result.session.expiresAt, nowMs + 3_600_000);
  }
});

test("resolveSupabaseSession refreshes after non-transient 401 from verifyUser", async () => {
  const nowMs = 1_700_000_000_000;
  let verifyCalls = 0;

  const result = await resolveSupabaseSession(
    {
      accessToken: "expired-at",
      refreshToken: "valid-rt",
      expiresAt: nowMs + 600_000,
    },
    {
      nowMs,
      verifyUser: async (at) => {
        verifyCalls += 1;
        if (verifyCalls === 1) {
          assert.equal(at, "expired-at");
          return {
            error: "supabase_user_verification_failed:401",
            status: 401,
            transient: false,
          };
        }
        assert.equal(at, "rotated-at");
        return { user: { id: "user-2", email: "u2@example.com" } };
      },
      refreshSession: async () => ({
        session: {
          accessToken: "rotated-at",
          refreshToken: "rotated-rt",
          expiresIn: 3600,
        },
      }),
    },
  );

  assert.equal(verifyCalls, 2);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.rotated, true);
    assert.equal(result.session.accessToken, "rotated-at");
    assert.equal(result.session.refreshToken, "rotated-rt");
  }
});

test("resolveSupabaseSession flags transient 5xx/network errors without forcing sign-out", async () => {
  const nowMs = 1_700_000_000_000;

  const verifyTransient = await resolveSupabaseSession(
    {
      accessToken: "at",
      refreshToken: "rt",
      expiresAt: nowMs + 600_000,
    },
    {
      nowMs,
      verifyUser: async () => ({
        error: "supabase_user_verification_failed:503",
        status: 503,
        transient: true,
      }),
      refreshSession: async () => {
        throw new Error("should not refresh on transient verify outage");
      },
    },
  );
  assert.deepEqual(verifyTransient, {
    ok: false,
    transient: true,
    error: "supabase_user_verification_failed:503",
  });

  const refreshTransient = await resolveSupabaseSession(
    {
      accessToken: "expired-at",
      refreshToken: "rt",
      expiresAt: nowMs - 1000,
    },
    {
      nowMs,
      refreshSession: async () => ({
        error: "supabase_refresh_failed:network",
        transient: true,
      }),
    },
  );
  assert.deepEqual(refreshTransient, {
    ok: false,
    transient: true,
    error: "supabase_refresh_failed:network",
  });
});

test("resolveSupabaseSession returns non-transient failure when refresh token is revoked", async () => {
  const nowMs = 1_700_000_000_000;
  const result = await resolveSupabaseSession(
    {
      accessToken: "expired-at",
      refreshToken: "revoked-rt",
      expiresAt: nowMs - 1000,
    },
    {
      nowMs,
      refreshSession: async () => ({
        error: "invalid_grant",
        status: 400,
        transient: false,
      }),
    },
  );
  assert.deepEqual(result, {
    ok: false,
    transient: false,
    error: "invalid_grant",
  });
});

test("expired access token with valid refresh token keeps user signed in and writes rotated persistent cookie", async () => {
  const nowMs = 1_700_000_000_000;
  const result = await resolveSupabaseSession(
    {
      accessToken: "expired-morning-at",
      refreshToken: "valid-30d-rt",
      expiresAt: nowMs - 8 * 60 * 60 * 1000, // expired 8 hours ago
    },
    {
      nowMs,
      refreshSession: async (rt) => {
        assert.equal(rt, "valid-30d-rt");
        return {
          session: {
            accessToken: "fresh-morning-at",
            refreshToken: "fresh-morning-rt",
            expiresIn: 3600,
          },
        };
      },
      verifyUser: async (at) => {
        assert.equal(at, "fresh-morning-at");
        return {
          user: { id: "user-morning", email: "morning@example.com" },
        };
      },
    },
  );

  assert.equal(result.ok, true);
  if (!result.ok) {
    return;
  }
  assert.equal(result.rotated, true);
  assert.equal(result.user.id, "user-morning");

  const recorded: Array<{ name: string; value: string; options: Record<string, unknown> }> = [];
  writeSessionCookie(
    (name, value, options) => recorded.push({ name, value, options }),
    result.session,
  );
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].name, "marove_session");
  assert.equal(recorded[0].options.httpOnly, true);
  assert.equal(recorded[0].options.sameSite, "lax");
  assert.equal(recorded[0].options.path, "/");
  assert.equal(recorded[0].options.maxAge, SESSION_COOKIE_MAX_AGE_SECONDS);

  const parsed = readSessionCookie((name) =>
    name === "marove_session" ? recorded[0].value : undefined,
  );
  assert.deepEqual(parsed, {
    accessToken: "fresh-morning-at",
    refreshToken: "fresh-morning-rt",
    expiresAt: nowMs + 3_600_000,
  });
});

test("concurrent resolveSupabaseSession calls coalesce into a single refresh", async (t) => {
  const previousUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const previousKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const originalFetch = globalThis.fetch;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://project-ref.supabase.co/";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key-placeholder";

  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previousUrl === undefined) {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    } else {
      process.env.NEXT_PUBLIC_SUPABASE_URL = previousUrl;
    }
    if (previousKey === undefined) {
      delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    } else {
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = previousKey;
    }
  });

  let refreshRequests = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("grant_type=refresh_token")) {
      refreshRequests += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return new Response(
        JSON.stringify({
          access_token: "coalesced-at",
          refresh_token: "coalesced-rt",
          expires_in: 3600,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({ id: "user-coalesced", email: "c@example.com" }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const expired = {
    accessToken: "stale-at",
    refreshToken: "shared-race-rt",
    expiresAt: Date.now() - 60_000,
  };
  const [first, second] = await Promise.all([
    resolveSupabaseSession(expired),
    resolveSupabaseSession(expired),
  ]);

  assert.equal(refreshRequests, 1);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (first.ok && second.ok) {
    assert.equal(first.session.accessToken, "coalesced-at");
    assert.equal(second.session.accessToken, "coalesced-at");
  }
});
