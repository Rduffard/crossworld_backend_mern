const { timingSafeEqual } = require("node:crypto");
const { Router, json } = require("express");
const mongoose = require("mongoose");
const validator = require("validator");

const path = "/internal/squash/identity/email";
const view = "squash_identity_directory";
const isKey = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function directoryRouter({ key, find, admitted, failure = () => console.error("Squash Identity directory read unavailable") }) {
  if (!isKey(key)) throw new Error("A 32-byte Squash directory service key is required");
  const secret = Buffer.from(key, "hex");
  const router = Router();
  let windowStarted = 0;
  let requests = 0;
  router.post(path, (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.get("authorization") || "")?.[1];
    if (!token || !timingSafeEqual(secret, Buffer.from(token, "hex"))) return res.sendStatus(401);
    const now = Date.now();
    if (now - windowStarted >= 60_000) {
      windowStarted = now;
      requests = 0;
    }
    if (++requests > 120) return res.set("Retry-After", "60").sendStatus(429);
    return next();
  }, json({ limit: "1kb" }), async (req, res) => {
    const email = req.body?.email;
    if (!req.body || Object.keys(req.body).length !== 1 || typeof email !== "string" ||
        email.length > 254 || email !== email.trim().toLowerCase() ||
        !validator.isEmail(email, { require_tld: false, allow_utf8_local_part: true })) return res.sendStatus(400);
    try {
      const account = await find(email);
      if (!account) return res.sendStatus(404);
      const id = String(account._id);
      return res.json({ id, name: account.name || "", admitted: admitted.has(id) });
    } catch {
      failure();
      return res.sendStatus(503);
    }
  });
  return router;
}

function configureDirectory(app, env = process.env) {
  const key = env.SQUASH_DIRECTORY_SERVICE_KEY;
  const uri = env.SQUASH_DIRECTORY_MONGO_URI;
  if (!key && !uri) return;
  if (!isKey(key) || !uri) throw new Error("Configure both Squash directory service credentials");
  const admitted = new Set((env.SQUASH_ADMISSION_ACCOUNT_IDS || "").split(",").map(id => id.trim().toLowerCase()).filter(Boolean));
  let pending;
  const find = async email => {
    if (!pending) {
      const connection = mongoose.createConnection();
      pending = connection.openUri(uri, { maxPoolSize: 2, serverSelectionTimeoutMS: 2000, autoIndex: false })
        .catch(error => {
          pending = null;
          connection.close().catch(() => {});
          throw error;
        });
    }
    const connection = await pending;
    return connection.db.collection(view).findOne({ email }, { projection: { _id: 1, name: 1 }, maxTimeMS: 1000 });
  };
  app.use(directoryRouter({ key, find, admitted }));
}

module.exports = { configureDirectory, directoryRouter };
