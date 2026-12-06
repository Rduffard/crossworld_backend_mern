import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startHttp, stopHttp } from "../helpers/http.mjs";
import { startTestMongo } from "../support/mongo-fixture.mjs";

const require = createRequire(import.meta.url);
const origin = "https://crossworldcreative.com";
const launch = "/auth/session/launch";

async function waitForLog(file, expected) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const log = await readFile(file, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    if (expected.every(message => log.includes(message))) return log;
    await delay(50);
  }
  throw new Error("Expected fixture log events did not reach " + file);
}

test("Lifeline launch records safe app events through redirect, redemption and database failure", { timeout: 90000 }, async t => {
  const mongo = await startTestMongo(t);
  const previousDirectory = process.cwd();
  const stdout = process.stdout.write.bind(process.stdout);
  const output = [];
  t.mock.method(process.stdout, "write", (chunk, ...args) => {
    output.push(String(chunk));
    return stdout(chunk, ...args);
  });
  process.chdir(mongo.dir);
  process.env.DOTENV_CONFIG_QUIET = "true";
  process.env.JWT_SECRET = randomBytes(32).toString("base64url");
  process.env.DB_URI = mongo.uri;
  const mongoose = require("mongoose");
  let server;
  try {
    await mongoose.connect(mongo.uri, { serverSelectionTimeoutMS: 5000 });
    const express = require("express");
    const { requestLogger, errorLogger } = require("../../src/core/middleware/logger");
    const app = express();
    app.use(requestLogger);
    app.use(express.json());
    app.use("/auth", require("../../src/modules/auth/routes"));
    app.use(errorLogger);
    app.use(require("celebrate").errors());
    app.use(require("../../src/core/middleware/errorHandler"));
    server = await startHttp(app);
    const base = "http://127.0.0.1:" + server.address().port;
    async function request(path, status, { headers, body } = {}) {
      const response = await fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: { ...headers, ...(body && { "Content-Type": "application/json" }) },
        body: body ? JSON.stringify(body) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, status, path.split("?")[0]);
      return response;
    }

    const password = "Synthetic-log-check-account-password";
    const account = { email: "fixture-owner@example.com", password };
    const signup = await request("/auth/signup", 201, { body: { name: "Fixture Owner", ...account } });
    process.env.CROSSWORLD_OWNER_ID = (await signup.json())._id;
    const signin = await request("/auth/signin", 200, { body: account, headers: { origin } });
    const cookie = signin.headers.get("set-cookie").split(";")[0];
    const state = randomBytes(32).toString("base64url");
    const queryMarker = "synthetic-launch-query-marker";
    const referrerMarker = "synthetic-launch-referrer-marker";
    const headers = { cookie, referer: origin + "/?example=" + referrerMarker };
    const url = launch + "?" + new URLSearchParams({ app: "ops", state, evidence: queryMarker });
    const redirect = await request(url, 303, { headers });
    const callback = new URL(redirect.headers.get("location"));
    assert.equal(callback.origin, "https://ops.crossworldcreative.com");
    assert.equal(callback.pathname, "/sso/callback");
    assert.equal(callback.searchParams.get("state"), state);
    const ticket = callback.searchParams.get("ticket");
    assert.ok(ticket);
    const redeemed = await request("/auth/session/redeem", 200, { body: { app: "ops", ticket, state } });
    const { token } = await redeemed.json();
    await request("/auth/session/service", 204, { body: { app: "ops", token } });
    await request("/auth/session/redeem", 403, { body: { app: "ops", ticket, state } });
    await request(launch + "?app=ops&state=" + queryMarker, 400, { headers });

    const errorMarker = "synthetic-launch-database-error-marker";
    const failingInsert = t.mock.method(mongoose.model("CrossworldSession"), "create", async () => {
      throw Object.assign(new Error(errorMarker), { statusCode: 503 });
    });
    try {
      await request(url, 503, { headers });
    } finally {
      failingInsert.mock.restore();
    }

    const requestEvents = ["GET HTTP 303 /auth/session/launch", "GET HTTP 400 /auth/session/launch",
      "GET HTTP 503 /auth/session/launch", "POST HTTP 204"];
    const errorEvents = ["GET HTTP request error /auth/session/launch"];
    const [requests, errors] = await Promise.all([
      waitForLog(join(mongo.dir, "request.log"), requestEvents),
      waitForLog(join(mongo.dir, "error.log"), errorEvents),
    ]);
    const consoleLog = output.join("");
    for (const message of [...requestEvents, ...errorEvents]) assert.ok(consoleLog.includes(message));
    const sessionKey = cookie.slice(cookie.indexOf("=") + 1);
    for (const value of [queryMarker, referrerMarker, errorMarker, password, sessionKey, ticket, state, token]) {
      assert.ok(!requests.includes(value) && !errors.includes(value) && !consoleLog.includes(value),
        "A synthetic private value appeared in backend logging");
    }
    const errorLog = errors.trim().split("\n").map(line => JSON.parse(line));
    assert.ok(errorLog.some(entry => entry.meta?.status === 503));
  } finally {
    if (server) await stopHttp(server);
    await mongoose.disconnect();
    process.chdir(previousDirectory);
  }
});
