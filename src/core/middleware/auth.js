const jwt = require("jsonwebtoken");
const { JWT_SECRET } = require("../../config/env");
const UnauthorizedError = require("../errors/unauthorized-error");
const User = require("../../modules/users/model");
const session = require("../../modules/auth/session");
const qualification = require("./qualificationIdentity");

module.exports = async (req, res, next) => {
  const { authorization } = req.headers;

  if (!authorization || !authorization.startsWith("Bearer ")) {
    return next(new UnauthorizedError("Authorization required"));
  }

  const token = authorization.replace("Bearer ", "");

  try {
    if (qualification.enabled) {
      req.user = await qualification.actor(token);
      return req.user ? next() : next(new UnauthorizedError("Authorization required"));
    }
    req.user = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] });
    const production = process.env.NODE_ENV === "production";
    if (typeof req.user._id !== "string" || !req.user._id ||
      (production && !/^[0-9a-f]{24}$/i.test(req.user._id))) throw new Error("Invalid actor");
    if (req.user.iss === "crossworld-session") {
      if (req.user.aud !== "api" || !await session.active(req.user._id, req.user.sid)) throw new Error("Inactive session");
    } else {
      const { iss, aud, sid, iat, exp } = req.user;
      const maxLifetime = 7 * 24 * 60 * 60;
      const invalidLifetime = !Number.isInteger(iat) || !Number.isInteger(exp) || exp - iat > maxLifetime ||
        iat > Date.now() / 1000 + 30;
      if (iss || aud || sid || (production && invalidLifetime)) throw new Error("Invalid legacy token");
      if (production) {
        const user = await User.findById(req.user._id).select("+legacyTokensRevokedAt").lean();
        if (!user || (user.legacyTokensRevokedAt && iat <= Math.floor(user.legacyTokensRevokedAt.getTime() / 1000))) {
          throw new Error("Inactive legacy token");
        }
      }
    }
  } catch {
    return next(new UnauthorizedError("Authorization required"));
  }

  return next();
};
