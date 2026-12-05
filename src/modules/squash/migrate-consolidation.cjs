const assert = require("node:assert/strict");
const { readFile, writeFile } = require("node:fs/promises");
const { isDeepStrictEqual } = require("node:util");
const mongoose = require("mongoose");
const { DB_URI } = require("../../config/env");
const { parents, validateGraph } = require("./work/graph");

const retiredTypes = { epic: "objective", story: "task" };
const fields = {
  squash_work_graphs: ["revision", "items", "policy", "policyHistory", "workflowTemplates"],
  squash_projects: ["accessRevision", "publicDemo"],
};

function existingFields(document, names) {
  return Object.fromEntries(names.filter(name => Object.hasOwn(document, name)).map(name => [name, document[name]]));
}

function migratedType(type) {
  const next = Object.hasOwn(retiredTypes, type) ? retiredTypes[type] : type;
  assert.ok(Object.hasOwn(parents, next), "Migration encountered a ticket type outside the new model");
  return next;
}

function migrateItem(item) {
  const { sprintId, sprintIds, qaBugId, workflow, claim, ...ticket } = item;
  assert.ok(!sprintId && !sprintIds?.length, "Migration would remove an existing sprint membership");
  assert.ok(!qaBugId && !workflow?.defectId && !claim, "Migration encountered an active legacy work relationship");
  if (Object.hasOwn(ticket, "type") || !ticket.removedAt) ticket.type = migratedType(ticket.type);
  return ticket;
}

async function collectChanges(db, session) {
  assert.equal(await db.collection("squash_bugs").countDocuments({}, { session }), 0,
    "Independent legacy defect records require preservation before migration");
  const changes = [];
  for await (const graph of db.collection("squash_work_graphs").find({}, { session })) {
    const before = existingFields(graph, fields.squash_work_graphs);
    const items = graph.items.map(migrateItem);
    validateGraph(items, graph.items);
    if (!isDeepStrictEqual(graph.items, items) || Object.keys(before).length > 2) {
      changes.push({
        collection: "squash_work_graphs", id: graph._id, before,
        after: { revision: graph.revision + 1, items },
      });
    }
  }
  const published = db.collection("squash_projects").find({ "publicDemo.items.0": { $exists: true } }, {
    session, projection: { accessRevision: 1, publicDemo: 1 },
  });
  for await (const project of published) {
    const before = existingFields(project, fields.squash_projects);
    const items = project.publicDemo.items.map(item => ({ ...item, type: migratedType(item.type) }));
    if (isDeepStrictEqual(project.publicDemo.items, items)) continue;
    changes.push({
      collection: "squash_projects", id: project._id, before,
      after: { accessRevision: (project.accessRevision || 0) + 1, publicDemo: { ...project.publicDemo, items } },
    });
  }
  return changes;
}

async function update(db, session, change, rollback) {
  const { collection, id } = change;
  const names = fields[collection];
  const guard = names[0];
  const expected = rollback ? change.after : change.before;
  const next = rollback ? change.before : change.after;
  const store = db.collection(collection);
  const document = await store.findOne({ _id: id }, { session });
  assert.ok(document, "A document required for migration or rollback is missing");
  const current = existingFields(document, names);
  if (isDeepStrictEqual(current, next)) return;
  assert.deepEqual(current, expected, "Stored state changed since the migration snapshot");
  const result = await store.updateOne(
    { _id: id, [guard]: Object.hasOwn(expected, guard) ? expected[guard] : { $exists: false } },
    { $set: next, $unset: Object.fromEntries(names.filter(name => !Object.hasOwn(next, name)).map(name => [name, ""])) },
    { session },
  );
  assert.equal(result.modifiedCount, 1, "Document revision changed during migration");
}

async function run() {
  const [mode, backupPath, ...rest] = process.argv.slice(2);
  assert.ok(!rest.length && (mode === undefined || ["--apply", "--rollback"].includes(mode) && backupPath),
    "Usage: node migrate-consolidation.cjs [--apply backup-path | --rollback backup-path]");
  await mongoose.connect(DB_URI);
  const db = mongoose.connection.db;
  const session = await mongoose.startSession();
  const { EJSON } = mongoose.mongo.BSON;
  let snapshot;
  try {
    if (mode === "--rollback") {
      snapshot = EJSON.parse(await readFile(backupPath, "utf8"));
      assert.ok(snapshot.version === 1 && snapshot.database === db.databaseName && Array.isArray(snapshot.changes),
        "The backup does not belong to this migration and database");
      assert.ok(snapshot.changes.every(change => Object.hasOwn(fields, change.collection)), "Unexpected collection in backup");
    }
    await session.withTransaction(async () => {
      if (mode !== "--rollback") {
        const changes = await collectChanges(db, session);
        const current = { version: 1, database: db.databaseName, changes };
        if (snapshot) assert.deepEqual(current, snapshot, "Migration inputs changed during retry");
        else if (mode === "--apply" && changes.length) {
          await writeFile(backupPath, EJSON.stringify(current), { flag: "wx", mode: 0o600, flush: true });
        }
        snapshot = current;
      }
      if (mode) {
        for (const change of snapshot.changes) await update(db, session, change, mode === "--rollback");
      }
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
    const graphs = snapshot.changes.filter(change => change.collection === "squash_work_graphs").length;
    console.log(JSON.stringify({ mode: mode || "inspect", graphs, publicDemos: snapshot.changes.length - graphs }));
  } finally {
    await session.endSession();
  }
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
