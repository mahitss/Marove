import assert from "node:assert/strict";
import test from "node:test";

import { getProfile } from "./rest.ts";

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
