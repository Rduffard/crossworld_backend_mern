const router = require("express").Router();

const auth = require("../../core/middleware/auth");
const session = require("./session");
const { createSignInLimit } = require("./sign-in-limit");
const User = require("../users/model");
const { sanitizeUser } = require("../users/utils");
const {
  createUser,
  login,
  getCurrentUserSettings,
  updateCurrentUserSettings,
  updateCurrentAuthUser,
  updateCurrentUserPassword,
} = require("./controller");
const {
  validateSignup,
  validateLogin,
  validateUserSettingsUpdate,
  validateCurrentAuthUserUpdate,
  validateCurrentUserPasswordUpdate,
} = require("./validators");

router.post("/signup", validateSignup, createUser);
router.post("/signin", validateLogin, createSignInLimit(), login);
router.use("/session", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
router.get("/session", async (req, res) => {
  if (!session.trustedRequest(req)) return res.sendStatus(403);
  const current = await session.find(req);
  if (!current) return res.sendStatus(401);
  const user = await User.findById(current.userId);
  if (!user) return res.sendStatus(401);
  return res.json({ user: sanitizeUser(user), token: session.apiToken(current), owner: session.owner(user._id) });
});
router.post("/session/logout", async (req, res) => {
  if (!session.trustedRequest(req)) return res.sendStatus(403);
  await session.logout(req, res);
  return res.sendStatus(204);
});
router.post("/token/logout", auth, async (req, res) => {
  if (req.user.iss === "crossworld-session") await session.revokeToken(req.user);
  res.set("Cache-Control", "no-store").sendStatus(204);
});
router.get("/session/launch", async (req, res) => {
  const { app, state } = req.query;
  if (!["ops", "career"].includes(app) || !session.isSecret(state)) return res.sendStatus(400);
  const current = await session.find(req);
  if (!current) return res.redirect(303, session.creative + "/?continue=" + app);
  if (!session.owner(current.userId)) return res.sendStatus(403);
  const ticket = await session.makeTicket(current, app, state);
  const destination = new URL("/sso/callback", session.apps[app]);
  destination.search = new URLSearchParams({ ticket, state });
  res.set("Referrer-Policy", "no-referrer");
  return res.redirect(303, destination.href);
});
router.post("/session/redeem", async (req, res) => {
  const { ticket, app, state } = req.body || {};
  const token = await session.redeem(ticket, app, state);
  return token ? res.json({ token }) : res.sendStatus(403);
});
router.post("/session/service", async (req, res) => {
  const { token, app } = req.body || {};
  return res.sendStatus(await session.verifyService(token, app) ? 204 : 403);
});
router.patch(
  "/users/me",
  auth,
  validateCurrentAuthUserUpdate,
  updateCurrentAuthUser
);
router.get("/users/me/settings", auth, getCurrentUserSettings);
router.patch(
  "/users/me/settings",
  auth,
  validateUserSettingsUpdate,
  updateCurrentUserSettings
);
router.patch(
  "/users/me/password",
  auth,
  validateCurrentUserPasswordUpdate,
  updateCurrentUserPassword
);

module.exports = router;
