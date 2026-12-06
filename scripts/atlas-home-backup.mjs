import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";

const [destination, sshTarget, mode = "daily"] = process.argv.slice(2);
if (!destination || !isAbsolute(destination) || !/^[\w.-]+@[\w.-]+$/.test(sshTarget ?? "") ||
    !["daily", "checkpoint"].includes(mode)) {
  console.error("Usage: node atlas-home-backup.mjs <absolute protected directory> <user@host> [daily|checkpoint]");
  process.exit(2);
}

const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "atlas-capture.sh");
const started = new Date().toISOString();
const stamp = started.replace(/[:.]/g, "-");
const dailyFolder = join(destination, "daily");
const outputFolder = mode === "daily" ? dailyFolder : join(destination, "checkpoints");
const artifacts = ["inventory.age", "archive.age", "manifest.json"];
const pending = join(outputFolder, ".pending-" + randomUUID());
const published = join(outputFolder, stamp);
const lockPath = join(destination, "backup.lock");
const ageHeader = Buffer.from("age-encryption.org/v1\n");
let phase = "initialize";

async function atomicStatus(content, name = "last-attempt.json") {
  const temp = join(destination, ".status-" + randomUUID() + ".json");
  try {
    await writeFile(temp, JSON.stringify(content) + "\n", { flag: "wx" });
    await rename(temp, join(destination, name));
  } finally {
    await unlink(temp).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
}

async function capture(script, mode, output) {
  const ssh = spawn(process.platform === "win32" ? "ssh.exe" : "ssh", [
    "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3",
    sshTarget, "bash", "-s", "--", mode,
  ], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const timer = setTimeout(() => ssh.kill(), 60 * 60 * 1000);
  try {
    const completion = new Promise((resolve, reject) => {
      ssh.once("error", reject);
      ssh.once("close", status => status === 0 ? resolve() : reject(new Error("SSH capture failed")));
    });
    const send = pipeline([script], ssh.stdin);
    const receive = pipeline(ssh.stdout, createWriteStream(output, { flags: "wx" }));
    await Promise.all([completion, send, receive]);
  } finally {
    clearTimeout(timer);
    if (ssh.exitCode === null) ssh.kill();
  }

  const file = await open(output);
  try {
    const header = Buffer.alloc(ageHeader.length);
    await file.read(header, 0, header.length, 0);
    if (!header.equals(ageHeader)) throw new Error("Unexpected archive format");
    const { size } = await file.stat();
    if (size < 200) throw new Error("Truncated encrypted output");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(output)) hash.update(chunk);
    return { bytes: size, sha256: hash.digest("hex") };
  } finally {
    await file.close();
  }
}

async function removeCopy(folder) {
  for (const name of artifacts) {
    await unlink(join(folder, name)).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
  await rmdir(folder).catch(error => { if (error.code !== "ENOENT") throw error; });
}

async function keepSevenDays() {
  const copies = (await readdir(dailyFolder, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}T(?:\d{2}-){3}\d{3}Z$/.test(entry.name))
    .map(entry => entry.name).sort().reverse();
  const days = new Set();
  for (const copy of copies) {
    const day = copy.slice(0, 10);
    if (days.has(day) || days.size === 7) {
      await removeCopy(join(dailyFolder, copy));
    } else {
      days.add(day);
    }
  }
}

let lock;
let captured = false;
try {
  await mkdir(outputFolder, { recursive: true });
  lock = await open(lockPath, "wx");
  await lock.writeFile(JSON.stringify({ pid: process.pid, started }) + "\n");
  await mkdir(pending);
  const script = (await readFile(scriptPath, "utf8")).replace(/\r\n/g, "\n");
  phase = "inventory";
  const inventory = await capture(script, phase, join(pending, "inventory.age"));
  phase = "archive";
  const archive = await capture(script, phase, join(pending, "archive.age"));
  phase = "publish";
  const manifest = { started, ended: new Date().toISOString(), mode, consistency: "live-logical", inventory, archive };
  await writeFile(join(pending, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  await rename(pending, published);
  captured = true;
  phase = "retention";
  if (mode === "daily") await keepSevenDays();
  phase = "report";
  await atomicStatus({ status: "ok", ...manifest, copy: stamp });
  console.log("Crossworld Atlas backup completed at " + manifest.ended);
} catch {
  process.exitCode = 1;
  console.error("Crossworld Atlas backup failed during " + phase + ". Check the scheduled task and its protected status file.");
  const status = { status: "failed", started, ended: new Date().toISOString(), phase, copyPublished: captured };
  await atomicStatus(status, lock ? "last-attempt.json" : "last-blocked-attempt.json").catch(() => {});
} finally {
  if (lock) {
    await removeCopy(pending).catch(() => { process.exitCode = 1; });
    await lock.close();
    await unlink(lockPath);
  }
}
