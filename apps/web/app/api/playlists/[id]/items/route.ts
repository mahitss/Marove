import { NextResponse } from "next/server";

import {
  NO_STORE_HEADERS,
  attachRotatedSession,
  requirePlaylistSession,
} from "@/lib/playlists-auth";
import { addPlaylistItem } from "@/lib/playlists";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await requirePlaylistSession();
  if (!auth.ok) {
    return auth.response;
  }
  const { id } = await context.params;
  let body: { urlOrId?: unknown; videoId?: unknown; title?: unknown } = {};
  try {
    body = (await request.json()) as {
      urlOrId?: unknown;
      videoId?: unknown;
      title?: unknown;
    };
  } catch {
    return attachRotatedSession(
      NextResponse.json(
        { error: "invalid_json" },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
      auth.rotatedSession,
    );
  }
  const result = await addPlaylistItem(auth.userId, id, body, {
    accessToken: auth.accessToken,
  });
  if ("error" in result) {
    console.warn("[api/playlists/items] POST failed", {
      playlistId: id,
      status: result.status,
      error: result.error,
    });
    return attachRotatedSession(
      NextResponse.json(
        { error: result.error },
        { status: result.status, headers: NO_STORE_HEADERS },
      ),
      auth.rotatedSession,
    );
  }
  return attachRotatedSession(
    NextResponse.json(result, { status: 201, headers: NO_STORE_HEADERS }),
    auth.rotatedSession,
  );
}
