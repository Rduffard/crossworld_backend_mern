const value = process.env.CROSSWORLD_QUALIFICATION_ISSUER;
const authority = value ? new URL(value) : null;

if (authority && (process.env.NODE_ENV === "production" || authority.protocol !== "http:" ||
  authority.hostname !== "127.0.0.1" || value !== authority.origin)) {
  throw new Error("Replacement authority adapters require an exact loopback qualification origin.");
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
