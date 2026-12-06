const { Joi } = require("celebrate");
const { access, permit, expose } = require("../access");
const transaction = require("../work/transaction");
const Project = require("./model");
const { Graph } = require("../work/model");
const { planningTypes, projectWork } = require("../work/graph");
const BadRequestError = require("../../../core/errors/bad-request-error");
const ConflictError = require("../../../core/errors/conflict-error");

const publicProjects = { visibility: "public", archivedAt: null };

async function browse(req, res) {
  const projects = await Project.find({ ...publicProjects, "publicDemo.items.0": { $exists: true } }, "name publicSummary")
    .sort({ name: 1, _id: 1 }).limit(20).lean();
  res.set("Cache-Control", "no-store").send(projects.map(project => ({
    id: String(project._id), name: project.name, summary: project.publicSummary || "",
  })));
}

async function publish(req, res) {
  const { project } = await access(req.params.projectId, req.user._id, "editProject");
  const { value, error } = Joi.object({
    itemIds: Joi.array().items(Joi.string().guid({version:"uuidv4"})).unique().max(30).required(),
    confirmed: Joi.boolean().valid(true).required(),
  }).required().validate(req.body);
  if (error) throw new BadRequestError(error.message);
  const output = await transaction({ project, user: req.user }, async (session, current, role) => {
    permit(role, "editProject");
    if (current.visibility !== "public") throw new ConflictError("Publish the project in Visibility before sharing demonstration items.");
    const graph = await Graph.findById(current._id, "items").session(session).lean();
    const all = projectWork(graph?.items || []).items;
    const ids = new Set(value.itemIds);
    const selected = all.filter(item => ids.has(item.id) && !item.archivedAt && !item.removedAt)
      .map(item => [item.id, item]);
    if (selected.length !== ids.size) throw new BadRequestError("Choose active demonstration items from this project.");
    const byId = new Map(selected);
    const items = selected.map(([, item]) => {
      const parent = byId.get(item.parentId);
      return { number: item.number, title: item.title, type: item.type,
        status: item.complete ? "done" : item.status, priority: item.priority, parentNumber: parent?.number || null,
        ...(item.discipline === "qa" && item.type !== "bug" && !planningTypes.has(item.type) && { discipline: "qa" }) };
    });
    const at = new Date();
    const field = items.length ? { $set: { publicDemo: { itemIds: value.itemIds, items, publishedAt: at } } }
      : { $unset: { publicDemo: 1 } };
    const updated = await Project.findOneAndUpdate({ _id: current._id }, {
      ...field, $inc: { accessRevision: 1 },
      $push: { accessHistory: { actor: req.user._id, action: items.length ? "demo_published" : "demo_unpublished", at } },
    }, { session, new: true }).lean();
    return expose(updated, req.user._id);
  });
  res.send(output);
}

module.exports = { browse, publish };
