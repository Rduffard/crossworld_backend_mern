const auth = require("../../core/middleware/auth");

function accountIds(value) {
  return (value || "").toLowerCase().split(",").map(id => id.trim());
}

function verifyProductionAdmission() {
  if (!accountIds(process.env.SQUASH_ADMISSION_ACCOUNT_IDS).every(id => /^[a-f0-9]{24}$/.test(id))) {
    throw new Error("Configure SQUASH_ADMISSION_ACCOUNT_IDS before activating this backend.");
  }
}

function requireAdmission(req, res, next) {
  const configured = process.env.SQUASH_ADMISSION_ACCOUNT_IDS;
  // Keep local development usable when no restriction is configured.
  if (configured === undefined && process.env.NODE_ENV !== "production") return next();
  if (accountIds(configured).includes(String(req.user._id).toLowerCase())) return next();
  return res.status(403).send({
    code: "squash_admission_required",
    message: "This Crossworld account has not been admitted to Squash.",
  });
}

module.exports = { squashAuth: [auth, requireAdmission], verifyProductionAdmission };
