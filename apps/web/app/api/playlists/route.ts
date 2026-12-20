import { NextResponse } from "next/server";

import {
  NO_STORE_HEADERS,
  attachRotatedSession,
  requirePlaylistSession,
} from "@/lib/playlists-auth";
import { createUserPlaylist, listUserPlaylists } from "@/lib/playlists";

export async function GET(): Promise<NextResponse> {
  const auth = await requirePlaylistSession();
  if (!auth.ok) {
    return auth.response;
  }
  const result = await listUserPlaylists({ accessToken: auth.accessToken });
  if ("error" in result) {
    return attachRotatedSession(
      NextResponse.json(
        { error: result.error },
        { status: result.status, headers: NO_STORE_HEADERS },
      ),
      auth.rotatedSession,
    );
  }
  return attachRotatedSession(
    NextResponse.json(result, { headers: NO_STORE_HEADERS }),
    auth.rotatedSession,
  );
}

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await requirePlaylistSession();
  if (!auth.ok) {
    return auth.response;
  }
  let body: { name?: unknown } = {};
  try {
    body = (await request.json()) as { name?: unknown };
  } catch {
    return attachRotatedSession(
      NextResponse.json(
        { error: "invalid_json" },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
      auth.rotatedSession,
    );
  }
  const result = await createUserPlaylist(
    auth.userId,
    typeof body.name === "string" ? body.name : "",
    { accessToken: auth.accessToken },
  );
  if ("error" in result) {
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
