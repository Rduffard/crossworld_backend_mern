import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const mongoose = require("mongoose");
const auth = require("../../src/modules/auth/session");

test("Crossworld sessions issue one-time application tickets and revoke them with the central session", async (t) => {
  const originalOwner = process.env.CROSSWORLD_OWNER_ID;
  const owner = "000000000000000000000001";
  process.env.CROSSWORLD_OWNER_ID = owner;
  t.after(() => {
    if (originalOwner) process.env.CROSSWORLD_OWNER_ID = originalOwner;
    else delete process.env.CROSSWORLD_OWNER_ID;
  });
  const model = mongoose.model("CrossworldSession");
  const records = new Map();
  function match(query) {
    const entry = records.get(query._id);
    if (!entry || entry.expiresAt <= new Date()) return null;
    if (query.audience && (query.audience.$exists === false ? entry.audience : query.audience !== entry.audience)) return null;
    if (query.state && query.state !== entry.state) return null;
    if (query.userId && query.userId !== entry.userId) return null;
    return entry;
  }
  t.mock.method(model, "create", async (row) => { records.set(row._id,row); return row; });
  t.mock.method(model, "findOne", (query) => ({ lean: () => match(query) }));
  t.mock.method(model, "deleteOne", async (query) => { if (match(query)) records.delete(query._id); });
  t.mock.method(model, "findOneAndDelete", async (query) => {
    const row = match(query);
    if (row) records.delete(row._id);
    return row;
  });
  t.mock.method(model, "exists", async (query) => Boolean(match(query)));
  const request = { headers: {} };
  const response = {
    cookie(name,value,options) {
      assert.equal(options.domain,undefined);
      assert.equal(options.secure,true);
      assert.equal(options.httpOnly,true);
      request.headers.cookie = name+"="+value;
    },
    clearCookie() {},
  };
  const bearer = await auth.create(request,response,{_id:owner});
  const state = randomBytes(32).toString("base64url");
  const ticket = await auth.makeTicket(await auth.find(request),"ops",state);
  assert.equal(await auth.redeem(ticket,"unknown",state),null);
  assert.equal(await auth.redeem(ticket,"ops",randomBytes(32).toString("base64url")),null);
  const appToken=await auth.redeem(ticket,"ops",state);
  assert.ok(appToken);
  assert.equal(await auth.redeem(ticket,"ops",state),null);
  assert.equal(await auth.verifyService(bearer,"ops"),false);
  assert.equal(await auth.verifyService(appToken,"unknown"),false);
  assert.equal(await auth.verifyService(appToken,"ops"),true);
  assert.equal(auth.owner("000000000000000000000002"),false);
  assert.equal(auth.trustedRequest({headers:{origin:"https://unknown.crossworldcreative.com"}}),false);
  await auth.logout(request,response);
  assert.equal(await auth.verifyService(appToken,"ops"),false);
});
