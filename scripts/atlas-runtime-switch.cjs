/* Run as the existing deployment operator on the API host. */
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFileSync, spawnSync } = require("node:child_process");

const root = path.join(process.env.HOME, "crossworld_backend");
const staging = path.join(process.env.HOME, ".config", "crossworld-recovery");
const live = path.join(root, ".env");
let phase = "initialize";
const previous = path.join(staging, "runtime.previous.env");
const next = path.join(staging, "runtime.next.env");
const dotenv = require(path.join(root, "node_modules", "dotenv"));
const { MongoClient } = require(path.join(root, "node_modules", "mongodb"));
const service = "crossworld_backend";
const read = file => fs.readFileSync(file, "utf8");
const uri = content => dotenv.parse(content).DB_URI;

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function running() {
  const processes = JSON.parse(execFileSync("pm2", ["jlist"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  const processInfo = processes.find(entry => entry.name === service);
  requireCondition(processInfo?.pid > 1 && processInfo.pm2_env.pm_cwd === root, "Unexpected live PM2 process");
  const env = read("/proc/" + processInfo.pid + "/environ").split("\0");
  return env.find(entry => entry.startsWith("DB_URI="))?.slice(7);
}

function atomicWrite(content) {
  const temporary = live + "." + process.pid;
  try {
    fs.writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, live);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

async function localHealth(revision) {
  for (let attempt = 0; attempt < 18; attempt += 1) {
    try {
      const response = await fetch("http://127.0.0.1:3001/healthz", { signal: AbortSignal.timeout(2500) });
      if (response.ok && await response.text() === "OK" && response.headers.get("x-crossworld-revision") === revision) return;
    } catch {
      // The listener can be unavailable while PM2 starts the replacement.
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new Error("Expected local API revision did not recover");
}

async function restart(content, revision) {
  atomicWrite(content);
  const result = spawnSync("pm2", ["restart", service, "--update-env"], {
    cwd: root, stdio: "ignore", timeout: 30000,
    env: { ...process.env, NODE_ENV: "production", DB_URI: uri(content) },
  });
  requireCondition(result.status === 0, "PM2 restart failed");
  await localHealth(revision);
  requireCondition(running() === uri(content), "PM2 inherited database URI did not match the intended secret");
}

function authorizationError(error) {
  return error.code === 13 || (error.code === 8000 &&
    /not authorized|unauthorized|not allowed to do action|not allowed to execute/i.test(error.message));
}

async function probe(candidate) {
  const client = new MongoClient(candidate, { serverSelectionTimeoutMS: 12000 });
  const fixture = client.db().collection("squash_work_attachments");
  try {
    phase = "connection status";
    const permissions = await client.db().command({ connectionStatus: 1 });
    const [grant] = permissions.authInfo.authenticatedUserRoles;
    requireCondition(permissions.authInfo.authenticatedUserRoles.length === 1 && grant.role === "crossworldRuntime",
      "Candidate authenticated with an unexpected database grant");
    const session = client.startSession();
    const id = randomUUID();
    try {
      phase = "transactional insert";
      session.startTransaction();
      await fixture.insertOne({ _id: id, scope: "aborted permission check" }, { session });
      phase = "transactional update";
      await fixture.updateOne({ _id: id }, { $set: { checked: true } }, { session });
      phase = "transactional read";
      requireCondition((await fixture.findOne({ _id: id }, { session }))?.checked, "Candidate could not read updated probe");
      phase = "transactional remove";
      requireCondition((await fixture.deleteOne({ _id: id }, { session })).deletedCount === 1,
        "Candidate could not delete its probe");
    } finally {
      if (session.inTransaction()) await session.abortTransaction();
      await session.endSession();
    }
    phase = "post-transaction read";
    requireCondition(!await fixture.findOne({ _id: id }), "Aborted candidate probe persisted");
    try {
      phase = "unrelated database authorization";
      await client.db("crossworld_role_boundary").collection("scope_probe").findOne({});
      throw new Error("Candidate read an unrelated database");
    } catch (error) {
      if (!authorizationError(error)) throw error;
    }
  } finally {
    await client.close();
  }
}

async function run() {
  const [action] = process.argv.slice(2);
  const revision = read(path.join(root, "src", "release-revision.txt")).trim();
  requireCondition(/^[a-f0-9]{40}$/.test(revision), "Production revision is unavailable");
  const current = read(live);
  if (action === "prepare") {
    const active = running();
    requireCondition(!active || active === uri(current), "Running database URI differs from the protected source");
    requireCondition(!fs.existsSync(previous) && !fs.existsSync(next), "A credential change is already staged");
    const replacement = JSON.parse(read(0));
    const candidate = new URL(uri(current));
    requireCondition(candidate.pathname === "/crossworld" && replacement.username === "crossworld_runtime",
      "Unexpected database or candidate identity");
    candidate.username = replacement.username;
    candidate.password = replacement.password;
    if (!candidate.searchParams.has("authSource")) candidate.searchParams.set("authSource", "admin");
    await probe(candidate.toString());
    phase = "rollback preparation";
    const options = { flag: "wx", mode: 0o600 };
    fs.writeFileSync(previous, current, options);
    try {
      const updated = current.replace(/^DB_URI=.*$/m, "DB_URI=" + candidate.toString());
      requireCondition(uri(updated) === candidate.toString(), "Could not stage the replacement in the protected source");
      fs.writeFileSync(next, updated, options);
    } catch (error) {
      fs.rmSync(previous, { force: true });
      throw error;
    }
    console.log("Candidate connected and passed aborted scoped CRUD and unrelated database denial. Rollback staged.");
  } else if (action === "activate") {
    const rollback = read(previous);
    requireCondition(current === rollback, "Protected live configuration changed since preparation");
    await localHealth(revision);
    try {
      await restart(read(next), revision);
    } catch {
      await restart(rollback, revision);
      throw new Error("Candidate failed local activation; previous configuration was restored");
    }
    console.log("Local API accepted the candidate at " + revision);
  } else if (action === "rollback") {
    requireCondition(current === read(next), "Protected live configuration changed after activation");
    await restart(read(previous), revision);
    console.log("Previous database configuration and local API health restored.");
  } else if (action === "persist") {
    requireCondition(current === read(next) && running() === uri(current), "Candidate is not active");
    await localHealth(revision);
    execFileSync("pm2", ["save"], { cwd: root, stdio: "ignore" });
    console.log("Candidate runtime persisted in the existing PM2 recovery path.");
  } else if (action === "old-principal") {
    const old = decodeURIComponent(new URL(uri(read(previous))).username);
    requireCondition(old && old !== "crossworld_runtime" && old !== "crossworld_backup", "Previous identity is ambiguous");
    console.log(old);
  } else if (action === "clean") {
    requireCondition(current === read(next) && running() === uri(current), "Candidate is not active");
    // Saving again refreshes the PM2 rollback dump after the old user is revoked.
    execFileSync("pm2", ["save"], { cwd: root, stdio: "ignore" });
    fs.rmSync(previous);
    fs.rmSync(next);
    console.log("Protected rotation staging files cleared.");
  } else {
    throw new Error("Unknown credential change operation");
  }
}

run().catch(error => {
  // Atlas and process errors can contain private connection information.
  console.error(error.constructor === Error && !error.code ? error.message :
    "Atlas credential operation failed at " + phase + " (" + error.name + ", code " + (Number(error.code) || "unknown") + ")");
  process.exitCode = 1;
});
