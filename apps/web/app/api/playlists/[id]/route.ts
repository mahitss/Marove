import { NextResponse } from "next/server";

import {
  NO_STORE_HEADERS,
  attachRotatedSession,
  requirePlaylistSession,
} from "@/lib/playlists-auth";
import { deleteUserPlaylist, getUserPlaylistById } from "@/lib/playlists";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await requirePlaylistSession();
  if (!auth.ok) {
    return auth.response;
  }
  const { id } = await context.params;
  const result = await getUserPlaylistById(id, {
    accessToken: auth.accessToken,
  });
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

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await requirePlaylistSession();
  if (!auth.ok) {
    return auth.response;
  }
  const { id } = await context.params;
  const result = await deleteUserPlaylist(id, {
    accessToken: auth.accessToken,
  });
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
