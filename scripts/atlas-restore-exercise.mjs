import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Writable } from "node:stream";
import test from "node:test";
import { startHttp, stopHttp } from "../tests/helpers/http.mjs";
import { startTestMongo } from "../tests/support/mongo-fixture.mjs";

const [point, age, restoreTool] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const mongoose = require("mongoose");
const { CW_RECOVERY_KEY: identity, CW_RECOVERY_OWNER: ownerInput, CW_RECOVERY_OUTSIDER: outsiderInput } = process.env;
for (const name of ["CW_RECOVERY_KEY", "CW_RECOVERY_OWNER", "CW_RECOVERY_OUTSIDER"]) delete process.env[name];
const sampleProject = "6b14de72f1f22e8e4613daa1";
const sampleBytes = Buffer.from("Crossworld synthetic private evidence for recovery and runtime verification.\n");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

function check(condition, description) {
  if (!condition) throw new Error(description);
}

function child(file, args) {
  const proc = spawn(file, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const complete = new Promise((resolve, reject) => {
    proc.once("error", () => reject(new Error("Recovery tool could not start")));
    proc.once("close", code => code === 0 ? resolve() : reject(new Error("Recovery tool exited with an error")));
  });
  return { proc, complete };
}

async function verifyFile(name, expected) {
  const file = join(point, name);
  const digest = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    bytes += chunk.length;
    digest.update(chunk);
  }
  check(bytes === expected.bytes && digest.digest("hex") === expected.sha256, "Ciphertext digest or size mismatch");
  return file;
}

function decrypt(file) {
  const { proc, complete } = child(age, ["-d", "-i", "-", file]);
  const send = pipeline([identity + "\n"], proc.stdin);
  return { proc, complete, send };
}

async function inventory(file) {
  const { proc, complete, send } = decrypt(file);
  const chunks = [];
  const collect = pipeline(proc.stdout, new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  }));
  await Promise.all([send, collect, complete]);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function restore(fixture, path) {
  const admin = new mongoose.mongo.MongoClient(fixture.adminUri);
  const restorePassword = randomBytes(32).toString("base64url");
  try {
    await admin.db("admin").command({ createRole: "recovery_import", roles: [], privileges: [{
      resource: { db: fixture.database, collection: "" },
      actions: ["find", "insert", "listCollections", "listIndexes", "createCollection", "createIndex"],
    }] });
    await admin.db("admin").command({ createUser: "recovery_import", pwd: restorePassword, roles: ["recovery_import"] });
  } finally {
    await admin.close();
  }
  const config = join(fixture.dir, "restore.yml");
  await writeFile(config, "uri: " + JSON.stringify(fixture.authUri("recovery_import", restorePassword)) + "\n", { mode: 0o600 });
  const loader = child(restoreTool, ["--config", config, "--gzip", "--archive", "--quiet", "--stopOnError",
    "--nsInclude", "crossworld.*", "--nsFrom", "crossworld.*", "--nsTo", fixture.database + ".*"]);
  loader.proc.stdout.resume();
  const decoder = decrypt(path);
  try {
    await Promise.all([decoder.send, decoder.complete, loader.complete, pipeline(decoder.proc.stdout, loader.proc.stdin)]);
  } finally {
    if (decoder.proc.exitCode === null) decoder.proc.kill();
    if (loader.proc.exitCode === null) loader.proc.kill();
  }
}

function indexDefinitions(indexes) {
  return indexes.map(({ key, ...settings }) => [settings.name, Object.entries(key),
    Object.entries(settings).sort(([a], [b]) => a.localeCompare(b))])
    .sort(([a], [b]) => a.localeCompare(b));
}

async function reconcile(fixture, expected) {
  const client = new mongoose.mongo.MongoClient(fixture.adminUri);
  try {
    const db = client.db();
    const collections = await db.listCollections().toArray();
    check(collections.length === expected.collections.length, "Collection count mismatch");
    let documents = 0;
    let indexes = 0;
    for (const former of expected.collections) {
      const current = collections.find(entry => entry.name === former.name);
      check(current && current.type === former.type, "Collection namespace or type mismatch");
      check(JSON.stringify(current.options) === JSON.stringify(former.options), "Collection options mismatch");
      if (former.type === "view") continue;
      const collection = db.collection(former.name);
      const count = await collection.countDocuments({});
      check(count === former.count, "Collection document count mismatch");
      const definitions = await collection.indexes();
      check(JSON.stringify(indexDefinitions(definitions)) === JSON.stringify(indexDefinitions(former.indexes)),
        "Collection index definitions mismatch");
      documents += count;
      indexes += definitions.length;
    }
    const attachments = new Map(expected.attachments.map(entry => [entry.id, entry]));
    const seen = new Set();
    for await (const { _id, projectId, itemId, content } of db.collection("squash_work_attachments").find({})) {
      const old = attachments.get(String(_id));
      const bytes = Buffer.isBuffer(content) ? content : content.value();
      check(old && old.projectId === String(projectId) && old.itemId === String(itemId) &&
        old.bytes === bytes.length && old.sha256 === hash(bytes), "Private attachment content or owner mismatch");
      seen.add(String(_id));
    }
    check(seen.size === attachments.size && seen.size > 0, "Private attachment inventory mismatch");
    for await (const graph of db.collection("squash_work_graphs").find({}, { projection: { items: 1 } })) {
      for (const item of graph.items) {
        for (const attachment of item.attachments ?? []) {
          const blob = attachments.get(String(attachment.id));
          check(blob && blob.projectId === String(graph._id) && blob.itemId === item.id &&
            blob.bytes === attachment.size, "Private attachment metadata reference mismatch");
        }
      }
    }
    return { collections: collections.length, documents, indexes, attachmentBlobs: seen.size };
  } finally {
    await client.close();
  }
}

async function applicationSmoke(fixture) {
  const admin = new mongoose.mongo.MongoClient(fixture.adminUri);
  const pwd = randomBytes(32).toString("base64url");
  try {
    await admin.db("admin").command({ createUser: "recovery_application", pwd,
      roles: [{ role: "readWrite", db: fixture.database }] });
  } finally {
    await admin.close();
  }
  const uri = fixture.authUri("recovery_application", pwd);
  process.env.DB_URI = uri;
  process.env.JWT_SECRET = randomBytes(32).toString("base64url");
  const express = require("express");
  const app = express();
  app.use(express.json(), require("../src/routes"));
  app.use(require("celebrate").errors());
  app.use((_error, _req, res, _next) => res.sendStatus(_error.statusCode || 500));
  let server;
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
    server = await startHttp(app);
    const base = "http://127.0.0.1:" + server.address().port;
    async function call(route, expected, options) {
      const result = await fetch(base + route, { ...options, signal: AbortSignal.timeout(10000) });
      check(result.status === expected, "Isolated application response mismatch");
      return result;
    }
    const login = async body => {
      const response = await call("/auth/signin", 200, { method: "POST", body,
        headers: { "Content-Type": "application/json" } });
      return { Authorization: "Bearer " + (await response.json()).token };
    };
    const owner = await login(ownerInput);
    const outsider = await login(outsiderInput);
    const work = "/squash/projects/" + sampleProject + "/work";
    const records = await (await call(work, 200, { headers: owner })).json();
    const sample = records.items.find(item => item.title === "Atlas recovery smoke fixture");
    const metadata = sample?.attachments.find(entry => entry.name === "atlas-smoke.txt");
    check(metadata, "Known protected sample metadata is absent");
    const attachment = work + "/" + sample.id + "/attachments/" + metadata.id;
    const allowed = await call(attachment, 200, { headers: owner });
    check(hash(Buffer.from(await allowed.arrayBuffer())) === hash(sampleBytes), "Known protected bytes mismatch");
    await call(attachment, 404, { headers: outsider });
    await call("/community/spaces", 200, { headers: owner });
    await call("/archipelago/characters", 200, { headers: owner });
  } finally {
    if (server) await stopHttp(server);
    await mongoose.disconnect();
  }
}

test("Restore the protected Crossworld Atlas copy into loopback isolation", { timeout: 7_200_000 }, async t => {
  const started = performance.now();
  check(point && age && restoreTool && identity && ownerInput && outsiderInput, "Recovery exercise configuration incomplete");
  const outer = JSON.parse(await readFile(join(point, "manifest.json"), "utf8"));
  const [inventoryPath, archivePath] = await Promise.all([
    verifyFile("inventory.age", outer.inventory),
    verifyFile("archive.age", outer.archive),
  ]);
  const expected = await inventory(inventoryPath);
  check(expected.database === "crossworld", "Recovery copy names the wrong source");
  const fixture = await startTestMongo(t, { authenticated: true });
  await restore(fixture, archivePath);
  const result = await reconcile(fixture, expected);
  await applicationSmoke(fixture);
  t.diagnostic(JSON.stringify({ start: outer.started, end: outer.ended,
    consistency: outer.consistency, elapsedMs: Math.round(performance.now() - started), ...result }));
});
