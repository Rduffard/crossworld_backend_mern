import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { startHttp, stopHttp } from "../helpers/http.mjs";
import { startTestMongo } from "../support/mongo-fixture.mjs";

const require = createRequire(import.meta.url);
const bcrypt = require("bcryptjs");
const express = require("express");
const mongoose = require("mongoose");
const mainRouter = require("../../src/routes");
const errorHandler = require("../../src/core/middleware/errorHandler");
const User = require("../../src/modules/users/model");

test("the shared HTTP routes apply policy only when a password is set", async t => {
  const database = await startTestMongo(t);
  await mongoose.connect(database.uri);
  let server;
  try {
    const oldPassword = "legacy";
    const legacy = "legacy@example.com";
    await User.init();
    await User.create({ email: legacy, password: await bcrypt.hash(oldPassword, 4) });
    const app = express();
    app.use(express.json(), mainRouter, errorHandler);
    server = await startHttp(app);
    const base = "http://127.0.0.1:" + server.address().port;
    const request = (path, method, body, token) => fetch(base + path, {
      method,
      headers: {
        ...(body && { "Content-Type": "application/json" }),
        ...(token && { Authorization: "Bearer " + token }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    const signup = password => request("/auth/signup", "POST", { email: "fresh@example.com", password });
    const login = (email, password) => request("/auth/signin", "POST", { email, password });
    const change = (currentPassword, newPassword, token, confirmPassword = newPassword) =>
      request("/auth/users/me/password", "PATCH", { currentPassword, newPassword, confirmPassword }, token);
    const checkPolicy = async (response, message) => {
      assert.equal(response.status, 400);
      assert.match((await response.json()).message, message);
    };

    assert.equal((await request("/auth/signup", "POST")).status, 400);
    assert.equal((await request("/auth/signin", "POST")).status, 400);
    await checkPolicy(await signup("short"), /15 characters/);
    await checkPolicy(await signup("PasswordPassword"), /too common/);
    await checkPolicy(await signup("🌱".repeat(19) + " test"), /72 UTF-8 bytes/);
    assert.equal(await User.countDocuments({}), 1);

    const legacyLogin = await login(legacy, oldPassword);
    assert.equal(legacyLogin.status, 200);
    const { token } = await legacyLogin.json();
    assert.equal(typeof token, "string");
    assert.equal((await request("/auth/users/me/password", "PATCH", undefined, token)).status, 400);
    const next = "  pluie tranquille à Kyoto  ";
    await checkPolicy(await change(oldPassword, "short", token), /15 characters/);
    const mismatch = await change(oldPassword, next, token, next.trim());
    assert.equal(mismatch.status, 400);
    assert.equal((await mismatch.json()).details[0].path[0], "confirmPassword");
    assert.equal((await request("/users/me", "GET", undefined, token)).status, 200);
    assert.equal((await change(oldPassword, next, token)).status, 200);
    assert.equal((await request("/users/me", "GET", undefined, token)).status, 401);
    assert.equal((await login(legacy, oldPassword)).status, 401);
    assert.equal((await login(legacy, next.trim())).status, 401);
    assert.equal((await login(legacy, next)).status, 200);

    const boundary = "🌱".repeat(14) + " garden notes   ";
    assert.equal(Buffer.byteLength(boundary), 72);
    const created = await signup(boundary);
    assert.equal(created.status, 201);
    assert.equal((await created.json()).password, undefined);
    assert.equal((await login("fresh@example.com", boundary)).status, 200);

    for (let index = 0; index < 11; index++) {
      assert.equal((await login("fresh@example.com", "fixture-mismatch")).status, 401);
    }
    const throttled = await login("fresh@example.com", boundary);
    assert.equal(throttled.status, 429);
    assert.ok(Number(throttled.headers.get("retry-after")) > 0);
  } finally {
    if (server) await stopHttp(server);
    await mongoose.disconnect();
  }
});
