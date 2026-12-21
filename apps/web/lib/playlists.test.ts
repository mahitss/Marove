import assert from "node:assert/strict";
import test from "node:test";

import {
  addPlaylistItem,
  createUserPlaylist,
  isValidUuid,
  listUserPlaylists,
  sanitizePlaylistTitle,
  validatePlaylistItemInput,
  validatePlaylistName,
} from "./playlists.ts";

const SAMPLE_UUID = "11111111-2222-3333-4444-555555555555";
const ITEM_UUID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

test("isValidUuid validates UUID strings strictly", () => {
  assert.equal(isValidUuid(SAMPLE_UUID), true);
  assert.equal(isValidUuid("not-a-uuid"), false);
  assert.equal(isValidUuid(""), false);
});

test("validatePlaylistName trims valid names and rejects blank/oversized names", () => {
  assert.deepEqual(validatePlaylistName("  Road Trip  "), {
    ok: true,
    name: "Road Trip",
  });
  assert.equal(validatePlaylistName("   ").ok, false);
  assert.equal(validatePlaylistName("a".repeat(121)).ok, false);
  assert.equal(validatePlaylistName(null).ok, false);
});

test("validatePlaylistItemInput strictly sanitizes YouTube URLs and rejects invalid inputs", () => {
  assert.deepEqual(
    validatePlaylistItemInput({
      urlOrId: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s",
      title: "  My Track  ",
    }),
    {
      ok: true,
      sourceType: "youtube",
      videoId: "dQw4w9WgXcQ",
      mediaUrl: null,
      title: "My Track",
    },
  );
  assert.deepEqual(
    validatePlaylistItemInput({ urlOrId: "https://youtu.be/M7lc1UVf-VE" }),
    {
      ok: true,
      sourceType: "youtube",
      videoId: "M7lc1UVf-VE",
      mediaUrl: null,
      title: "YouTube · M7lc1UVf-VE",
    },
  );
  assert.equal(
    validatePlaylistItemInput({ urlOrId: "https://evil.example/watch?v=dQw4w9WgXcQ" })
      .ok,
    false,
  );
  assert.equal(validatePlaylistItemInput({ urlOrId: "bad-id" }).ok, false);
  assert.deepEqual(
    validatePlaylistItemInput({
      urlOrId: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=abc&t=12s&list=PL123",
    }),
    {
      ok: true,
      sourceType: "youtube",
      videoId: "dQw4w9WgXcQ",
      mediaUrl: null,
      title: "YouTube · dQw4w9WgXcQ",
    },
  );
  assert.deepEqual(
    validatePlaylistItemInput({
      urlOrId: "https://music.youtube.com/watch?v=M7lc1UVf-VE&si=xyz",
    }),
    {
      ok: true,
      sourceType: "youtube",
      videoId: "M7lc1UVf-VE",
      mediaUrl: null,
      title: "YouTube · M7lc1UVf-VE",
    },
  );
  assert.deepEqual(
    validatePlaylistItemInput({
      urlOrId: "https://www.youtube.com/shorts/abc_DEF-123?feature=share",
    }),
    {
      ok: true,
      sourceType: "youtube",
      videoId: "abc_DEF-123",
      mediaUrl: null,
      title: "YouTube · abc_DEF-123",
    },
  );
  assert.deepEqual(
    validatePlaylistItemInput({
      urlOrId: "https://youtu.be/M7lc1UVf-VE?si=sharetoken123",
    }),
    {
      ok: true,
      sourceType: "youtube",
      videoId: "M7lc1UVf-VE",
      mediaUrl: null,
      title: "YouTube · M7lc1UVf-VE",
    },
  );
  assert.equal(sanitizePlaylistTitle("  ", "dQw4w9WgXcQ"), "YouTube · dQw4w9WgXcQ");
});

test("listUserPlaylists sorts nested items by position and passes Bearer token", async () => {
  let seenAuth = "";
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    seenAuth = (init?.headers as Record<string, string>)?.Authorization ?? "";
    return new Response(
      JSON.stringify([
        {
          id: SAMPLE_UUID,
          name: "Mix",
          created_at: "2026-12-21T00:00:00Z",
          updated_at: "2026-12-21T00:00:00Z",
          playlist_items: [
            {
              id: ITEM_UUID,
              playlist_id: SAMPLE_UUID,
              video_id: "M7lc1UVf-VE",
              title: "Second",
              position: 1,
              created_at: "2026-12-21T00:01:00Z",
            },
            {
              id: "bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee",
              playlist_id: SAMPLE_UUID,
              video_id: "dQw4w9WgXcQ",
              title: "First",
              position: 0,
              created_at: "2026-12-21T00:00:00Z",
            },
          ],
        },
      ]),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const result = await listUserPlaylists({
    accessToken: "tok_123",
    baseUrl: "https://example.supabase.co",
    anonKey: "anon_123",
    fetchImpl,
  });

  assert.equal(seenAuth, "Bearer tok_123");
  assert.equal("playlists" in result, true);
  if ("playlists" in result) {
    assert.equal(result.playlists.length, 1);
    assert.deepEqual(
      result.playlists[0].items.map((item) => item.title),
      ["First", "Second"],
    );
  }
});

test("createUserPlaylist sends user_id and trimmed name", async () => {
  let sentBody = "";
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    sentBody = String(init?.body ?? "");
    return new Response(
      JSON.stringify([
        {
          id: SAMPLE_UUID,
          name: "Chill",
          created_at: "2026-12-21T00:00:00Z",
          updated_at: "2026-12-21T00:00:00Z",
          playlist_items: [],
        },
      ]),
      { status: 201, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const result = await createUserPlaylist("user-1", "  Chill  ", {
    accessToken: "tok_123",
    baseUrl: "https://example.supabase.co",
    anonKey: "anon_123",
    fetchImpl,
  });

  assert.deepEqual(JSON.parse(sentBody), { user_id: "user-1", name: "Chill" });
  assert.equal("playlist" in result, true);
});

test("addPlaylistItem sanitizes URL and assigns next position", async () => {
  const bodies: string[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method === "GET") {
      assert.match(String(url), /order=position\.desc/);
      return new Response(JSON.stringify([{ position: 2 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    bodies.push(String(init?.body ?? ""));
    return new Response(
      JSON.stringify([
        {
          id: ITEM_UUID,
          playlist_id: SAMPLE_UUID,
          video_id: "dQw4w9WgXcQ",
          title: "Rick",
          position: 3,
          created_at: "2026-12-21T00:02:00Z",
        },
      ]),
      { status: 201, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const result = await addPlaylistItem(
    "user-1",
    SAMPLE_UUID,
    { urlOrId: "https://youtu.be/dQw4w9WgXcQ", title: "Rick" },
    {
      accessToken: "tok_123",
      baseUrl: "https://example.supabase.co",
      anonKey: "anon_123",
      fetchImpl,
    },
  );

  assert.equal("item" in result, true);
  assert.deepEqual(JSON.parse(bodies[0]), {
    playlist_id: SAMPLE_UUID,
    user_id: "user-1",
    source_type: "youtube",
    video_id: "dQw4w9WgXcQ",
    title: "Rick",
    position: 3,
  });
});

test("addPlaylistItem retries without source_type if DB lacks direct-media columns", async () => {
  const bodies: string[] = [];
  let postCount = 0;
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    postCount += 1;
    bodies.push(String(init?.body ?? ""));
    if (postCount === 1) {
      return new Response(
        JSON.stringify({
          code: "PGRST204",
          message: "Could not find the 'source_type' column of 'playlist_items' in the schema cache",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify([
        {
          id: ITEM_UUID,
          playlist_id: SAMPLE_UUID,
          video_id: "dQw4w9WgXcQ",
          title: "Rick",
          position: 0,
          created_at: "2026-12-21T00:02:00Z",
        },
      ]),
      { status: 201, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const result = await addPlaylistItem(
    "user-1",
    SAMPLE_UUID,
    { urlOrId: "https://youtu.be/dQw4w9WgXcQ?si=abc", title: "Rick" },
    {
      accessToken: "tok_123",
      baseUrl: "https://example.supabase.co",
      anonKey: "anon_123",
      fetchImpl,
    },
  );

  assert.equal("item" in result, true);
  assert.equal(postCount, 2);
  assert.deepEqual(JSON.parse(bodies[1]), {
    playlist_id: SAMPLE_UUID,
    user_id: "user-1",
    video_id: "dQw4w9WgXcQ",
    title: "Rick",
    position: 0,
  });
});

test("addPlaylistItem surfaces detailed Supabase 400 error message", async () => {
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({
        code: "PGRST204",
        message: "Could not find the 'user_id' column of 'playlist_items' in the schema cache",
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const result = await addPlaylistItem(
    "user-1",
    SAMPLE_UUID,
    { urlOrId: "dQw4w9WgXcQ" },
    {
      accessToken: "tok_123",
      baseUrl: "https://example.supabase.co",
      anonKey: "anon_123",
      fetchImpl,
    },
  );

  assert.equal("error" in result, true);
  if ("error" in result) {
    assert.equal(result.status, 400);
    assert.match(result.error, /user_id/);
    assert.match(result.error, /PGRST204/);
  }
});
