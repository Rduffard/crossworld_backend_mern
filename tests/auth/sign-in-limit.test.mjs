import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createSignInLimit } = require("../../src/modules/auth/sign-in-limit");

function attempt(limit, email, peer = "127.0.0.1", forwarded) {
  const req = {
    body: { email },
    socket: { remoteAddress: peer },
    get: () => forwarded,
  };
  const res = {
    code: 200,
    headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.code = code; return this; },
    send(body) { this.body = body; return this; },
  };
  limit(req, res, () => { res.proceeded = true; });
  return res;
}

test("the account limit is case-insensitive, applies across addresses, and recovers after its window", () => {
  let currentTime = 0;
  const limit = createSignInLimit({ clock: () => currentTime });
  for (let index = 0; index < 12; index++) {
    assert.equal(attempt(limit, "Member@example.com", "192.0.2." + (index + 1)).proceeded, true);
  }
  const blocked = attempt(limit, "member@example.com", "192.0.2.20");
  assert.equal(blocked.proceeded, undefined);
  assert.equal(blocked.code, 429);
  assert.deepEqual(blocked.headers, { "Retry-After": "600", "Cache-Control": "no-store" });
  assert.deepEqual(blocked.body, { message: "Too many sign-in attempts. Try again later." });
  assert.equal(attempt(limit, "other@example.com", "192.0.2.20").proceeded, true);
  currentTime = 599500;
  assert.equal(attempt(limit, "member@example.com").headers["Retry-After"], "1");
  currentTime = 600000;
  assert.equal(attempt(limit, "member@example.com").proceeded, true);
});

test("the source limit uses only the direct peer or the configured loopback proxy's last address", () => {
  const direct = createSignInLimit({ trustLoopbackProxy: false });
  const proxied = createSignInLimit({ trustLoopbackProxy: true });
  for (let index = 1; index <= 60; index++) {
    const email = "fixture" + index + "@example.com";
    assert.equal(attempt(direct, email, "192.0.2.20", "198.51.100." + index).proceeded, true);
    assert.equal(attempt(proxied, email, "127.0.0.1", "198.51.100." + index + ", 192.0.2.20").proceeded, true);
  }
  assert.equal(attempt(direct, "another@example.com", "192.0.2.20", "198.51.100.1").code, 429);
  assert.equal(attempt(proxied, "another@example.com", "127.0.0.1", "192.0.2.20").code, 429);
  assert.equal(attempt(proxied, "another@example.com", "127.0.0.1", "192.0.2.21").proceeded, true);
  assert.equal(attempt(proxied, "another@example.com", "192.0.2.20", "192.0.2.21").code, 429);
});

test("the bounded store preserves existing counters until they expire", () => {
  let currentTime = 0;
  const limit = createSignInLimit({ clock: () => currentTime });
  for (let index = 0; index < 2048; index++) {
    const source = "2001:db8::" + index.toString(16);
    assert.equal(attempt(limit, "member" + index + "@example.com", source).proceeded, true);
  }
  assert.equal(attempt(limit, "extra@example.com", "192.0.2.1").code, 429);
  assert.equal(attempt(limit, "member1@example.com", "2001:db8::1").proceeded, true);
  currentTime = 600000;
  assert.equal(attempt(limit, "extra@example.com", "192.0.2.1").proceeded, true);
});
