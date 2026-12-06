const mongoose = require("mongoose");
const { createHash, randomBytes } = require("node:crypto");
const jwt = require("jsonwebtoken");
const { JWT_SECRET } = require("../../config/env");

const creative = "https://crossworldcreative.com";
const apps = {
  ops: "https://ops.crossworldcreative.com",
  squash: "https://squash.crossworldcreative.com",
};
const trusted = new Set([creative, "https://www.crossworldcreative.com", ...Object.values(apps)]);
const cookie = "__Host-crossworld-session";
const lifetime = 7 * 24 * 60 * 60;
const schema = new mongoose.Schema({
  _id: String,
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  expiresAt: { type: Date, required: true, expires: 0 },
  parent: String,
  audience: String,
  state: String,
}, { versionKey: false });
const Session = mongoose.model("CrossworldSession", schema);
const secret = () => randomBytes(32).toString("base64url");
const hash = (key) => createHash("sha256").update(key).digest("hex");
const isSecret = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const live = () => ({ $gt: new Date() });
const trustedRequest = (req) => trusted.has(req.headers.origin);
const cookieConfig = { httpOnly: true, secure: true, sameSite: "lax", path: "/" };
const owner = (userId) => Boolean(process.env.CROSSWORLD_OWNER_ID) && String(userId) === process.env.CROSSWORLD_OWNER_ID;

function sessionCookie(req) {
  const matches = (req.headers.cookie || "").split(";").map((entry) => entry.trim())
    .filter((entry) => entry.startsWith(cookie + "="));
  const value = matches.length === 1 && matches[0].slice(cookie.length + 1);
  return isSecret(value) ? value : null;
}
function sessionToken(userId, sid, audience, expiresIn = audience === "api" ? "10m" : lifetime) {
  return jwt.sign({ _id: String(userId), sid }, JWT_SECRET, { algorithm: "HS256",
    issuer: "crossworld-session", audience, expiresIn });
}
async function create(req, res, user) {
  const key = secret();
  const previous = sessionCookie(req);
  if (previous) await Session.deleteOne({ _id: hash(previous), audience: { $exists: false } });
  const session = await Session.create({ _id: hash(key), userId: user._id, expiresAt: new Date(Date.now() + lifetime * 1000) });
  res.cookie(cookie, key, { ...cookieConfig, maxAge: lifetime * 1000 });
  return sessionToken(session.userId, session._id, "api");
}
async function issueCompatibility(user) {
  const session = await Session.create({
    _id: hash(secret()), userId: user._id, expiresAt: new Date(Date.now() + lifetime * 1000),
  });
  return sessionToken(session.userId, session._id, "api", lifetime);
}

function revokeToken(claims) {
  return Session.deleteOne({ _id: claims.sid, userId: claims._id, audience: { $exists: false } });
}

function find(req) {
  const key = sessionCookie(req);
  return key ? Session.findOne({ _id: hash(key), expiresAt: live(), audience: { $exists: false } }).lean() : null;
}
async function logout(req, res) {
  const key = sessionCookie(req);
  if (key) await Session.deleteOne({ _id: hash(key), audience: { $exists: false } });
  res.clearCookie(cookie, cookieConfig);
}
function active(userId, sid) {
  if (typeof sid !== "string" || !/^[a-f0-9]{64}$/.test(sid)) return false;
  return Session.exists({ _id: sid, userId, expiresAt: live(), audience: { $exists: false } });
}
async function makeTicket(session, audience, state) {
  const ticket = secret();
  await Session.create({ _id: hash(ticket), userId: session.userId, expiresAt: new Date(Date.now() + 90000),
    audience, state, parent: session._id });
  return ticket;
}
async function redeem(ticket, audience, state) {
  if (!Object.hasOwn(apps, audience) || audience === "squash" || !isSecret(ticket) || !isSecret(state)) return null;
  const grant = await Session.findOneAndDelete({ _id: hash(ticket), audience, state, expiresAt: live() });
  if (!grant || !owner(grant.userId) || !await active(grant.userId, grant.parent)) return null;
  return sessionToken(grant.userId, grant.parent, audience);
}
async function verifyService(token, audience) {
  if (typeof token !== "string" || audience !== "ops") return false;
  let claims;
  try { claims = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"], issuer: "crossworld-session", audience }); }
  catch { return false; }
  return owner(claims._id) && await active(claims._id, claims.sid);
}
function revokeUser(userId) {
  return Session.deleteMany({ userId });
}

module.exports = { creative, apps, trustedRequest, isSecret, owner, active, create, issueCompatibility, revokeToken, find, logout, makeTicket, redeem, verifyService, revokeUser,
  apiToken: (session) => sessionToken(session.userId, session._id, "api") };
