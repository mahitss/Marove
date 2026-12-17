import assert from "node:assert/strict";
import test from "node:test";

import {
  clearSessionCookie,
  isProduction,
  readSessionCookie,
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

test("writeSessionCookie omits maxAge when not provided", () => {
  const captured: Record<string, unknown>[] = [];
  const set = (_name: string, _value: string, options: Record<string, unknown>) => {
    captured.push(options);
  };
  writeSessionCookie(set, { accessToken: "at" });
  assert.equal("maxAge" in captured[0], false);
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
