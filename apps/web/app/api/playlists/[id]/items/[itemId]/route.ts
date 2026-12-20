import { NextResponse } from "next/server";

import {
  NO_STORE_HEADERS,
  attachRotatedSession,
  requirePlaylistSession,
} from "@/lib/playlists-auth";
import { removePlaylistItem } from "@/lib/playlists";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string; itemId: string }> },
): Promise<NextResponse> {
  const auth = await requirePlaylistSession();
  if (!auth.ok) {
    return auth.response;
  }
  const { id, itemId } = await context.params;
  const result = await removePlaylistItem(id, itemId, {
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
