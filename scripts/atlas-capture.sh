#!/usr/bin/env bash
set -euo pipefail
umask 077

# The SSH client supplies only the mode. Keep the source URI in a restricted
# Database Tools JSON/YAML config and the age binary outside the runtime tree.
config="$HOME/.config/crossworld-recovery/atlas-backup.json"
recipient="$HOME/.config/crossworld-recovery/age-recipient.txt"
age="$HOME/.local/bin/age"
test "$(stat -c '%a' "$config")" = 600
test -s "$recipient"
test -x "$age"

case "${1:-}" in
  archive)
    mongodump --config="$config" --db=crossworld --archive --gzip --quiet 2>/dev/null |
      "$age" -R "$recipient"
    ;;
  inventory)
    cd "$HOME/crossworld_backend"
    CROSSWORLD_BACKUP_CONFIG="$config" node - <<'NODE' | "$age" -R "$recipient"
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { MongoClient } = require("mongodb");

async function inventory() {
  const { uri } = JSON.parse(fs.readFileSync(process.env.CROSSWORLD_BACKUP_CONFIG));
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000 });
  const db = client.db("crossworld");
  try {
    const started = new Date().toISOString();
    const server = await db.command({ buildInfo: 1 });
    const collections = await db.listCollections().toArray();
    for (const collection of collections) {
      if (collection.type === "view") continue;
      const records = db.collection(collection.name);
      collection.count = await records.countDocuments({});
      collection.indexes = await records.indexes();
    }
    const attachments = [];
    const blobs = db.collection("squash_work_attachments").find({}, { batchSize: 10 });
    for await (const { _id, projectId, itemId, content } of blobs) {
      const bytes = Buffer.isBuffer(content) ? content : content.value();
      attachments.push({ id: String(_id), projectId: String(projectId), itemId: String(itemId),
        bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    }
    const tool = require("node:child_process").execFileSync("mongodump", ["--version"], { encoding: "utf8" });
    console.log(JSON.stringify({
      started,
      ended: new Date().toISOString(),
      database: db.databaseName,
      server: server.version,
      tool: tool.split(/\r?\n/)[0],
      collections,
      attachments,
    }));
  } finally {
    await client.close();
  }
}

inventory().catch(() => {
  console.error("Source inventory failed. Check backup identity, cluster reachability and the collection metadata permissions.");
  process.exitCode = 1;
});
NODE
    ;;
  *)
    exit 2
    ;;
esac
