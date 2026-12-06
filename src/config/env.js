require("dotenv").config({ quiet: true });

const developmentSecret = "super-strong-secret";
const {
  PORT = 3001,
  BACKEND_BIND_HOST = process.env.NODE_ENV === "production" ? "127.0.0.1" : undefined,
  DB_URI = "mongodb://127.0.0.1:27017/crossworld",
  JWT_SECRET = developmentSecret,
  CROSSWORLD_SIGNIN_PROXY = "direct",
} = process.env;

if (process.env.NODE_ENV === "production" &&
    (Buffer.byteLength(JWT_SECRET.trim()) < 32 || new Set(JWT_SECRET.trim()).size < 10 ||
      /^(?:change.?me|replace|password|example|development|test.?secret)/i.test(JWT_SECRET.trim()))) {
  throw new Error("Production requires a strong JWT signing secret.");
}

if (!["direct", "loopback"].includes(CROSSWORLD_SIGNIN_PROXY)) {
  throw new Error("CROSSWORLD_SIGNIN_PROXY must be direct or loopback.");
}

module.exports = { PORT, BACKEND_BIND_HOST, DB_URI, JWT_SECRET, CROSSWORLD_SIGNIN_PROXY };
