const commonPasswords = new Set([
  "123456789012345",
  "1234567890123456",
  "administrator123",
  "changemechangeme",
  "correcthorsebatterystaple",
  "crossworldcrossworld",
  "letmeinletmeinletmein",
  "passwordpassword",
  "passwordpassword123",
  "qwertyuiopasdfgh",
]);

function passwordPolicyError(password) {
  const characters = [...password];
  if (characters.length < 15) return "Use at least 15 characters for your password.";
  if (Buffer.byteLength(password, "utf8") > 72) return "Use a password that fits within 72 UTF-8 bytes.";
  if (characters.every(character => character === characters[0]) ||
      password.trim() === "" || commonPasswords.has(password.trim().toLowerCase())) {
    return "That password is too common. Choose a different passphrase or use a password manager.";
  }
  return null;
}

module.exports = { passwordPolicyError };
