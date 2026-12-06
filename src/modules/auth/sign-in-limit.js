const { createHash } = require("node:crypto");
const { isIP } = require("node:net");
const { CROSSWORLD_SIGNIN_PROXY } = require("../../config/env");

const windowMs = 10 * 60 * 1000;
const accountLimit = 12;
const sourceLimit = 60;
const maxKeys = 4096;
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function sourceAddress(req, trustLoopbackProxy) {
  const peer = req.socket.remoteAddress;
  if (trustLoopbackProxy && loopback.has(peer)) {
    const forwarded = req.get("X-Forwarded-For")?.split(",").at(-1)?.trim();
    if (forwarded && isIP(forwarded)) return forwarded;
  }
  return peer;
}

function createSignInLimit({
  clock = () => performance.now(),
  trustLoopbackProxy = CROSSWORLD_SIGNIN_PROXY === "loopback",
} = {}) {
  const attempts = new Map();
  let resetAt = 0;

  return (req, res, next) => {
    const now = clock();
    if (now >= resetAt) {
      attempts.clear();
      resetAt = now + windowMs;
    }

    const source = "source:" + sourceAddress(req, trustLoopbackProxy);
    const account = "account:" + createHash("sha256").update(req.body.email.toLowerCase()).digest("hex");
    const sourceAttempts = attempts.get(source) ?? 0;
    const accountAttempts = attempts.get(account) ?? 0;
    const newKeys = Number(!sourceAttempts) + Number(!accountAttempts);
    if (sourceAttempts >= sourceLimit || accountAttempts >= accountLimit || attempts.size + newKeys > maxKeys) {
      return res.set("Retry-After", String(Math.ceil((resetAt - now) / 1000)))
        .set("Cache-Control", "no-store")
        .status(429).send({ message: "Too many sign-in attempts. Try again later." });
    }

    attempts.set(source, sourceAttempts + 1);
    attempts.set(account, accountAttempts + 1);
    return next();
  };
}

module.exports = { createSignInLimit };
