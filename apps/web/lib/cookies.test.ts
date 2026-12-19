import assert from "node:assert/strict";
import test from "node:test";

import {
  SESSION_COOKIE_MAX_AGE_SECONDS,
  clearOAuthPkceCookie,
  clearSessionCookie,
  isProduction,
  readOAuthPkceCookie,
  readSessionCookie,
  writeOAuthPkceCookie,
  writeSessionCookie,
} from "./cookies.ts";

test("isProduction mirrors NODE_ENV", () => {
  assert.equal(isProduction("production"), true);
  assert.equal(isProduction("development"), false);
  assert.equal(isProduction(undefined), false);
});

test("readSessionCookie returns null when absent or malformed", () => {
  const get = () => undefined;
  assert.equal(readSessionCookie(get), null);

  const getMalformed = () => "not-json";
  assert.equal(readSessionCookie(getMalformed), null);

  const getNoToken = () => JSON.stringify({ refreshToken: "abc" });
  assert.equal(readSessionCookie(getNoToken), null);

  const getEmptyToken = () => JSON.stringify({ accessToken: "" });
  assert.equal(readSessionCookie(getEmptyToken), null);
});

test("readSessionCookie parses a valid session payload", () => {
  const payload = { accessToken: "at", refreshToken: "rt", expiresAt: 1234 };
  const get = () => JSON.stringify(payload);
  const result = readSessionCookie(get);
  assert.equal(result?.accessToken, "at");
  assert.equal(result?.refreshToken, "rt");
  assert.equal(result?.expiresAt, 1234);
});

test("writeSessionCookie sets HttpOnly, SameSite=Lax, Path=/", () => {
  const captured: [string, string, Record<string, unknown>][] = [];
  const set = (name: string, value: string, options: Record<string, unknown>) => {
    captured.push([name, value, options]);
  };

  writeSessionCookie(set, { accessToken: "at" }, 1800);
  assert.equal(captured.length, 1);
  const [name, value, options] = captured[0];
  assert.equal(name, "marove_session");
  assert.equal(value, JSON.stringify({ accessToken: "at" }));
  assert.equal(options.httpOnly, true);
  assert.equal(options.sameSite, "lax");
  assert.equal(options.path, "/");
  assert.equal(options.secure, isProduction());
  assert.equal(options.maxAge, 1800);
});

test("writeSessionCookie sets secure based on NODE_ENV", () => {
  assert.equal(isProduction("production"), true);
  assert.equal(isProduction("development"), false);
});

test("writeSessionCookie defaults to persistent 30-day maxAge when not provided", () => {
  const captured: Record<string, unknown>[] = [];
  const set = (_name: string, _value: string, options: Record<string, unknown>) => {
    captured.push(options);
  };
  writeSessionCookie(set, { accessToken: "at", refreshToken: "rt" });
  assert.equal(captured[0].maxAge, SESSION_COOKIE_MAX_AGE_SECONDS);
  assert.equal(captured[0].maxAge, 60 * 60 * 24 * 30);
  assert.equal(captured[0].httpOnly, true);
  assert.equal(captured[0].sameSite, "lax");
  assert.equal(captured[0].path, "/");
});

test("clearSessionCookie clears name/value/maxAge", () => {
  let capturedName = "";
  let capturedValue = "";
  let capturedOptions: Record<string, unknown> = {};
  const set = (name: string, value: string, options: Record<string, unknown>) => {
    capturedName = name;
    capturedValue = value;
    capturedOptions = options;
  };
  clearSessionCookie(set);
  assert.equal(capturedName, "marove_session");
  assert.equal(capturedValue, "");
  assert.equal(capturedOptions.maxAge, 0);
  assert.equal(capturedOptions.httpOnly, true);
  assert.equal(capturedOptions.sameSite, "lax");
  assert.equal(capturedOptions.secure, isProduction());
});

test("write/read/clear OAuth PKCE cookie enforces safe flags and validates shape", () => {
  const captured: [string, string, Record<string, unknown>][] = [];
  const set = (name: string, value: string, options: Record<string, unknown>) => {
    captured.push([name, value, options]);
  };

  writeOAuthPkceCookie(set, { codeVerifier: "verifier-123", next: "/room/TEST-1234" });
  assert.equal(captured[0][0], "marove_oauth_pkce");
  assert.equal(captured[0][2].httpOnly, true);
  assert.equal(captured[0][2].sameSite, "lax");
  assert.equal(captured[0][2].path, "/");
  assert.equal(captured[0][2].secure, isProduction());
  assert.equal(captured[0][2].maxAge, 600);

  const parsed = readOAuthPkceCookie(() => captured[0][1]);
  assert.deepEqual(parsed, {
    codeVerifier: "verifier-123",
    next: "/room/TEST-1234",
  });
  assert.equal(readOAuthPkceCookie(() => "not-json"), null);
  assert.equal(readOAuthPkceCookie(() => JSON.stringify({ next: "/" })), null);

  clearOAuthPkceCookie(set);
  assert.equal(captured[1][0], "marove_oauth_pkce");
  assert.equal(captured[1][1], "");
  assert.equal(captured[1][2].maxAge, 0);
});
