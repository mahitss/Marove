import { NextResponse } from "next/server";

import {
  DEFAULT_MEDIA_BUCKET,
  sanitizeUploadFilename,
  validateMediaUploadFile,
} from "@/lib/media";
import {
  NO_STORE_HEADERS,
  attachRotatedSession,
  requirePlaylistSession,
} from "@/lib/playlists-auth";
import { supabaseAnonKey, supabaseBaseUrl } from "@/lib/supabase/rest";

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await requirePlaylistSession();
  if (!auth.ok) {
    return auth.response;
  }

  const baseUrl = supabaseBaseUrl();
  const anonKey = supabaseAnonKey();
  if (!baseUrl || !anonKey) {
    return attachRotatedSession(
      NextResponse.json(
        { error: "storage_not_configured" },
        { status: 503, headers: NO_STORE_HEADERS },
      ),
      auth.rotatedSession,
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return attachRotatedSession(
      NextResponse.json(
        { error: "Expected multipart/form-data upload." },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
      auth.rotatedSession,
    );
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return attachRotatedSession(
      NextResponse.json(
        { error: "Missing 'file' field." },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
      auth.rotatedSession,
    );
  }

  const validation = validateMediaUploadFile({
    name: file.name,
    size: file.size,
    type: file.type,
  });
  if (!validation.ok) {
    return attachRotatedSession(
      NextResponse.json(
        { error: validation.error },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
      auth.rotatedSession,
    );
  }

  const bucket = process.env.SUPABASE_STORAGE_BUCKET || DEFAULT_MEDIA_BUCKET;
  const safeName = sanitizeUploadFilename(file.name);
  const objectPath = `${auth.userId}/${Date.now()}-${safeName}`;
  const encodedPath = objectPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");

  let uploadRes: Response;
  try {
    uploadRes = await fetch(
      `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`,
      {
        method: "POST",
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${auth.accessToken}`,
          "Content-Type": validation.contentType,
          "x-upsert": "false",
        },
        body: await file.arrayBuffer(),
        cache: "no-store",
      },
    );
  } catch {
    return attachRotatedSession(
      NextResponse.json(
        { error: "Failed to upload media file to storage." },
        { status: 502, headers: NO_STORE_HEADERS },
      ),
      auth.rotatedSession,
    );
  }

  if (!uploadRes.ok) {
    let message = "Storage upload rejected.";
    try {
      const errBody = (await uploadRes.json()) as Record<string, unknown>;
      if (typeof errBody.message === "string" && errBody.message.trim()) {
        message = errBody.message.trim();
      } else if (typeof errBody.error === "string" && errBody.error.trim()) {
        message = errBody.error.trim();
      }
    } catch {
      // Keep default message.
    }
    return attachRotatedSession(
      NextResponse.json(
        { error: message },
        { status: uploadRes.status >= 500 ? 502 : uploadRes.status, headers: NO_STORE_HEADERS },
      ),
      auth.rotatedSession,
    );
  }

  const publicUrl = `${baseUrl}/storage/v1/object/public/${encodeURIComponent(bucket)}/${encodedPath}`;
  return attachRotatedSession(
    NextResponse.json(
      {
        sourceType: "direct",
        url: publicUrl,
        filename: safeName,
        contentType: validation.contentType,
        size: file.size,
        mediaKind: validation.mediaKind,
      },
      { status: 201, headers: NO_STORE_HEADERS },
    ),
    auth.rotatedSession,
  );
}
