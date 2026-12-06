const router = require("express").Router();

const { squashAuth: auth } = require("../admission");
const {
  validateCreateProject,
  validateProjectIdParam,
  validateUpdateProject,
  validateProjectSlugParam,
  validateSlugQuery,
} = require("./validators");

const {
  getProjects,
  createProject,
  getProjectById,
  updateProject,
  getProjectBySlug,
  getSlugAvailability,
} = require("./controller");


const { updateArchive, deleteArchivedProject } = require("./lifecycle");
router.patch("/:projectId/archive", auth, updateArchive);
router.delete("/:projectId", auth, deleteArchivedProject);

const invitations = require("./invitations");
router.post("/invitations/accept", auth, invitations.accept);
router.get("/:projectId/invitations", auth, invitations.list);
router.post("/:projectId/invitations", auth, invitations.issue);
router.delete("/:projectId/invitations/:invitationId", auth, invitations.cancel);

const demo = require("./demo");
router.get("/demos", demo.browse);
router.patch("/:projectId/demo", auth, demo.publish);

const membership = require("./membership");
router.get("/:projectId/public", validateProjectIdParam, membership.publicProject);
router.get("/:projectId/members", auth, membership.listMembers);
router.post("/:projectId/members", auth, (req, res) => membership.addMember(req, res));
router.patch("/:projectId/members/:memberId", auth, membership.editMember);
router.delete("/:projectId/members/:memberId", auth, membership.editMember);
router.get("/:projectId/access-history", auth, membership.history);
router.patch("/:projectId/visibility", auth, membership.visibility);

router.get("/", auth, getProjects);
router.post("/", auth, validateCreateProject, createProject);
router.get("/slug-availability", auth, validateSlugQuery, getSlugAvailability);
router.get("/by-slug/:slug", auth, validateProjectSlugParam, getProjectBySlug);

router.get("/:projectId", auth, validateProjectIdParam, getProjectById);

router.patch(
  "/:projectId",
  auth,
  validateProjectIdParam,
  validateUpdateProject,
  updateProject
);

module.exports = router;
