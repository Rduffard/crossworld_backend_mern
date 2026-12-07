const mode = process.env.CROSSWORLD_IDENTITY_AUTHORITY;
const fixture = process.env.CROSSWORLD_QUALIFICATION_ISSUER;
const replacement = "https://account.crossworldcreative.com";
const production = process.env.NODE_ENV === "production";
if (mode !== undefined && mode !== "mern" && mode !== "replacement") {
  throw new Error("Choose an explicit Crossworld identity authority.");
}
if (fixture && (production || mode === "replacement")) {
  throw new Error("Qualification routing is unavailable in the production authority profile.");
}
const value = mode === "replacement" ? replacement : fixture;
const authority = value ? new URL(value) : null;
if (fixture && (fixture !== authority.origin || !(
  authority.protocol === "http:" && authority.hostname === "127.0.0.1" ||
  fixture === replacement && process.env.CROSSWORLD_ALLOW_HOSTED_ISSUER_QUALIFICATION === "1"
))) {
  throw new Error("Replacement authority adapters require an approved qualification origin.");
}

async function actor(token) {
  if (!/^[A-Za-z0-9_-]{1,2048}$/.test(token)) return null;
  const response = await fetch(new URL("/users/me", authority), {
    headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return null;
  const profile = await response.json();
  return /^[0-9a-f]{24}$/.test(profile?._id) ? { _id: profile._id } : null;
}

module.exports = { enabled: Boolean(authority), actor };
