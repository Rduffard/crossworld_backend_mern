import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { startHttp, stopHttp } from "../helpers/http.mjs";
import { startTestMongo } from "../support/mongo-fixture.mjs";

const require = createRequire(import.meta.url);

test("Squash work persists with membership, graph integrity, history and conventional QA", async t => {
  const { uri, pid } = await startTestMongo(t);
  const mongoose = require("mongoose");
  const express = require("express");
  const jwt = require("jsonwebtoken");
  const { JWT_SECRET } = require("../../src/config/env");
  const User = require("../../src/modules/users/model");
  await mongoose.connect(uri);
  const app = express();
  app.use(express.json());
  app.use("/squash", require("../../src/modules/squash/routes"));
  app.use(require("celebrate").errors(), require("../../src/core/middleware/errorHandler"));
  let server = await startHttp(app);
  t.after(async () => {
    await stopHttp(server);
    await mongoose.disconnect();
  });

  const [owner, member, outsider] = await User.create(
    ["owner", "member", "outsider"].map(name => ({ name, email: name + "@example.com", password: "test-password" })),
  );
  const auth = user => "Bearer " + jwt.sign({ _id: user._id }, JWT_SECRET);
  async function request(path, { user = owner, method = "GET", body, status = 200, raw = false, headers = {} } = {}) {
    const multipart = body instanceof FormData;
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/squash" + path, {
      method,
      headers: {
        ...headers,
        ...(user ? { Authorization: auth(user) } : {}),
        ...(body && !multipart ? { "Content-Type": "application/json" } : {}),
      },
      body: body && !multipart ? JSON.stringify(body) : body,
    });
    const responseLabel = method + " " + path + ": " + await response.clone().text();
    if (Array.isArray(status)) assert.ok(status.includes(response.status), responseLabel);
    else assert.equal(response.status, status, responseLabel);
    return raw ? response : response.json();
  }

  const project = await request("/projects", { method: "POST", body: { name: "Delivery project" }, status: 201 });
  assert.equal(project.slug, "delivery-project");
  const root = "/projects/" + project._id + "/work";
  await request(root, { user: null, status: 401 });
  await request(root, { user: outsider, status: 404 });
  await request(root + "/members", { method: "POST", body: { email: member.email } });
  assert.equal((await request("/projects", { user: member }))[0]._id, project._id);
  const add = (body, options) => request(root, { method: "POST", body, status: 201, ...options });
  const edit = (item, body, options) => request(root + "/" + item.id, {
    method: "PATCH", body: { ...body, version: item.version }, ...options,
  });

  const release = await add({ title: "First release", type: "release" });
  const milestone = await add({ title: "Foundation", type: "milestone", parentId: release.id });
  const objective = await add({ title: "Work management", type: "objective", parentId: milestone.id });
  const parentTask = await add({ title: "A shared board", type: "task", parentId: objective.id });
  const first = await add({ title: "Backend", parentId: parentTask.id, assigneeId: String(member._id) });
  const leaf = await add({ title: "Store task data", type: "subtask", parentId: first.id });
  const second = await add({
    title: "Frontend", parentId: parentTask.id, prerequisiteIds: [first.id], status: "ready",
    labels: ["delivery"], estimate: 2.5, criteria: [{ text: "Works on mobile", done: false }],
  }, { user: member });
  await edit(first, { prerequisiteIds: [second.id] }, { status: 400 });
  await edit(leaf, { prerequisiteIds: [parentTask.id] }, { status: 400 });
  assert.match((await edit(parentTask, { parentId: first.id }, { status: 400 })).message, /Circular hierarchy/);
  await edit(second, { parentId: leaf.id }, { status: 400 });
  await add({ title: "Invalid type", type: "sprint" }, { status: 400 });
  await add({ title: "Invalid type", type: "epic" }, { status: 400 });
  await add({ title: "Invalid type", type: "story" }, { status: 400 });
  await add({ title: "Invalid sprint field", sprintId: null }, { status: 400 });
  await add({ title: "Invalid defect field", qaBugId: null }, { status: 400 });
  await edit(second, { assigneeId: String(outsider._id) }, { status: 400 });
  await edit(second, { dueDate: "2026-02-30" }, { status: 400 });
  const initial = await request(root, { user: member });
  assert.equal(initial.items.find(item => item.id === second.id).readyToStart, false);
  assert.deepEqual(initial.items.find(item => item.id === second.id).waitingOn, [first.id]);
  assert.deepEqual(initial.progress, { done: 0, total: 1 });
  await edit(leaf, { status: "done" });
  await edit(leaf, { title: "Stale edit" }, { status: 409 });
  const after = await request(root, { user: member });
  assert.equal(after.items.find(item => item.id === second.id).readyToStart, true);
  assert.deepEqual(after.items.find(item => item.id === milestone.id).progress, { done: 0, total: 1 });
  assert.deepEqual(after.items.find(item => item.id === release.id).progress, { done: 0, total: 1 });

  const peerA = await add({ title: "Concurrent A" });
  const peerB = await add({ title: "Concurrent B" });
  const race = await Promise.allSettled([
    edit(peerA, { prerequisiteIds: [peerB.id] }),
    edit(peerB, { prerequisiteIds: [peerA.id] }),
  ]);
  assert.equal(race.filter(result => result.status === "fulfilled").length, 1);
  assert.match(race.find(result => result.status === "rejected").reason.message, /Circular prerequisites/);

  const bug = await add({ title: "Plan the repair", type: "bug" });
  await request(root + "/" + second.id + "/comments", { method: "POST", body: { text: "Reviewed the board" }, status: 201, user: member });
  const form = new FormData();
  form.append("file", new Blob(["reference data"]), "reference.txt");
  const file = await request(root + "/" + bug.id + "/attachments", { method: "POST", body: form, status: 201 });
  const fileUrl = root + "/" + bug.id + "/attachments/" + file.id;
  await request(fileUrl, { user: outsider, status: 404 });
  await stopHttp(server);
  await mongoose.disconnect();
  await mongoose.connect(uri);
  server = await startHttp(app);
  const download = await request(fileUrl, { user: member, raw: true });
  assert.match(download.headers.get("content-disposition"), /^attachment/);
  assert.equal(await download.text(), "reference data");
  const detail = await request(root + "/" + second.id, { user: member });
  assert.equal(detail.comments[0].text, "Reviewed the board");
  assert.deepEqual(detail.activity.map(event => event.type), ["created", "commented"]);
  await request("/bugs?projectId=" + project._id, { status: 404, raw: true });
  assert.equal((await request(root)).items.find(item => item.id === bug.id).type, "bug");

  await t.test("New releases stay at the root and existing reverse edges remain editable", async () => {
    const legacyMilestone = await add({ title: "Historical root milestone", type: "milestone" });
    const otherMilestone = await add({ title: "Another root milestone", type: "milestone" });
    const legacyRelease = await add({ title: "Historical release", type: "release" });
    const archivedRelease = await add({ title: "Archived historical release", type: "release" });
    const finishedWork = await add({ title: "Completed historical work", parentId: legacyRelease.id, status: "done" });
    const rootWork = await add({ title: "Work directly in a root milestone", parentId: otherMilestone.id });
    assert.equal(rootWork.parentId, otherMilestone.id);

    await add({ title: "Invalid new release", type: "release", parentId: legacyMilestone.id }, { status: 400 });
    await edit(release, { parentId: legacyMilestone.id }, { status: 400 });
    const { Graph } = require("../../src/modules/squash/work/model");
    await Graph.updateOne({ _id: project._id, "items.id": legacyRelease.id },
      { $set: { "items.$.parentId": legacyMilestone.id } });
    await Graph.updateOne({ _id: project._id, "items.id": archivedRelease.id },
      { $set: { "items.$.parentId": otherMilestone.id, "items.$.archivedAt": new Date().toISOString() } });

    const detail = item => request(root + "/" + item.id);
    assert.deepEqual((await detail(legacyMilestone)).progress, { done: 1, total: 1 });
    await edit(legacyMilestone, { parentId: legacyRelease.id }, { status: 400 });
    await edit(legacyRelease, { parentId: otherMilestone.id }, { status: 400 });
    const revised = await edit(legacyRelease, { parentId: legacyMilestone.id, description: "Preserved release history" });
    assert.equal(revised.parentId, legacyMilestone.id);
    assert.equal((await detail(finishedWork)).complete, true);
    assert.deepEqual((await detail(revised)).activity.map(event => event.type), ["created", "updated"]);

    const detached = await edit(revised, { parentId: null });
    await edit(detached, { parentId: legacyMilestone.id }, { status: 400 });
    assert.equal((await detail(detached)).parentId, null);
    assert.deepEqual((await detail(detached)).progress, { done: 1, total: 1 });
    const repairedMilestone = await edit(legacyMilestone, { parentId: detached.id });
    assert.equal(repairedMilestone.parentId, detached.id);
    assert.deepEqual((await detail(detached)).progress, { done: 1, total: 1 });
    const restoredArchive = await request(root + "/" + archivedRelease.id + "/archive", {
      method: "PATCH", body: { version: archivedRelease.version, archived: false },
    });
    assert.equal(restoredArchive.parentId, otherMilestone.id);
    assert.equal(restoredArchive.archivedAt, null);
  });

  await t.test("B01 rejects Done while a prerequisite is incomplete", async () => {
    const prerequisite = await add({ title: "Unfinished prerequisite" });
    const dependent = await add({ title: "Blocked dependent", prerequisiteIds: [prerequisite.id] });
    const rejected = await edit(dependent, { status: "done" }, { status: 409 });
    assert.match(rejected.message, /Unfinished prerequisite/);
    await add({ title: "Blocked initial Done", status: "done", prerequisiteIds: [prerequisite.id] }, { status: 409 });
    assert.equal((await request(root + "/" + dependent.id)).status, "backlog");
    const completed = await edit(prerequisite, { status: "done" });
    const done = await edit(dependent, { status: "done" });
    const downstream = await add({ title: "Downstream", status: "done", prerequisiteIds: [done.id] });
    const reopened = await edit(completed, { status: "backlog" });
    const detail = id => request(root + "/" + id);
    const historical = await detail(done.id);
    assert.equal(historical.status, "done");
    assert.equal(historical.complete, false);
    assert.deepEqual(historical.revalidationIds, [prerequisite.id]);
    assert.deepEqual((await detail(downstream.id)).revalidationIds, [dependent.id]);
    await edit(historical, { revalidate: true }, { status: 409 });
    await edit(reopened, { status: "done" });
    assert.equal((await detail(done.id)).complete, false);
    await edit(historical, { revalidate: true });
    const verified = await detail(done.id);
    assert.equal(verified.complete, true);
    assert.deepEqual(verified.activity.map(entry => entry.type), ["created", "updated", "revalidation_required", "revalidated"]);
    assert.equal((await detail(downstream.id)).complete, false);
    await edit(await detail(downstream.id), { revalidate: true });
    assert.equal((await detail(downstream.id)).complete, true);
  });

  await t.test("Starts validate the proposed graph and rollback rejected edits", async () => {
    const gate = await add({ title: "Start gate" });
    const parent = await add({ title: "Gated work", type: "objective", parentId: milestone.id, prerequisiteIds: [gate.id] });
    const before = await request(root);
    await add({ title: "Direct blocked start", status: "in_progress", prerequisiteIds: [gate.id] }, { status: 409 });
    await add({ title: "Inherited blocked start", parentId: parent.id, status: "in_progress" }, { status: 409 });
    assert.equal((await request(root)).revision, before.revision);
    const ready = await add({ title: "Ready start", status: "ready" });
    const snapshot = await request(root + "/" + ready.id);
    await edit(ready, { status: "in_progress", prerequisiteIds: [gate.id] }, { status: 409 });
    await edit(ready, { status: "in_progress", parentId: parent.id }, { status: 409 });
    assert.deepEqual(await request(root + "/" + ready.id), snapshot);
    const blocked = await edit(ready, { prerequisiteIds: [gate.id] });
    const started = await edit(blocked, { status: "in_progress", prerequisiteIds: [] });
    assert.equal(started.status, "in_progress");
    assert.deepEqual(started.prerequisiteIds, []);
  });

  await t.test("B01 rolls up inherited prerequisites through nested Tasks and Objectives", async () => {
    const gate = await add({ title: "Inherited gate" });
    const container = await add({ title: "Release scope", type: "release", prerequisiteIds: [gate.id] });
    const nested = await add({ title: "Parent task", parentId: container.id });
    const task = await add({ title: "Nested task", parentId: nested.id });
    const empty = await add({ title: "Empty planning", type: "objective", parentId: container.id });
    await edit(task, { status: "done" }, { status: 409 });
    await edit(gate, { status: "done" });
    await edit(task, { status: "done" });
    const detail = id => request(root + "/" + id);
    assert.equal((await detail(empty.id)).complete, false);
    assert.deepEqual((await detail(empty.id)).progress, { done: 0, total: 0 });
    assert.equal((await detail(container.id)).complete, true);
    assert.deepEqual((await detail(container.id)).progress, { done: 1, total: 1 });

    const { Graph } = require("../../src/modules/squash/work/model");
    const history = await add({ title: "Legacy Done with blocked dependency", prerequisiteIds: [peerA.id] });
    await Graph.updateOne({ _id: project._id, "items.id": history.id }, { $set: { "items.$.status": "done" } });
    const legacy = await detail(history.id);
    assert.equal(legacy.status, "done");
    assert.deepEqual(legacy.revalidationIds, [peerA.id]);
    assert.equal(legacy.complete, false);
    assert.equal(legacy.activity.length, 1);
  });

  await t.test("B02 concurrent replay creates only one ticket", async () => {
    const operation = { headers: { "Idempotency-Key": randomUUID() } };
    const payload = { title: "Retry the same operation" };
    const [first, second] = await Promise.all([add(payload, operation), add(payload, operation)]);
    assert.equal(first.id, second.id);
    assert.equal((await request(root)).items.filter(item => item.title === payload.title).length, 1);
    await stopHttp(server);
    await mongoose.disconnect();
    await mongoose.connect(uri);
    server = await startHttp(app);
    assert.equal((await add(payload, operation)).id, first.id);
    await promisify(execFile)(process.execPath, [fileURLToPath(new URL("./restart-probe.mjs", import.meta.url))], {
      timeout: 60000,
      windowsHide: true,
      env: { ...process.env, SQUASH_REPLAY_FIXTURE: JSON.stringify({
        uri, pid, root, actorId: String(owner._id), key: operation.headers["Idempotency-Key"], payload, itemId: first.id,
      }) },
    });
    await add({ title: "Conflicting payload" }, { ...operation, status: 409 });
    assert.notEqual((await add(payload, { headers: { "Idempotency-Key": randomUUID() } })).id, first.id);
    assert.notEqual((await add(payload, { ...operation, user: member })).id, first.id);
    await add(payload, { ...operation, user: outsider, status: 404 });
    const other = await request("/projects", { method: "POST", body: { name: "Isolation project" }, status: 201 });
    const isolated = await request("/projects/" + other._id + "/work", {
      ...operation, method: "POST", body: payload, status: 201,
    });
    assert.notEqual(isolated.id, first.id);

    const failed = { headers: { "Idempotency-Key": randomUUID() } };
    await add({ title: "Failed first", parentId: randomUUID() }, { ...failed, status: 400 });
    assert.equal((await add({ title: "Retry after failed validation" }, failed)).title, "Retry after failed validation");

    const { Graph } = require("../../src/modules/squash/work/model");
    const graph = await Graph.findById(project._id).lean();
    const saved = graph.createOperations.find(entry => entry.itemId === first.id);
    assert.equal(saved.expiresAt - Date.parse(first.createdAt), 168 * 60 * 60 * 1000);
    assert.equal((await add(payload, operation)).id, first.id);
    // Age only the synthetic receipt. Advancing the process clock also expires
    // MongoDB driver sessions and can make the replay fail before it is checked.
    const expired = await Graph.updateOne(
      { _id: project._id, "createOperations.itemId": first.id },
      { $set: { "createOperations.$.expiresAt": Date.now() } },
    );
    assert.equal(expired.modifiedCount, 1);
    assert.notEqual((await add(payload, operation)).id, first.id);
    assert.equal((await request(root + "/" + first.id)).id, first.id);
  });
  await t.test("Engineering, testing and failed retests use ordinary tickets and one bug", async () => {
    const project = await request("/projects", { method: "POST", body: { name: "Conventional SDLC fixture" }, status: 201 });
    const work = "/projects/" + project._id + "/work";
    const addWork = (body, options) => request(work, { method: "POST", status: 201, body, ...options });
    const detail = item => request(work + "/" + item.id);
    const patch = (item, body, options) => request(work + "/" + item.id, {
      method: "PATCH", body: { ...body, version: item.version }, ...options,
    });
    const release = await addWork({ title: "Lifecycle release", type: "release" });
    const parentTask = await addWork({ title: "Export delivery", parentId: release.id });
    const engineering = await addWork({ title: "Implement export", priority: "high", discipline: "engineering", parentId: parentTask.id, status: "ready" });
    const testing = await addWork({ title: "Test export", discipline: "qa", parentId: parentTask.id, status: "ready",
      prerequisiteIds: [engineering.id] });
    assert.equal((await detail(testing)).readyToStart, false);
    await patch(testing, { status: "in_progress" }, { status: 409 });
    const implemented = await patch(await patch(engineering, { status: "in_progress" }), { status: "done" });
    assert.equal((await detail(testing)).readyToStart, true);
    const activeTesting = await patch(testing, { status: "in_progress" });
    const bug = await addWork({ title: "Export drops commas", type: "bug", testingTaskId: testing.id, parentId: parentTask.id,
      reproduction: "Export a label containing commas", expected: "Commas remain", actual: "Commas are lost", severity: "major" });
    const completed = await patch(activeTesting, { status: "done" });
    const testingHistory = await detail(completed);
    assert.equal(testingHistory.complete, true);
    assert.equal((await detail(release)).complete, false);
    await patch(bug, { status: "done" }, { status: 409 });
    const correct = async (item, revision) => patch(await patch(item, { status: "in_progress" }), {
      status: "review", implementationRevision: revision, implementationEvidence: "Updated the export test and parser",
    });
    const verify = (item, testedRevision, outcome, options) => request(work + "/" + item.id + "/verification", {
      method: "POST", body: { version: item.version, testedRevision, outcome, evidence: "Ran export regression",
        operationId: randomUUID() }, ...options,
    });
    const inQA = await patch(await correct(await patch(bug, { status: "ready" }), "r1"), { status: "in_qa" });
    await verify(inQA, "wrong", "pass", { status: 409 });
    await verify(inQA, "r1", "pass", { user: outsider, status: 404 });
    const failed = await verify(inQA, "r1", "fail");
    assert.equal(failed.id, bug.id);
    assert.equal(failed.status, "ready");
    assert.equal((await request(work)).items.length, 5);
    assert.deepEqual(await detail(completed), testingHistory);
    const retest = await patch(await correct(failed, "r2"), { status: "in_qa" });
    const closed = await verify(retest, "r2", "pass");
    assert.equal(closed.status, "done");
    assert.deepEqual(closed.activity.filter(entry => entry.type === "verification_recorded")
      .map(entry => [entry.outcome, entry.testedRevision, entry.method, entry.actorId]),
    [["fail", "r1", "self_verification", String(owner._id)], ["pass", "r2", "self_verification", String(owner._id)]]);
    assert.equal((await detail(parentTask)).complete, true);
    assert.deepEqual((await detail(release)).progress, { done: 1, total: 1 });
    await patch(implemented, { status: "ready" });
    assert.equal((await detail(completed)).complete, false);
    assert.deepEqual((await detail(release)).progress, { done: 0, total: 1 });
  });

  await t.test("Lifecycle actions preserve evidence, links, and ticket identity", async () => {
    const project = await request("/projects", { method: "POST", body: { name: "Lifecycle fixture" }, status: 201 });
    const base = "/projects/" + project._id;
    const work = base + "/work";
    const create = body => request(work, { method: "POST", body, status: 201 });
    const archive = (item, archived, options) => request(work + "/" + item.id + "/archive", {
      method: "PATCH", body: { version: item.version, archived }, ...options,
    });
    await request(base + "/members", { method: "POST", body: { email: member.email, role: "worker" } });
    const parent = await create({ title: "Parent" });
    const source = await create({
      title: "Source", parentId: parent.id, description: "Copy this requirement",
      assigneeId: String(member._id), criteria: [{ text: "Check this", done: true }],
    });
    await archive(source, true, { user: member, status: 403 });
    await archive(source, true, { user: outsider, status: 404 });
    await archive(parent, true, { status: 409 });
    const cloneOperation = { operationId: randomUUID() };
    const clone = () => request(work + "/" + source.id + "/clone", { method: "POST", body: cloneOperation, status: 201 });
    const copied = await clone();
    assert.equal((await clone()).id, copied.id);
    assert.deepEqual(copied.criteria, [{ text: "Check this", done: false }]);
    assert.equal(copied.parentId, null);
    assert.equal(copied.assigneeId, null);
    const form = new FormData();
    form.append("file", new Blob(["evidence"]), "evidence.txt");
    const attachment = await request(work + "/" + source.id + "/attachments", { method: "POST", body: form, status: 201 });
    const archived = await archive(source, true);
    assert.ok(archived.archivedAt);
    assert.equal(await (await request(work + "/" + source.id + "/attachments/" + attachment.id, { raw: true })).text(), "evidence");
    await request(work + "/" + source.id + "/comments", { method: "POST", body: { text: "Forbidden while archived" }, status: 409 });
    await request(work + "/" + source.id, { method: "DELETE", body: { version: archived.version, confirmNumber: source.number }, status: 409 });
    assert.equal((await archive(archived, false)).archivedAt, null);
    const historical = await create({ title: "Historical Done", status: "done" });
    const archivedHistory = await archive(historical, true);
    await request(work + "/" + historical.id, {
      method: "DELETE", body: { version: archivedHistory.version, confirmNumber: historical.number }, status: 409,
    });
    const draft = await create({ title: "Disposable draft" });
    const inactive = await archive(draft, true);
    await request(work + "/" + draft.id, {
      method: "DELETE", body: { version: inactive.version, confirmNumber: draft.number }, status: 204, raw: true,
    });
    await request(work + "/" + draft.id, { status: 404 });
    assert.ok((await create({ title: "Next item" })).number > draft.number);
    await request(base + "/archive", { method: "PATCH", body: { archived: true } });
    await request(work, { user: member });
    await request(work, { method: "POST", body: { title: "Blocked write" }, status: 409 });
    await request(work, { method: "POST", body: { title: "Blocked defect", type: "bug" }, status: 409 });
    await request(base, { method: "DELETE", body: { confirmName: "Wrong project name", confirmPermanentDeletion: true }, status: 400 });
    await request(base + "/archive", { method: "PATCH", body: { archived: false } });
    await create({ title: "Restored project write" });

    await request(base, { method: "DELETE", body: { confirmName: project.name, confirmPermanentDeletion: true }, status: 409 });
  });

  await t.test("Project slugs identify authorized destinations and deletion purges project-owned data", async () => {
    const bySlug = slug => "/projects/by-slug/" + slug;
    const availability = (slug, projectId, options) => request("/projects/slug-availability?slug=" + slug +
      (projectId ? "&projectId=" + projectId : ""), options);
    const create = (name, slug, options) => request("/projects", {
      method: "POST", body: { name, slug, icon: "rocket", color: "#7766bb" }, status: 201, ...options,
    });
    const slug = "project-custom-123";
    await availability(slug, null, { user: null, status: 401 });
    assert.deepEqual(await availability(slug), { available: true });
    await create("Invalid slug fixture", "Space slug", { status: 400 });
    const responses = await Promise.all([
      create("Concurrent fixture one", slug, { raw: true, status: [201, 409] }),
      create("Concurrent fixture two", slug, { user: outsider, raw: true, status: [201, 409] }),
    ]);
    assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);

    const project = await create("Disposable with work", "disposable-with-work");
    const base = "/projects/" + project._id;
    const archive = archived => request(base + "/archive", { method: "PATCH", body: { archived } });
    const remove = (confirmName, options) => request(base, {
      method: "DELETE", body: { confirmName, confirmPermanentDeletion: true }, ...options,
    });
    assert.equal(project.icon, "rocket");
    assert.equal(project.color, "#7766bb");
    assert.equal((await request(bySlug(project.slug)))._id, project._id);
    await request(bySlug(project.slug), { user: null, status: 401 });
    await request(bySlug(project.slug), { user: outsider, status: 404 });
    await availability(project.slug, project._id, { user: outsider, status: 404 });
    assert.deepEqual(await availability(project.slug), { available: false });
    assert.deepEqual(await availability(project.slug, project._id), { available: true });
    await request(base + "/members", { method: "POST", body: { email: member.email, role: "worker" } });
    await request(base, { user: member, method: "PATCH", body: { slug: "forbidden-change" }, status: 403 });
    const item = await request(base + "/work", { method: "POST", body: { title: "Disposable ticket" }, status: 201 });
    const form = new FormData();
    form.append("file", new Blob(["disposable attachment"]), "blob.txt");
    await request(base + "/work/" + item.id + "/attachments", { method: "POST", body: form, status: 201 });
    const invite = await request(base + "/invitations", {
      method: "POST", body: { email: outsider.email, role: "viewer" }, status: 201,
    });
    const changedSlug = "edited-disposable";
    await request(base, {
      method: "PATCH", body: { name: "Renamed disposable", description: "Disposable scope", slug, icon: "star" }, status: 409,
    });
    const updated = await request(base, {
      method: "PATCH", body: { name: "Renamed disposable", description: "Disposable scope", slug: changedSlug, icon: "star" },
    });
    assert.equal(updated.description, "Disposable scope");
    assert.equal(updated.icon, "star");
    assert.equal(updated.slug, changedSlug);
    assert.equal(updated._id, project._id);
    await request(bySlug(project.slug), { status: 404 });
    assert.equal((await request(bySlug(changedSlug), { user: member })).role, "worker");
    assert.equal((await request(base + "/work/" + item.id, { user: member })).number, item.number);
    await remove(updated.name, { status: 409 });
    assert.ok((await archive(true)).archivedAt);
    assert.ok((await request(bySlug(changedSlug))).archivedAt);
    await create("Slug remains reserved while archived", changedSlug, { status: 409 });
    assert.equal((await archive(false)).archivedAt, undefined);
    await archive(true);
    await remove(updated.name, { user: member, status: 403 });
    await remove("incorrect name", { status: 400 });
    await request(base, { method: "DELETE", body: { confirmName: updated.name }, status: 400 });
    assert.equal((await request(base + "/work/" + item.id)).number, item.number);
    await remove(updated.name, { status: 204, raw: true });
    await request(base, { status: 404 });
    await request(bySlug(changedSlug), { status: 404 });
    await request("/projects/invitations/accept", { method: "POST", body: { token: invite.token }, user: outsider, status: 404 });
    assert.deepEqual(await availability(changedSlug), { available: true });
    const { Graph, Attachment } = require("../../src/modules/squash/work/model");
    const Invitation = require("../../src/modules/squash/projects/invitation-model");
    assert.equal(await Graph.exists({ _id: project._id }), null);
    assert.equal(await Attachment.exists({ projectId: project._id }), null);
    assert.equal(await Invitation.exists({ projectId: project._id }), null);
  });

  await t.test("Invite acceptance and ticket evidence honor project boundaries", async () => {
    const project = await request("/projects", { method: "POST", body: { name: "Onboarding fixture" }, status: 201 });
    const base = "/projects/" + project._id;
    const invite = (email, role = "worker") => request(base + "/invitations", {
      method: "POST", body: { email, role }, status: 201,
    });
    const accept = (token, user, status = 200) => request("/projects/invitations/accept", {
      method: "POST", body: { token }, user, status,
    });
    const first = await invite("future-member@example.com");
    assert.match(first.token, /^[a-f0-9]{64}$/);
    const pending = await request(base + "/invitations");
    assert.equal(pending[0].state, "pending");
    assert.equal(pending[0].token, undefined);
    await request(base + "/invitations", { user: outsider, status: 404 });
    await accept(first.token, outsider, 404);
    const fresh = await User.create({ name: "Future member", email: "future-member@example.com", password: "test-password" });
    await request(base + "/work", { user: fresh, status: 404 });
    assert.ok((await request("/projects", { user: fresh })).every(entry => entry._id !== project._id));
    const accepted = await Promise.all([accept(first.token, fresh), accept(first.token, fresh)]);
    assert.ok(accepted.every(entry => entry._id === project._id && entry.role === "worker"));
    await request(base + "/work", { user: fresh });

    const cancelled = await invite(outsider.email, "qa");
    await request(base + "/invitations/" + cancelled.invitation.id, { method: "DELETE" });
    await accept(cancelled.token, outsider, 404);
    const expired = await invite(outsider.email, "viewer");
    const Invitation = require("../../src/modules/squash/projects/invitation-model");
    await Invitation.updateOne({ _id: expired.invitation.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await accept(expired.token, outsider, 404);
    await request(base + "/invitations", { user: fresh, method: "POST", body: { email: member.email, role: "qa" }, status: 403 });

    const ticket = await request(base + "/work", { method: "POST", body: { title: "QA evidence fixture", type: "bug" }, status: 201 });
    const form = new FormData();
    form.append("file", new Blob(["exact evidence bytes"]), "evidence.txt");
    const uploads = base + "/work/" + ticket.id + "/attachments";
    const attachment = await request(uploads, { method: "POST", body: form, status: 201 });
    const download = uploads + "/" + attachment.id;
    assert.equal(await (await request(download, { user: fresh, raw: true })).text(), "exact evidence bytes");
    await request(download, { user: outsider, status: 404 });
    await request(base + "/members/" + fresh._id, { method: "DELETE" });
    await accept(first.token, fresh, 404);
    await request(download, { user: fresh, status: 404 });
  });

  await t.test("Public demonstration publishes only explicitly selected snapshot fields", async () => {
    const project = await request("/projects", { method: "POST", body: { name: "Public demo fixture" }, status: 201 });
    const base = "/projects/" + project._id;
    const work = base + "/work";
    const create = body => request(work, { method: "POST", body, status: 201 });
    const release = await create({ title: "Showcase release", type: "release" });
    const milestone = await create({ title: "Showcase milestone", type: "milestone", parentId: release.id });
    const showcase = await create({
      title: "Showcase work", description: "PRIVATE DESCRIPTION", assigneeId: String(owner._id), status: "ready",
      parentId: milestone.id, discipline: "qa",
    });
    const privateItem = await create({ title: "Unselected private work" });
    await request(base + "/members", { method: "POST", body: { email: member.email } });
    const publish = (itemIds, options = {}) => request(base + "/demo", {
      method: "PATCH", body: { itemIds, confirmed: true }, ...options,
    });
    await publish([showcase.id], { status: 409 });
    await publish([showcase.id], { user: member, status: 403 });
    await request(base + "/public", { user: null, status: 404 });
    await request(base + "/visibility", { method: "PATCH", body: {
      visibility: "public", confirmed: true, publicSummary: "Information selected for demonstration",
    } });
    const foreign = await add({ title: "Private foreign project work" });
    await publish([foreign.id], { status: 400 });
    await request(base + "/demo", {
      method: "PATCH", body: { confirmed: false, itemIds: [showcase.id] }, status: 400,
    });
    const selected = [release.id, milestone.id, showcase.id];
    const saved = await publish(selected);
    assert.deepEqual(saved.demoItemIds, selected);
    const publicRecord = await request(base + "/public", { user: null });
    assert.deepEqual(publicRecord.demo, [{
      number: release.number, title: release.title, type: "release", status: "backlog",
      priority: "medium", parentNumber: null,
    }, {
      number: milestone.number, title: milestone.title, type: "milestone", status: "backlog",
      priority: "medium", parentNumber: release.number,
    }, {
      number: showcase.number, title: showcase.title, type: "task", status: "ready",
      priority: "medium", parentNumber: milestone.number, discipline: "qa",
    }]);
    assert.ok(!JSON.stringify(publicRecord).includes(privateItem.title));
    assert.ok(!JSON.stringify(publicRecord).includes("PRIVATE DESCRIPTION"));
    assert.ok((await request("/projects/demos", { user: null })).some(entry => entry.id === project._id));
    await request(work, { user: null, status: 401 });
    await request(work + "/" + showcase.id, {
      method: "PATCH", body: { version: showcase.version, title: "Unpublished edit" },
    });
    assert.equal((await request(base + "/public", { user: null })).demo.find(item => item.number === showcase.number).title, "Showcase work");
    await request(base + "/visibility", { method: "PATCH", body: { visibility: "private" } });
    await request(base + "/public", { user: null, status: 404 });
    assert.ok((await request("/projects/demos", { user: null })).every(entry => entry.id !== project._id));
    await request(base + "/visibility", { method: "PATCH", body: { visibility: "public", confirmed: true } });
    assert.equal((await request(base + "/public", { user: null })).demo, undefined);
  });

});
