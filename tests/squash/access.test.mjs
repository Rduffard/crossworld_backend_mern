import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { startHttp, stopHttp } from "../helpers/http.mjs";
import { startTestMongo } from "../support/mongo-fixture.mjs";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
process.env.JWT_SECRET = "Disposable-auth-fixture-2ff413a2255d4fdf8c4ff383e055f59a";
const { JWT_SECRET } = require("../../src/config/env");
const session = require("../../src/modules/auth/session");

test("Squash role isolation, publication, revocation and independent QA", async t => {
  const previousMode = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  t.after(() => {
    if (previousMode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousMode;
  });
  const { uri } = await startTestMongo(t);
  await mongoose.connect(uri);
  const app = express();
  app.use(require("../../src/core/middleware/cors"), express.json());
  app.use("/auth", require("../../src/modules/auth/routes"));
  app.use("/squash", require("../../src/modules/squash/routes"));
  app.use(require("celebrate").errors(), require("../../src/core/middleware/errorHandler"));
  const server = await startHttp(app);
  t.after(async () => {
    await stopHttp(server);
    await mongoose.disconnect();
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const trusted = "https://squash.crossworldcreative.com";
  async function call(path, { token, method = "GET", body, status = 200, headers = {} } = {}) {
    const multipart = body instanceof FormData;
    const response = await fetch(base + path, {
      method, headers: { ...headers, ...(token && { Authorization: "Bearer " + token }),
        ...(body && !multipart && { "Content-Type": "application/json" }) },
      body: body && !multipart ? JSON.stringify(body) : body,
    });
    assert.equal(response.status, status, method + " " + path + ": " + await response.clone().text());
    return response;
  }
  const json = async (path, options) => (await call(path, options)).json();
  const signup = name => json("/auth/signup", { method: "POST", status: 201,
    body: { name, email: name.toLowerCase() + "@example.com", password: "Disposable-fixture-password" } });
  const users = await Promise.all(["Owner", "Worker", "Reviewer", "Viewer", "Outsider"].map(signup));
  const priorAdmission = process.env.SQUASH_ADMISSION_ACCOUNT_IDS;
  t.after(() => {
    if (priorAdmission === undefined) delete process.env.SQUASH_ADMISSION_ACCOUNT_IDS;
    else process.env.SQUASH_ADMISSION_ACCOUNT_IDS = priorAdmission;
  });
  process.env.SQUASH_ADMISSION_ACCOUNT_IDS = users.map(user => user._id).join(",");
  const [owner, worker, reviewer, viewer, outsider] = users.map(user =>
    jwt.sign({ _id: user._id }, JWT_SECRET, { expiresIn: "7d" }));
  const login = (name, origin) => call("/auth/signin", { method: "POST",
    headers: origin ? { Origin: origin } : {},
    body: { email: name + "@example.com", password: "Disposable-fixture-password" } });
  const cookieLogin = await login("reviewer", trusted);
  const cookie = cookieLogin.headers.get("set-cookie").split(";")[0];
  const current = (await cookieLogin.json()).token;
  const compatibilityLogin = await login("reviewer", "https://untrusted.example");
  assert.equal(compatibilityLogin.headers.get("access-control-allow-credentials"), null);
  assert.equal(compatibilityLogin.headers.get("set-cookie"), null);
  const compatibility = (await compatibilityLogin.json()).token;
  assert.equal(cookieLogin.headers.get("access-control-allow-credentials"), "true");

  const projects = "/squash/projects";
  const createProject = (token, name) => json(projects, { token, method: "POST", body: { name,
    description: "Private context", repoFullName: "example/private" }, status: 201 });
  const project = await createProject(owner, "Private Fixture");
  const alternate = await createProject(worker, "Alternate Fixture");
  assert.equal(project.visibility, "private");
  const root = projects + "/" + project._id;
  const work = root + "/work";
  const publicUrl = root + "/public";
  const members = root + "/members";
  const grant = (email, role, token = owner, status = 200) => json(members, {
    token, method: "POST", body: { email: email + "@example.com", role }, status,
  });
  await call(root, { status: 401 });
  await call(publicUrl, { status: 404 });
  await call(work, { status: 401 });
  await call(root, { token: outsider, status: 404 });
  await call(work, { token: outsider, status: 404 });
  await grant("worker", "worker");
  await grant("reviewer", "qa");
  await grant("viewer", "viewer");
  await json(projects + "/" + alternate._id + "/members", { token: worker, method: "POST",
    body: { email: "reviewer@example.com", role: "viewer" } });
  assert.deepEqual((await json(projects, { token: reviewer })).map(entry => entry.role).sort(), ["qa", "viewer"]);
  assert.deepEqual((await json(projects, { token: worker })).map(entry => entry.role).sort(), ["owner", "worker"]);
  assert.deepEqual(await json(projects, { token: outsider }), []);
  await grant("outsider", "viewer", worker, 403);
  await grant("outsider", "owner", owner, 400);
  await call(members + "/" + users[0]._id, { token: owner, method: "DELETE", status: 409 });
  await call(root, { token: worker, method: "PATCH", body: { name: "Unauthorised" }, status: 403 });

  const item = await json(work, { token: worker, method: "POST",
    body: { title: "Assigned work", assigneeId: users[1]._id }, status: 201 });
  const itemPath = work + "/" + item.id;
  const unassigned = await json(work, { token: worker, method: "POST",
    body: { title: "Unassigned work" }, status: 201 });
  await call(itemPath, { token: outsider, status: 404 });
  await call(itemPath, { token: viewer, method: "PATCH", body: { version: item.version, status: "done" }, status: 403 });
  await call(work, { token: reviewer, method: "POST", body: { title: "Cannot create work" }, status: 403 });
  await call(work + "/" + unassigned.id, { token: worker, method: "PATCH",
    body: { version: unassigned.version, status: "in_progress" }, status: 403 });
  await call(itemPath, { token: worker, method: "PATCH", body: { version: item.version, assigneeId: users[3]._id }, status: 403 });
  await call(work, { token: owner, method: "POST",
    body: { title: "Viewer assignment", assigneeId: users[3]._id }, status: 400 });
  const original = await json(itemPath, { token: owner });
  await call(itemPath, { token: owner, method: "PATCH",
    body: { version: item.version, assigneeId: users[3]._id, title: "Should not be written" }, status: 400 });
  assert.deepEqual(await json(itemPath, { token: owner }), original);
  assert.equal((await json(work, { token: owner })).people.find(person => person.id === users[3]._id).canTakeAssignments, false);
  await json(itemPath, { token: worker, method: "PATCH",
    body: { version: item.version, status: "in_progress" } });
  const comment = { method: "POST", body: { text: "Fixture evidence" } };
  await call(itemPath + "/comments", { token: viewer, ...comment, status: 403 });
  await call(itemPath + "/comments", { token: worker, ...comment, status: 201 });
  const form = new FormData();
  form.append("file", new Blob(["private fixture bytes"]), "private.txt");
  const evidence = await json(itemPath + "/attachments", { token: worker, method: "POST", body: form, status: 201 });
  const download = itemPath + "/attachments/" + evidence.id;
  assert.equal(await (await call(download, { token: viewer })).text(), "private fixture bytes");
  await call(download, { token: outsider, status: 404 });
  await call(download, { status: 401 });

  await call(root, { token: owner, method: "PATCH", body: { repoFullName: "fixture/repository" } });
  await call(root, { token: worker, method: "PATCH", body: { repoFullName: null }, status: 403 });
  const unlinked = await json(root, { token: owner, method: "PATCH",
    body: { description: "Combined metadata update", repoFullName: "" } });
  assert.equal(unlinked.description, "Combined metadata update");
  assert.equal((await json(root, { token: owner })).repoFullName, undefined);

  const bugs = "/squash/bugs";
  const defect = await json(work, { token: reviewer, method: "POST",
    body: { title: "Private correction", type: "bug", severity: "major" }, status: 201 });
  const defectPath = work + "/" + defect.id;
  const transition = (token, status, version, fields = {}) => json(defectPath, { token, method: "PATCH",
    body: { version, status, ...fields } });
  const assigned = await json(defectPath, { token: owner, method: "PATCH",
    body: { version: defect.version, assigneeId: users[1]._id } });
  const ready = await transition(reviewer, "ready", assigned.version);
  const active = await transition(worker, "in_progress", ready.version);
  const forQA = await transition(worker, "review", active.version, {
    implementationRevision: "revision-1", implementationEvidence: "Correction and regression test",
  });
  const inQA = await transition(reviewer, "in_qa", forQA.version);
  const result = { version: inQA.version, outcome: "pass", testedRevision: "revision-1", evidence: "Reproduced and retested",
    operationId: "792c831c-27f0-49a5-8017-29fab95a5217" };
  const verification = defectPath + "/verification";
  await call(verification, { token: outsider, method: "POST", body: result, status: 404 });
  await call(verification, { token: viewer, method: "POST", body: result, status: 403 });
  const closed = await json(verification, { token: reviewer, method: "POST", body: result });
  assert.equal(closed.assigneeId, users[1]._id);
  assert.equal(closed.activity.find(entry => entry.type === "verification_recorded").method, "independent_qa");
  await call(bugs, { token: outsider, status: 404 });
  await call(bugs, { token: reviewer, status: 404 });
  assert.equal((await json(work, { token: reviewer })).items.find(item => item.id === defect.id).status, "done");
  await call(bugs + "?projectId=" + project._id, { token: outsider, status: 404 });
  await call(defectPath + "/comments", { token: reviewer, method: "POST", body: { text: "QA evidence" }, status: 201 });

  const publish = (token, body, status) => json(root + "/visibility", { token, method: "PATCH", body, status });
  await publish(worker, { visibility: "public", confirmed: true }, 403);
  await publish(owner, { visibility: "public" }, 400);
  await publish(owner, { visibility: "public", confirmed: true, publicSummary: "Published only" }, 200);
  assert.deepEqual(await json(publicUrl), { id: project._id, name: project.name, summary: "Published only" });
  const unadmitted = await signup("Unadmitted");
  const unadmittedToken = (await (await login("unadmitted")).json()).token;
  assert.ok(unadmitted._id && unadmittedToken);
  assert.equal((await json(projects, { token: unadmittedToken, status: 403 })).code, "squash_admission_required");
  await call(projects, { token: unadmittedToken, method: "POST",
    body: { name: "Unadmitted project" }, status: 403 });
  await call(work, { token: unadmittedToken, status: 403 });
  await call(download, { token: unadmittedToken, status: 403 });
  await call(projects + "/invitations/accept", { token: unadmittedToken, method: "POST", body: {}, status: 403 });
  assert.deepEqual(await json(publicUrl, { token: unadmittedToken }), await json(publicUrl));
  assert.deepEqual(await json(projects, { token: outsider }), []);
  await call(work, { status: 401 });
  await call(download, { token: outsider, status: 404 });
  await call(root, { token: outsider, method: "PATCH", body: { name: "Denied" }, status: 404 });
  await publish(owner, { visibility: "private" }, 200);
  await call(publicUrl, { status: 404 });

  await call(members + "/" + users[2]._id, { token: owner, method: "PATCH", body: { role: "viewer" } });
  await call(verification, { token: current, method: "POST", body: result, status: 403 });
  await call(members + "/" + users[2]._id, { token: owner, method: "DELETE" });
  for (const token of [reviewer, current, compatibility]) {
    await call(itemPath, { token, status: 404 });
    await call(download, { token, status: 404 });
    await call(work, { token, status: 404 });
  }
  await call(members + "/" + users[1]._id, { token: owner, method: "DELETE" });
  const latest = await json(itemPath, { token: owner });
  await call(itemPath, { token: owner, method: "PATCH", body: { version: latest.version, title: "Historical assignee preserved" } });
  const history = await json(root + "/access-history", { token: owner });
  assert.ok(history.some(change => change.from === "qa" && change.to === "viewer"));
  assert.ok(history.some(change => change.from === "viewer" && !change.to));
  assert.deepEqual(history.filter(change => change.action === "visibility").map(change => change.to), ["public", "private"]);
  await call(root + "/access-history", { token: viewer, status: 403 });

  await call("/auth/session/logout", { method: "POST", headers: { Origin: trusted, Cookie: cookie }, status: 204 });
  await call(projects, { token: current, status: 401 });
  await call("/auth/token/logout", { token: compatibility, method: "POST", status: 204 });
  await call(projects, { token: compatibility, status: 401 });
  const expired = jwt.sign({ _id: users[0]._id }, JWT_SECRET, { expiresIn: -1 });
  await call(projects, { token: expired, status: 401 });
  const expiredSession = await session.issueCompatibility({ _id: users[0]._id });
  await mongoose.model("CrossworldSession").updateOne({ _id: jwt.decode(expiredSession).sid }, { $set: { expiresAt: new Date(0) } });
  await call(projects, { token: expiredSession, status: 401 });
  await call(projects, { token: jwt.sign({ _id: users[0]._id }, JWT_SECRET), status: 401 });
  await call("/auth/users/me/password", { token: owner, method: "PATCH",
    body: { currentPassword: "Disposable-fixture-password", newPassword: "Disposable-rotated-password", confirmPassword: "Disposable-rotated-password" } });
  await call(projects, { token: owner, status: 401 });
});
