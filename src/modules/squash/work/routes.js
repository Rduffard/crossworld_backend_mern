const { createHash, randomUUID } = require("node:crypto");
const router = require("express").Router({ mergeParams: true });
const { Joi } = require("celebrate");
const multer = require("multer");
const { squashAuth: auth } = require("../admission");
const BadRequestError = require("../../../core/errors/bad-request-error");
const ForbiddenError = require("../../../core/errors/forbidden-error");
const ConflictError = require("../../../core/errors/conflict-error");
const NotFoundError = require("../../../core/errors/not-found-error");
const { access, permit, roleFor } = require("../access");
const { addMember } = require("../projects/membership");
const projectTransaction = require("./transaction");
const User = require("../../users/model");
const { Graph, Attachment } = require("./model");
const { parents, planningTypes, validateGraph, projectWork } = require("./graph");
const { ensureActive, registerLifecycle } = require("./lifecycle");

const objectId = Joi.string().hex().length(24).lowercase();
const itemId = Joi.string().guid({ version: "uuidv4" });
const date = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).custom((value, helpers) => {
  const parsed = new Date(value);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
    ? value : helpers.error("string.isoDate");
}).allow(null);
const bugTransitions = {
  backlog: ["ready", "deferred", "rejected"],
  ready: ["backlog", "in_progress", "deferred", "rejected"],
  in_progress: ["ready", "review", "deferred"],
  review: ["in_qa", "ready", "deferred"],
  in_qa: ["review", "ready"],
  done: ["ready"],
  deferred: ["backlog", "ready", "rejected"],
  rejected: ["backlog"],
};
const fields = {
  title: Joi.string().trim().min(2).max(140),
  description: Joi.string().trim().allow("").max(6000),
  type: Joi.string().valid(...Object.keys(parents)),
  status: Joi.string().valid("backlog", "ready", "in_progress", "review", "blocked", "done", "in_qa", "deferred", "rejected"),
  priority: Joi.string().valid("low", "medium", "high", "critical"),
  assigneeId: objectId.allow(null),
  parentId: itemId.allow(null),
  discipline: Joi.string().valid("engineering", "qa"),
  severity: Joi.string().valid("minor", "moderate", "major", "critical"),
  reproduction: Joi.string().trim().allow("").max(6000),
  expected: Joi.string().trim().allow("").max(4000),
  actual: Joi.string().trim().allow("").max(4000),
  testingTaskId: itemId.allow(null),
  implementationRevision: Joi.string().trim().min(1).max(300),
  implementationEvidence: Joi.string().trim().min(1).max(4000),
  prerequisiteIds: Joi.array().items(itemId).unique().max(50),
  labels: Joi.array().items(Joi.string().trim().min(1).max(40)).unique().max(20),
  criteria: Joi.array().items(Joi.object({
    text: Joi.string().trim().min(1).max(500).required(),
    done: Joi.boolean().required(),
  })).max(40),
  estimate: Joi.number().min(0).max(10000).allow(null),
  startDate: date,
  dueDate: date,
};
const create = Joi.object({
  ...fields,
  title: fields.title.required(),
  type: fields.type.default("task"),
  status: fields.status.default("backlog"),
  priority: fields.priority.default("medium"),
  description: fields.description.default(""),
  assigneeId: fields.assigneeId.default(null),
  parentId: fields.parentId.default(null),

  prerequisiteIds: fields.prerequisiteIds.default([]),
  labels: fields.labels.default([]),
  criteria: fields.criteria.default([]),
  estimate: fields.estimate.default(null),
  startDate: fields.startDate.default(null),
  dueDate: fields.dueDate.default(null),
});

const retentionMs = 168 * 60 * 60 * 1000;

const comment = Joi.object({ text: Joi.string().trim().min(1).max(4000).required() });
const upload = multer({ limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 } }).single("file");

function parse(schema, input) {
  const { error, value } = schema.required().validate(input);
  if (error) throw new BadRequestError(error.message);
  return value;
}

router.use(auth, async (req, res, next) => {
  const id = parse(objectId, req.params.projectId);
  const { project, role } = await access(id, req.user._id);
  if (project.archivedAt && !["GET", "HEAD"].includes(req.method)) throw new ConflictError("Restore this project before making changes.");
  req.project = project;
  req.projectRole = role;
  res.set("Cache-Control", "no-store");
  next();
});

function memberIds(project) {
  return new Set([project.owner, ...project.members].map(String).filter(id => roleFor(project, id)));
}

function validateAssignment(project, id, type) {
  if (!id) return;
  const role = roleFor(project, id);
  if (!role) throw new BadRequestError("Assignee must be a project member");
  if (role === "viewer" && !planningTypes.has(type)) {
    throw new BadRequestError("Viewers cannot be assigned actionable work");
  }
}

function findItem(items, id) {
  const item = items.find(entry => entry.id === id);
  if (!item || item.removedAt) throw new NotFoundError("Work item not found");
  return item;
}

function requireUnblockedStart(items, item) {
  if (findItem(projectWork(items).items, item.id).waitingOn.length) {
    throw new ConflictError("Complete the prerequisites before starting work.");
  }
}

function requireCompletion(items, item, revalidate = false) {
  const { items: projected } = projectWork(items);
  const target = findItem(projected, item.id);
  if (target.complete && (revalidate || !target.automaticCompletion)) return;
  const blockers = target.waitingOn.map(id => {
    const prerequisite = findItem(items, id);
    return "#" + prerequisite.number + " " + prerequisite.title;
  });
  if (blockers.length) throw new ConflictError("Outstanding prerequisites: " + blockers.join(", "));
  if (target.automaticCompletion && !revalidate) throw new ConflictError("Completion is calculated from verified child work.");
  throw new ConflictError("Completion requires verified actionable work. Use Revalidate for historical Done work.");
}

function retainRevalidation(items, previous, req) {
  const waitingBefore = new Map(previous.filter(item => item.status === "done")
    .map(item => [item.id, item.waitingOn]));
  for (;;) {
    let changed = false;
    for (const projected of projectWork(items).items) {
      if (projected.status !== "done" || !waitingBefore.has(projected.id)) continue;
      const item = findItem(items, projected.id);
      const ids = [...new Set([...(item.revalidationIds || []),
        ...waitingBefore.get(item.id), ...projected.waitingOn])];
      if (ids.length === (item.revalidationIds?.length || 0)) continue;
      const entry = event(req, "revalidation_required", { prerequisiteIds: ids });
      Object.assign(item, { revalidationIds: ids, version: item.version + 1, updatedAt: entry.at });
      item.activity.push(entry);
      changed = true;
    }
    if (!changed) return;
  }
}

async function mutate(req, apply, validate, session) {
  const project = req.project;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const previous = await Graph.findById(project._id).session(session || null).lean();
    if (!session) {
      const fresh = await access(req.project._id, req.user._id);
      if (fresh.project.archivedAt) throw new ConflictError("Restore this project before making changes.");
    }
    const items = previous?.items || [];
    const previousProjection = projectWork(items).items;
    const now = Date.now();
    const createOperations = (previous?.createOperations || []).filter(operation => operation.expiresAt > now);
    const result = await apply(items, { createOperations, now });
    if (result?.replayedTicket) return result.replayedTicket;
    if (result?.unchangedTicket) return result.unchangedTicket;
    validateGraph(items, previousProjection);
    retainRevalidation(items, previousProjection, req);
    validate?.(items, result);
    // Leave room below MongoDB's BSON ceiling for storage overhead.
    if (Buffer.byteLength(JSON.stringify({ items, createOperations })) > 10 * 1024 * 1024) {
      throw new ConflictError("This project has reached its work storage limit");
    }
    if (previous) {
      const written = await Graph.updateOne(
        { _id: project._id, revision: previous.revision },
        { $set: { items, createOperations }, $inc: { revision: 1 } }, { session },
      );
      if (written.modifiedCount) return result;
    } else {
      try {
        await Graph.create([{ _id: project._id, revision: 1, items, createOperations }], { session });
        return result;
      } catch (error) {
        if (error.code !== 11000) throw error;
      }
    }
  }
  throw new ConflictError("Another edit is in progress. Try again.");
}

async function editGraph(req, action, apply, validate) {
  return projectTransaction(req, (session, project, role) => {
    permit(role, action);
    req.project = project;
    req.projectRole = role;
    return mutate(req, apply, validate, session);
  });
}

function validateTicket(item) {
  if (item.type === "bug") {
    if (!Object.hasOwn(bugTransitions, item.status)) throw new BadRequestError("Choose a bug status.");
  } else if (["in_qa", "deferred", "rejected"].includes(item.status) ||
    ["severity", "reproduction", "expected", "actual", "testingTaskId", "implementationRevision", "implementationEvidence"]
      .some(field => item[field] != null)) {
    throw new BadRequestError("Bug fields and statuses require a bug.");
  }
}

function event(req, type, details = {}) {
  return { type, actorId: String(req.user._id), at: new Date().toISOString(), ...details };
}

registerLifecycle(router, { parse, mutate, projectTransaction, event, itemId, findItem, permit });

router.get("/", async (req, res) => {
  const graph = await Graph.findById(req.project._id).lean();
  const actorId = String(req.user._id);
  const etag = `"squash-work-v4-${actorId}-${req.project._id}-${graph?.revision || 0}-${req.project.updatedAt.getTime()}"`;
  res.vary("Authorization");
  res.set("ETag", etag);
  if (req.fresh) return res.sendStatus(304);
  const people = await User.find({ _id: { $in: [...memberIds(req.project)] } }, "name").lean();
  const projected = projectWork(graph?.items || []);
  res.send({
    ...projected, items: projected.items.filter(item => !item.removedAt),
    actorId,
    revision: graph?.revision || 0,
    accessRevision: req.project.accessRevision || 0,
    canAddMembers: req.projectRole === "owner",
    role: req.projectRole,
    people: people.map(person => ({
      id: String(person._id), name: person.name,
      canTakeAssignments: roleFor(req.project, person._id) !== "viewer",
    })),
  });
});

router.post("/", async (req, res) => {

  const input = parse(create, req.body);
  const action = req.projectRole === "qa" && (input.type === "bug" || input.discipline === "qa") ? "createDefect" : "createWork";
  permit(req.projectRole, action);
  const header = req.get("Idempotency-Key");
  const key = header === undefined ? null : parse(itemId.lowercase(), header);
  const actorId = String(req.user._id);
  // Joi normalizes fields and defaults before hashing. Sort object keys at
  // each level so semantically identical JSON object order replays safely.
  const hash = key && createHash("sha256").update(JSON.stringify(input, (_field, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(name => [name, value[name]]))
      : value)).digest("hex");
  const result = await editGraph(req, action, (items, { createOperations, now }) => {
    if (req.projectRole !== "owner" &&
        (planningTypes.has(input.type) ||
         (input.assigneeId && input.assigneeId !== actorId))) {
      throw new ForbiddenError("Workers can create actionable work assigned to themselves or left unassigned.");
    }
    const prior = key && createOperations.find(operation => operation.key === key && operation.actorId === actorId);
    if (prior) {
      if (prior.hash !== hash) throw new ConflictError("This creation operation was already used with different ticket data.");
      return { replayedTicket: findItem(items, prior.itemId) };
    }
    validateTicket(input);
    if (input.type === "bug" && (input.status !== "backlog" || input.implementationRevision || input.implementationEvidence)) {
      throw new BadRequestError("New bugs start in Open / Triage.");
    }
    validateAssignment(req.project, input.assigneeId, input.type);
    const id = randomUUID();
    const created = {
      ...event(req, "created"),
      at: new Date(now).toISOString(),
    };
    if (items.length >= 1000) throw new ConflictError("This project has reached 1,000 work items");
    const item = {
      ...input, id, version: 1, number: items.length + 1, createdAt: created.at,
      updatedAt: created.at, activity: [created], comments: [], attachments: [],
    };
    items.push(item);
    if (key) createOperations.push({ key, actorId, hash, itemId: id, expiresAt: now + retentionMs });
    return item;
  }, (items, item) => {
    if (item.status === "in_progress") requireUnblockedStart(items, item);
    if (item.status === "done") requireCompletion(items, item);
  });
  res.status(201).send(result);
});

router.post("/members", (req, res) => addMember(req, res, req.project._id, true));

router.get("/:id", async (req, res) => {
  const graph = await Graph.findById(req.project._id).lean();
  const items = graph?.items || [];
  const item = findItem(items, req.params.id);
  const projected = findItem(projectWork(items).items, req.params.id);
  res.send({ ...item, ...projected });
});

router.patch("/:id", async (req, res) => {
  const action = req.projectRole === "qa" ? "reviewDefect" : "editWork";
  permit(req.projectRole, action);
  const { version, revalidate, reason, implementationRevision, implementationEvidence, ...input } = parse(Joi.object({
    ...fields,
    reason: Joi.string().trim().min(1).max(2000),
    revalidate: Joi.boolean().valid(true),
    version: Joi.number().integer().positive().required(),
  }).min(2), req.body);
  let starting;
  let completing;
  const result = await editGraph(req, action, items => {
    const item = ensureActive(findItem(items, req.params.id));
    if (req.projectRole === "qa") {
      const editingTesting = item.type !== "bug" && item.discipline === "qa" && item.assigneeId === String(req.user._id);
      const reviewingBug = item.type === "bug" && Object.keys(input).every(key =>
        ["status", "title", "description", "severity", "priority", "reproduction", "expected", "actual", "testingTaskId"].includes(key)) &&
        !["in_progress", "review", "done"].includes(input.status);
      if (!editingTesting && !reviewingBug) throw new ForbiddenError("QA can edit assigned testing tasks and triage or review bugs.");
    }
    if (req.projectRole !== "owner" && !(req.projectRole === "qa" && item.type === "bug")) {
      const planningFields = ["type", "assigneeId", "parentId", "discipline", "prerequisiteIds", "startDate", "dueDate"];
      if (item.assigneeId !== String(req.user._id) ||
        planningTypes.has(item.type) ||
        planningFields.some(key => key in input && JSON.stringify(input[key]) !== JSON.stringify(key === "discipline" ? item[key] || "engineering" : item[key]))) {
        throw new ForbiddenError("Workers can edit assigned actionable work. Project planning and assignment require an owner.");
      }
    }
    if (version !== item.version) throw new ConflictError("This item changed. Refresh before editing it again.");
    const proposed = { ...item, ...input };
    if (proposed.assigneeId !== item.assigneeId ||
        (planningTypes.has(item.type) && !planningTypes.has(proposed.type))) {
      validateAssignment(req.project, proposed.assigneeId, proposed.type);
    }
    starting = proposed.status !== item.status && ["in_progress", "in_qa"].includes(proposed.status);
    completing = item.status !== "done" && input.status === "done";
    if (revalidate) {
      if (Object.keys(input).length || item.status !== "done" || !item.revalidationIds?.length) {
        throw new ConflictError("Only historical Done work requiring revalidation can be revalidated.");
      }
      const entry = event(req, "revalidated", { prerequisiteIds: item.revalidationIds });
      Object.assign(item, { revalidationIds: [], version: item.version + 1, updatedAt: entry.at });
      item.activity.push(entry);
      return item;
    }
    validateTicket(proposed);
    if ("type" in input && (item.type === "bug") !== (input.type === "bug")) {
      throw new ConflictError("Bug records keep their ticket type.");
    }
    if (input.status && input.status !== item.status) {
      if (item.type === "bug") {
        if (!bugTransitions[item.status]?.includes(input.status)) throw new ConflictError("That bug transition is unavailable.");
        if (["deferred", "rejected"].includes(input.status) && !reason) throw new BadRequestError("Record a reason for the triage decision.");
        if (input.status === "review" && item.status === "in_progress" &&
            !(implementationRevision && implementationEvidence)) {
          throw new BadRequestError("Record the implementation revision and evidence before QA.");
        }
        if (input.status === "in_qa") permit(req.projectRole, "reviewDefect");
      }
    }
    if ((implementationRevision || implementationEvidence) &&
        !(item.status === "in_progress" && input.status === "review")) {
      throw new ConflictError("Record implementation evidence when moving a bug to Ready for QA.");
    }
    const changes = Object.fromEntries(Object.keys(input)
      .filter(key => JSON.stringify(item[key]) !== JSON.stringify(input[key]))
      .map(key => [key, { from: item[key], to: input[key] }]));
    if (Object.keys(changes).length) {
      const entry = event(req, "updated", { changes, ...(reason && { reason }) });
      Object.assign(item, input, { version: item.version + 1, updatedAt: entry.at });
      if (input.status && input.status !== "done") delete item.revalidationIds;
      item.activity.push(entry);
      if (implementationRevision) item.activity.push(event(req, "implementation_recorded", {
        revision: implementationRevision, evidence: implementationEvidence,
      }));
    }
    return item;
  }, (items, item) => {
    if (starting) requireUnblockedStart(items, item);
    if (completing || revalidate) requireCompletion(items, item, revalidate);
  });
  res.send(result);
});

const verificationInput = Joi.object({
  version: Joi.number().integer().positive().required(),
  operationId: itemId.required(),
  testedRevision: Joi.string().trim().min(1).max(300).required(),
  evidence: Joi.string().trim().min(1).max(4000).required(),
  outcome: Joi.string().valid("pass", "fail").required(),
});

router.post("/:id/verification", async (req, res) => {
  const input = parse(verificationInput, req.body);
  const actor = String(req.user._id);
  const digest = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const result = await editGraph(req, "reviewDefect", items => {
    const item = ensureActive(findItem(items, req.params.id));
    const existing = item.activity.find(entry => entry.type === "verification_recorded" &&
      entry.actorId === actor && entry.operationId === input.operationId);
    if (existing) {
      if (existing.digest !== digest) throw new ConflictError("Verification operation already used with different evidence.");
      return { unchangedTicket: item };
    }
    if (item.version !== input.version) throw new ConflictError("This item changed. Refresh before recording verification.");
    if (item.type === "bug" && item.status !== "in_qa") throw new ConflictError("Move the bug to In QA before validating.");
    if (item.type !== "bug" && (item.discipline !== "qa" || planningTypes.has(item.type))) throw new ConflictError("Record verification on a bug or testing task.");
    if (item.type !== "bug" && req.projectRole === "qa" && item.assigneeId !== actor) {
      throw new ForbiddenError("Only the assigned QA member can verify this testing task.");
    }
    if (findItem(projectWork(items).items, item.id).waitingOn.length) throw new ConflictError("Complete prerequisites before verifying.");
    const related = [item, ...item.prerequisiteIds.map(id => findItem(items, id))];
    const implementation = item.activity.findLast(entry => entry.type === "implementation_recorded");
    if (item.type === "bug" && (!implementation || implementation.revision !== input.testedRevision)) {
      throw new ConflictError("Validate the revision recorded by Engineering.");
    }
    const implementers = related.flatMap(work => work.activity.filter(entry =>
      ["implementation_recorded", "delivered"].includes(entry.type) ||
      (work.type !== "bug" && work.discipline !== "qa" && entry.changes?.status?.to === "done")));
    const method = implementers.some(entry => entry.actorId === actor) ? "self_verification" :
      implementers.length ? "independent_qa" : "qa_review";
    const entry = event(req, "verification_recorded", { ...input, digest, method, workVersion: input.version });
    item.activity.push(entry);
    if (item.type === "bug") {
      const status = input.outcome === "pass" ? "done" : "ready";
      item.activity.push(event(req, input.outcome === "pass" ? "bug_closed" : "bug_reopened", {
        from: item.status, to: status, verificationId: input.operationId,
      }));
      item.status = status;
      delete item.revalidationIds;
    }
    Object.assign(item, { version: item.version + 1, updatedAt: entry.at });
    return item;
  }, (items, item) => {
    if (item.type === "bug" && item.status === "done" && item.activity.at(-1)?.type === "bug_closed") {
      const projected = findItem(projectWork(items).items, item.id);
      if (!projected.complete) throw new ConflictError("Complete bug prerequisites and child work before closing.");
    }
  });
  res.send(result);
});

router.post("/:id/comments", async (req, res) => {
  permit(req.projectRole, "comment");
  const { text } = parse(comment, req.body);
  const id = randomUUID();
  const entry = event(req, "commented");
  const result = await mutate(req, items => {
    const item = ensureActive(findItem(items, req.params.id));
    const record = { id, text, authorId: entry.actorId, createdAt: entry.at };
    item.comments.push(record);
    item.activity.push({ ...entry, commentId: id });
    item.updatedAt = entry.at;
    return record;
  });
  res.status(201).send(result);
});

router.post("/:id/attachments", (req, res, next) => {
  permit(req.projectRole, "evidence");
  upload(req, res, error => next(error ? new BadRequestError("Upload one file up to 5 MiB") : undefined));
}, async (req, res) => {
  if (!req.file) throw new BadRequestError("Choose a file");
  const id = randomUUID();
  const graph = await Graph.findById(req.project._id).lean();
  ensureActive(findItem(graph?.items || [], req.params.id));
  const entry = event(req, "attached");
  const record = {
    id, name: req.file.originalname.slice(0, 200), size: req.file.size,
    authorId: entry.actorId, createdAt: entry.at,
  };
  await Attachment.create({
    _id: id, projectId: req.project._id, itemId: req.params.id, content: req.file.buffer,
  });
  try {
    await mutate(req, items => {
      const item = ensureActive(findItem(items, req.params.id));
      item.attachments.push(record);
      item.activity.push({ ...entry, attachmentId: id });
      item.updatedAt = entry.at;
    });
  } catch (error) {
    await Attachment.deleteOne({ _id: id }).catch(() => {});
    throw error;
  }
  res.status(201).send(record);
});

router.get("/:id/attachments/:attachmentId", async (req, res) => {
  const graph = await Graph.findById(req.project._id).lean();
  const item = findItem(graph?.items || [], req.params.id);
  const record = item.attachments.find(entry => entry.id === req.params.attachmentId);
  if (!record) throw new NotFoundError("Attachment not found");
  const blob = await Attachment.findById(record.id);
  if (!blob) throw new NotFoundError("Attachment not found");
  res.set("X-Content-Type-Options", "nosniff");
  res.attachment(record.name).type("application/octet-stream").send(blob.content);
});

module.exports = router;
