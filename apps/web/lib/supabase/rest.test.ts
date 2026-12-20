import assert from "node:assert/strict";
import test from "node:test";

import {
  buildGoogleOAuthUrl,
  exchangeOAuthCode,
  getProfile,
  refreshSupabaseSession,
  signInWithPassword,
  signUpWithPassword,
  verifySupabaseUser,
} from "./rest.ts";

test("getProfile maps PostgREST snake_case profile columns to camelCase", async (t) => {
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

  let requestedUrl = "";
  globalThis.fetch = (async (input: string | URL | Request) => {
    requestedUrl = String(input);
    return new Response(
      JSON.stringify([
        {
          platform_role: "platform_admin",
          display_name: "MAROVE Admin",
          status: "active",
        },
      ]),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const profile = await getProfile({
    accessToken: "test-user-access-token",
    userId: "user-123",
  });

  assert.equal(
    requestedUrl,
    "https://project-ref.supabase.co/rest/v1/profiles?select=platform_role,display_name,status&id=eq.user-123",
  );
  assert.deepEqual(profile, {
    platformRole: "platform_admin",
    displayName: "MAROVE Admin",
    status: "active",
  });
});

test("getProfile fails closed to non-admin for missing, unknown, or inactive values", async (t) => {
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

  const cases: Array<{
    name: string;
    row: Record<string, unknown>;
    expectedStatus?: string;
  }> = [
    {
      name: "missing platform_role",
      row: { display_name: "MAROVE Admin", status: "active" },
    },
    {
      name: "null platform_role",
      row: { platform_role: null, display_name: "MAROVE Admin", status: "active" },
    },
    {
      name: "unknown platform_role",
      row: { platform_role: "super_admin", display_name: "MAROVE Admin", status: "active" },
    },
    {
      name: "missing status",
      row: { platform_role: "platform_admin", display_name: "MAROVE Admin" },
    },
    {
      name: "unknown status",
      row: { platform_role: "platform_admin", display_name: "MAROVE Admin", status: "pending" },
    },
    {
      name: "suspended platform admin",
      row: { platform_role: "platform_admin", display_name: "MAROVE Admin", status: "suspended" },
      expectedStatus: "suspended",
    },
    {
      name: "banned platform admin",
      row: { platform_role: "platform_admin", display_name: "MAROVE Admin", status: "banned" },
      expectedStatus: "banned",
    },
    {
      name: "missing display_name",
      row: { platform_role: "platform_admin", status: "active" },
    },
    {
      name: "blank display_name",
      row: { platform_role: "platform_admin", display_name: "   ", status: "active" },
    },
    {
      name: "overlong display_name",
      row: { platform_role: "platform_admin", display_name: "x".repeat(51), status: "active" },
    },
  ];

  for (const testCase of cases) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify([testCase.row]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    const profile = await getProfile({
      accessToken: "test-user-access-token",
      userId: "user-123",
    });

    assert.equal("error" in profile, false, testCase.name);
    if ("error" in profile) {
      continue;
    }
    assert.equal(profile.platformRole, "user", testCase.name);
    if (testCase.expectedStatus) {
      assert.equal(profile.status, testCase.expectedStatus, testCase.name);
    }
  }
});

test("getProfile returns no_row when PostgREST returns an empty array", async (t) => {
  const previousUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const previousKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const originalFetch = globalThis.fetch;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://project-ref.supabase.co";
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

  globalThis.fetch = (async () =>
    new Response("[]", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;

  const profile = await getProfile({
    accessToken: "test-user-access-token",
    userId: "missing-user",
  });

  assert.deepEqual(profile, { error: "supabase_profile_failed:no_row" });
});

function withSupabaseEnv(t: test.TestContext): void {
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
}

test("signUpWithPassword sends display_name and full_name metadata and handles instant session", async (t) => {
  withSupabaseEnv(t);

  let requestedUrl = "";
  let sentBody: Record<string, unknown> = {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requestedUrl = String(input);
    sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        access_token: "test-access-token",
        refresh_token: "test-refresh-token",
        expires_in: 3600,
        user: { id: "user-new-1", email: "alex@example.com" },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const result = await signUpWithPassword({
    email: "alex@example.com",
    password: "strong-password-1",
    displayName: "Alex Rivera",
  });

  assert.equal(requestedUrl, "https://project-ref.supabase.co/auth/v1/signup");
  assert.deepEqual(sentBody, {
    email: "alex@example.com",
    password: "strong-password-1",
    data: {
      display_name: "Alex Rivera",
      full_name: "Alex Rivera",
    },
  });
  assert.deepEqual(result, {
    session: {
      accessToken: "test-access-token",
      refreshToken: "test-refresh-token",
      expiresIn: 3600,
    },
    user: { id: "user-new-1", email: "alex@example.com" },
  });
});

test("signUpWithPassword returns session: null when email confirmation is required", async (t) => {
  withSupabaseEnv(t);

  // Top-level GoTrue user response (no session tokens).
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        id: "user-pending-1",
        email: "pending@example.com",
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;

  const topLevel = await signUpWithPassword({
    email: "pending@example.com",
    password: "strong-password-1",
    displayName: "Pending User",
  });
  assert.deepEqual(topLevel, {
    session: null,
    user: { id: "user-pending-1", email: "pending@example.com" },
  });

  // Nested { user, session: null } response shape.
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        user: { id: "user-pending-2", email: "pending2@example.com" },
        session: null,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;

  const nested = await signUpWithPassword({
    email: "pending2@example.com",
    password: "strong-password-1",
    displayName: "Pending Two",
  });
  assert.deepEqual(nested, {
    session: null,
    user: { id: "user-pending-2", email: "pending2@example.com" },
  });
});

test("signUpWithPassword surfaces error codes cleanly on non-OK responses", async (t) => {
  withSupabaseEnv(t);

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        error_code: "user_already_exists",
        msg: "User already registered",
      }),
      { status: 422, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;

  const result = await signUpWithPassword({
    email: "taken@example.com",
    password: "strong-password-1",
    displayName: "Taken",
  });
  assert.deepEqual(result, { error: "user_already_exists" });
});

test("signInWithPassword returns user summary alongside session tokens", async (t) => {
  withSupabaseEnv(t);

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        access_token: "test-access-token",
        refresh_token: "test-refresh-token",
        expires_in: 1800,
        user: { id: "user-42", email: "listener@example.com" },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;

  const result = await signInWithPassword("listener@example.com", "secret-pw");
  assert.deepEqual(result, {
    session: {
      accessToken: "test-access-token",
      refreshToken: "test-refresh-token",
      expiresIn: 1800,
    },
    user: { id: "user-42", email: "listener@example.com" },
  });
});

test("buildGoogleOAuthUrl constructs Supabase PKCE authorize URL", (t) => {
  withSupabaseEnv(t);

  const urlStr = buildGoogleOAuthUrl({
    redirectTo: "https://marove.vercel.app/auth/callback",
    codeChallenge: "challenge-abc",
  });
  assert.ok(urlStr);
  const url = new URL(urlStr);
  assert.equal(url.origin, "https://project-ref.supabase.co");
  assert.equal(url.pathname, "/auth/v1/authorize");
  assert.equal(url.searchParams.get("provider"), "google");
  assert.equal(
    url.searchParams.get("redirect_to"),
    "https://marove.vercel.app/auth/callback",
  );
  assert.equal(url.searchParams.get("code_challenge"), "challenge-abc");
  assert.equal(url.searchParams.get("code_challenge_method"), "s256");
});

test("exchangeOAuthCode exchanges PKCE code and handles error responses", async (t) => {
  withSupabaseEnv(t);

  let requestedUrl = "";
  let sentBody: Record<string, unknown> = {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requestedUrl = String(input);
    sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        access_token: "oauth-access-token",
        refresh_token: "oauth-refresh-token",
        expires_in: 3600,
        user: { id: "google-user-1", email: "google@example.com" },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const ok = await exchangeOAuthCode({
    authCode: "code-123",
    codeVerifier: "verifier-456",
  });
  assert.equal(
    requestedUrl,
    "https://project-ref.supabase.co/auth/v1/token?grant_type=pkce",
  );
  assert.deepEqual(sentBody, {
    auth_code: "code-123",
    code_verifier: "verifier-456",
  });
  assert.deepEqual(ok, {
    session: {
      accessToken: "oauth-access-token",
      refreshToken: "oauth-refresh-token",
      expiresIn: 3600,
    },
    user: { id: "google-user-1", email: "google@example.com" },
  });

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ error_code: "bad_oauth_callback", msg: "Invalid code" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;

  const err = await exchangeOAuthCode({
    authCode: "bad-code",
    codeVerifier: "verifier-456",
  });
  assert.deepEqual(err, { error: "bad_oauth_callback" });
});

test("verifySupabaseUser marks 5xx and network errors transient and 401 non-transient", async (t) => {
  withSupabaseEnv(t);

  globalThis.fetch = (async () =>
    new Response("unavailable", { status: 503 })) as typeof fetch;
  const outage = await verifySupabaseUser("at");
  assert.equal("error" in outage && outage.transient, true);
  assert.equal("error" in outage && outage.status, 503);

  globalThis.fetch = (async () =>
    new Response("unauthorized", { status: 401 })) as typeof fetch;
  const unauth = await verifySupabaseUser("at");
  assert.equal("error" in unauth && unauth.transient, false);
  assert.equal("error" in unauth && unauth.status, 401);

  globalThis.fetch = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  const netErr = await verifySupabaseUser("at");
  assert.equal("error" in netErr && netErr.transient, true);
});

test("refreshSupabaseSession rotates tokens and preserves refreshToken fallback", async (t) => {
  withSupabaseEnv(t);

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(
      String(input),
      "https://project-ref.supabase.co/auth/v1/token?grant_type=refresh_token",
    );
    assert.deepEqual(JSON.parse(String(init?.body ?? "{}")), {
      refresh_token: "old-rt",
    });
    return new Response(
      JSON.stringify({
        access_token: "new-at",
        refresh_token: "new-rt",
        expires_in: 3600,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const ok = await refreshSupabaseSession("old-rt");
  assert.deepEqual(ok, {
    session: {
      accessToken: "new-at",
      refreshToken: "new-rt",
      expiresIn: 3600,
    },
  });

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error_code: "invalid_grant" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
  const rejected = await refreshSupabaseSession("old-rt");
  assert.equal("error" in rejected && rejected.transient, false);

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error_code: "refresh_token_already_used" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
  const conflict = await refreshSupabaseSession("old-rt");
  assert.equal("error" in conflict && conflict.transient, true);
});
