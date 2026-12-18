import assert from "node:assert/strict";
import test from "node:test";

import { buildContentSecurityPolicy, deriveSyncConnectSources } from "./csp.ts";

test("production CSP omits unsafe-eval and locks down defaults", () => {
  const csp = buildContentSecurityPolicy({
    syncUrl: "wss://sync.marove.example/ws",
    isDev: false,
  });
  const directives = new Map(
    csp.split("; ").map((part) => {
      const [name, ...values] = part.split(" ");
      return [name, values.join(" ")];
    }),
  );

  assert.equal(directives.get("default-src"), "'self'");
  assert.equal(directives.get("base-uri"), "'self'");
  assert.equal(directives.get("object-src"), "'none'");
  assert.equal(directives.get("frame-ancestors"), "'none'");
  assert.equal(directives.get("form-action"), "'self'");

  const scriptSrc = directives.get("script-src") ?? "";
  assert.equal(scriptSrc.includes("'unsafe-eval'"), false);
  assert.equal(scriptSrc.includes("'unsafe-inline'"), true);
  assert.equal(scriptSrc.includes("https://www.youtube.com"), true);
  assert.equal(scriptSrc.includes("https://s.ytimg.com"), true);
  assert.equal(scriptSrc.includes("https://www.youtube-nocookie.com"), false);

  const frameSrc = directives.get("frame-src") ?? "";
  assert.equal(frameSrc.includes("https://www.youtube.com"), true);
  assert.equal(frameSrc.includes("https://www.youtube-nocookie.com"), true);

  const styleSrc = directives.get("style-src") ?? "";
  assert.equal(styleSrc.includes("'self'"), true);
  assert.equal(styleSrc.includes("'unsafe-inline'"), true);

  assert.equal(
    directives.get("connect-src"),
    "'self' wss://sync.marove.example https://sync.marove.example",
  );
});

test("development CSP allows eval and HMR websockets", () => {
  const devCsp = buildContentSecurityPolicy({
    syncUrl: "ws://localhost:8080/ws",
    isDev: true,
  });
  assert.equal(devCsp.includes("'unsafe-eval'"), true);
  assert.equal(devCsp.includes("ws://localhost:8080"), true);
  assert.equal(devCsp.includes("http://localhost:8080"), true);
  assert.equal(devCsp.includes("connect-src 'self' ws://localhost:8080 http://localhost:8080 ws: wss:"), true);
});

test("connect-src only derives exact origins from valid ws(s) URLs", () => {
  assert.deepEqual(deriveSyncConnectSources(undefined), []);
  assert.deepEqual(deriveSyncConnectSources(""), []);
  assert.deepEqual(deriveSyncConnectSources("not a url"), []);
  assert.deepEqual(deriveSyncConnectSources("https://sync.example/ws"), []);
  assert.deepEqual(deriveSyncConnectSources("wss://user:pass@sync.example/ws"), []);
  assert.deepEqual(deriveSyncConnectSources("ws://localhost:8080/ws"), [
    "ws://localhost:8080",
    "http://localhost:8080",
  ]);
  assert.deepEqual(deriveSyncConnectSources("wss://sync.example/ws?token=x"), [
    "wss://sync.example",
    "https://sync.example",
  ]);

  const unconfigured = buildContentSecurityPolicy({ isDev: false });
  assert.equal(unconfigured.includes("connect-src 'self'"), true);
  assert.equal(unconfigured.includes("ws:"), false);
  assert.equal(unconfigured.includes("wss:"), false);
});
