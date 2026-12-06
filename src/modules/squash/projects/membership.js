const { Joi } = require("celebrate");
const Project = require("./model");
const User = require("../../users/model");
const { access, expose, memberRoles, roleFor } = require("../access");
const BadRequestError = require("../../../core/errors/bad-request-error");
const ConflictError = require("../../../core/errors/conflict-error");
const NotFoundError = require("../../../core/errors/not-found-error");

function parse(schema, body) {
  const { error, value } = schema.required().validate(body);
  if (error) throw new BadRequestError(error.message);
  return value;
}

async function change(req, projectId, apply) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { project } = await access(projectId, req.user._id, "editProject");
    const result = apply(project);
    if (!result.update) return result.response;
    const current = project.accessRevision || 0;
    const revision = current ? { accessRevision: current }
      : { $or: [{ accessRevision: 0 }, { accessRevision: { $exists: false } }] };
    const updated = await Project.findOneAndUpdate(
      { _id: projectId, owner: req.user._id, archivedAt: null, ...revision },
      { ...result.update, $inc: { accessRevision: 1 }, $push: { accessHistory: {
        actor: req.user._id, at: new Date(), ...result.event,
      } } }, { new: true, runValidators: true },
    ).select("-accessHistory").lean();
    if (updated) return result.response || expose(updated, req.user._id);
  }
  throw new ConflictError("Project access changed. Try again.");
}

async function saveMember(req, projectId, person, role, addOnly = false, existingOnly = false) {
  return change(req, projectId, project => {
    const id = String(person._id);
    const previous = roleFor(project, id);
    if (previous === "owner") {
      if (addOnly) return { response: { id, name: person.name, role: previous } };
      throw new ConflictError("The project owner cannot be changed or removed.");
    }
    const response = { id, name: person.name, role: addOnly && previous ? previous : role };
    if (existingOnly && !previous) throw new NotFoundError("Project member not found");
    if (previous === role || (addOnly && previous)) return { response };
    return {
      response,
      update: role ? { $addToSet: { members: person._id }, $set: { ["memberRoles." + id]: role } }
        : { $pull: { members: person._id }, $unset: { ["memberRoles." + id]: "" } },
      event: { action: "membership", member: person._id, from: previous, to: role },
    };
  });
}

async function addMember(req, res, projectId = req.params.projectId, addOnly = false) {
  await access(projectId, req.user._id, "administer");
  const { email, role } = parse(Joi.object({
    email: Joi.string().trim().lowercase().email({ tlds: false }).required(),
    role: addOnly ? Joi.forbidden() : Joi.string().valid(...memberRoles).default("worker"),
  }), req.body);
  const person = await User.findOne({ email }, "name").lean();
  if (!person) throw new NotFoundError("No Crossworld account was found for this email");
  res.send(await saveMember(req, projectId, person, role || "worker", addOnly));
}

async function editMember(req, res) {
  const { projectId, memberId } = req.params;
  const { project } = await access(projectId, req.user._id, "administer");
  const id = parse(Joi.string().hex().length(24), memberId);
  if (String(project.owner) === id) throw new ConflictError("The project owner cannot be changed or removed.");
  const target = project.members.find(member => String(member) === id);
  if (!target) throw new NotFoundError("Project member not found");
  const role = req.method === "DELETE" ? null : parse(Joi.object({
    role: Joi.string().valid(...memberRoles).required(),
  }), req.body).role;
  res.send(await saveMember(req, projectId, { _id: target }, role, false, true));
}

async function listMembers(req, res) {
  const { project } = await access(req.params.projectId, req.user._id, "administer");
  const users = await User.find({ _id: { $in: [project.owner, ...project.members] } }, "name").lean();
  res.send(users.map(person => ({ id: String(person._id), name: person.name, role: roleFor(project, person._id) })));
}

async function history(req, res) {
  await access(req.params.projectId, req.user._id, "administer");
  const project = await Project.findOne({ _id: req.params.projectId, owner: req.user._id }, "accessHistory").lean();
  res.send(project?.accessHistory || []);
}

async function visibility(req, res) {
  await access(req.params.projectId, req.user._id, "administer");
  const { visibility, confirmed, publicSummary } = parse(Joi.object({
    visibility: Joi.string().valid("private", "public").required(),
    confirmed: Joi.boolean(),
    publicSummary: Joi.string().trim().max(1000).allow("").default(""),
  }), req.body);
  if (visibility === "public" && confirmed !== true) throw new BadRequestError("Confirm publication of the project name and public summary.");
  res.send(await change(req, req.params.projectId, project => ({
    update: {
      $set: { visibility, publicSummary: visibility === "public" ? publicSummary : "" },
      ...(visibility === "private" && { $unset: { publicDemo: 1 } }),
    },
    event: { action: "visibility", from: project.visibility || "private", to: visibility },
  })));
}

async function publicProject(req, res) {
  const project = await Project.findOne({ _id: req.params.projectId, visibility: "public", archivedAt: null }, "name publicSummary publicDemo.items").lean();
  if (!project) throw new NotFoundError("Project not found");
  res.set("Cache-Control", "no-store");
  const publicFields = ["number", "title", "type", "status", "priority", "parentNumber", "discipline"];
  const demo = project.publicDemo?.items?.map(item => Object.fromEntries(publicFields.map(field => [field, item[field]])));
  res.send({ id: String(project._id), name: project.name, summary: project.publicSummary || "",
    ...(demo?.length && { demo }) });
}

module.exports = { addMember, editMember, listMembers, history, visibility, publicProject };
