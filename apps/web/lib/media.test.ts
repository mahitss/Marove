import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_MEDIA_UPLOAD_BYTES,
  inferDirectMediaKind,
  isValidDirectMediaUrl,
  sanitizeUploadFilename,
  validateMediaUploadFile,
} from "./media.ts";

test("validateMediaUploadFile accepts mp3, m4a, and mp4 within 50MB", () => {
  assert.deepEqual(
    validateMediaUploadFile({ name: "song.mp3", size: 1024, type: "audio/mpeg" }),
    { ok: true, contentType: "audio/mpeg", mediaKind: "audio", ext: ".mp3" },
  );
  assert.deepEqual(
    validateMediaUploadFile({ name: "track.m4a", size: 2048, type: "audio/mp4" }),
    { ok: true, contentType: "audio/mp4", mediaKind: "audio", ext: ".m4a" },
  );
  assert.deepEqual(
    validateMediaUploadFile({ name: "clip.mp4", size: 4096, type: "video/mp4" }),
    { ok: true, contentType: "video/mp4", mediaKind: "video", ext: ".mp4" },
  );
});

test("validateMediaUploadFile rejects unsupported extensions, empty files, and oversized files", () => {
  assert.equal(
    validateMediaUploadFile({ name: "doc.pdf", size: 100, type: "application/pdf" }).ok,
    false,
  );
  assert.equal(
    validateMediaUploadFile({ name: "empty.mp3", size: 0, type: "audio/mpeg" }).ok,
    false,
  );
  assert.equal(
    validateMediaUploadFile({
      name: "huge.mp4",
      size: MAX_MEDIA_UPLOAD_BYTES + 1,
      type: "video/mp4",
    }).ok,
    false,
  );
});

test("isValidDirectMediaUrl and inferDirectMediaKind validate safe HTTP(S) URLs", () => {
  assert.equal(
    isValidDirectMediaUrl("https://proj.supabase.co/storage/v1/object/public/marove-media/u/a.mp3"),
    true,
  );
  assert.equal(isValidDirectMediaUrl("javascript:alert(1)"), false);
  assert.equal(isValidDirectMediaUrl("https://user:pass@example.com/a.mp3"), false);
  assert.equal(inferDirectMediaKind("https://example.com/clip.mp4"), "video");
  assert.equal(inferDirectMediaKind("https://example.com/song.mp3"), "audio");
  assert.equal(sanitizeUploadFilename("My Song (1).MP3"), "My-Song-1.mp3");
});
