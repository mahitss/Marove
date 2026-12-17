import assert from "node:assert/strict";
import test from "node:test";

import { extractYouTubeVideoId, isValidYouTubeVideoId } from "./youtube.ts";

test("accepts strict 11-character YouTube video IDs", () => {
  assert.equal(isValidYouTubeVideoId("dQw4w9WgXcQ"), true);
  assert.equal(isValidYouTubeVideoId("M7lc1UVf-VE"), true);
  assert.equal(isValidYouTubeVideoId("abc_DEF-123"), true);
  assert.equal(isValidYouTubeVideoId("short"), false);
  assert.equal(isValidYouTubeVideoId("dQw4w9WgXcQQ"), false);
  assert.equal(isValidYouTubeVideoId("dQw4w9WgX!Q"), false);
  assert.equal(isValidYouTubeVideoId("dQw4w9WgX Q"), false);
  assert.equal(isValidYouTubeVideoId(""), false);
});

test("extracts video IDs from supported YouTube URLs and raw IDs", () => {
  const cases: ReadonlyArray<readonly [string, string | null]> = [
    ["dQw4w9WgXcQ", "dQw4w9WgXcQ"],
    ["  dQw4w9WgXcQ  ", "dQw4w9WgXcQ"],
    [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "dQw4w9WgXcQ",
    ],
    [
      "http://youtube.com/watch?v=M7lc1UVf-VE&t=42s",
      "M7lc1UVf-VE",
    ],
    [
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ&feature=share",
      "dQw4w9WgXcQ",
    ],
    [
      "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
      "dQw4w9WgXcQ",
    ],
    ["https://youtu.be/dQw4w9WgXcQ", "dQw4w9WgXcQ"],
    ["https://www.youtu.be/M7lc1UVf-VE?t=10", "M7lc1UVf-VE"],
    [
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "dQw4w9WgXcQ",
    ],
    [
      "https://www.youtube.com/embed/M7lc1UVf-VE",
      "M7lc1UVf-VE",
    ],
    [
      "https://www.youtube.com/live/dQw4w9WgXcQ",
      "dQw4w9WgXcQ",
    ],
    [
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
      "dQw4w9WgXcQ",
    ],
  ];

  for (const [input, expected] of cases) {
    assert.equal(
      extractYouTubeVideoId(input),
      expected,
      `extractYouTubeVideoId(${JSON.stringify(input)})`,
    );
  }
});

test("rejects malformed, non-YouTube, credential-bearing, and injection-like inputs", () => {
  const invalidInputs = [
    "",
    "   ",
    "short",
    "dQw4w9WgXc",
    "dQw4w9WgXcQQ",
    "dQw4w9WgX!Q",
    "dQw4w9WgXc Q",
    "dQw4w9WgXcQ\n",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "youtube.com/watch?v=dQw4w9WgXcQ",
    "https://evil.example/watch?v=dQw4w9WgXcQ",
    "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
    "https://evil.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtube.com@evil.example/watch?v=dQw4w9WgXcQ",
    "https://user:pass@youtube.com/watch?v=dQw4w9WgXcQ",
    "https://user@youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtube.com:8443/watch?v=dQw4w9WgXcQ",
    "https://youtube.com/watch?v=dQw4w9WgXcQ&v=M7lc1UVf-VE",
    "https://youtube.com/watch?v=dQw4w9WgXcQ%3Cscript%3E",
    "https://youtube.com/watch?x=dQw4w9WgXcQ",
    "https://youtube.com/watch?v=",
    "https://youtube.com/watch?v=short",
    "https://youtube.com/embed/dQw4w9WgXcQ/extra",
    "https://youtube.com/shorts/dQw4w9WgXcQ/",
    "https://youtube.com/channel/dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ/extra",
    "https://youtu.be/",
    "https://youtu.be/short",
    "ftp://youtube.com/watch?v=dQw4w9WgXcQ",
    '"><iframe src="https://evil.example"></iframe>',
  ];

  for (const input of invalidInputs) {
    assert.equal(
      extractYouTubeVideoId(input),
      null,
      `extractYouTubeVideoId(${JSON.stringify(input)}) should be null`,
    );
  }
});
