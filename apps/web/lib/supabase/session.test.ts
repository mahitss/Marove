import assert from "node:assert/strict";
import test from "node:test";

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
