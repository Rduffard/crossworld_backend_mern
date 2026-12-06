# Squash identity and authorization

Squash grants roles per project. A person may own one project, work on another,
review a third and view a fourth. Platform administration, including the
Crossworld platform owner's Career and Operations launch permissions, confers
no Squash project role. New projects have a single owning account. Ownership
transfer and co-ownership are outside Wave 2.

## Role and endpoint matrix

All paths below are relative to /squash, and P means /projects/:projectId.
A valid token without membership receives the same 404 as an absent resource
on protected direct project paths. Unauthenticated protected requests receive
401. An authenticated member with an insufficient role receives 403.

| Method and path | Owner | Worker | QA reviewer | Viewer | No project role |
| --- | --- | --- | --- | --- | --- |
| GET /projects | Own or member projects only | Same | Same | Same | Own or member projects only |
| POST /projects | Any admitted signed-in account can become owner of a new private project | Same | Same | Same | Same, if admitted |
| GET P | Read | Read | Read | Read | Denied |
| PATCH P | Configure project | Denied | Denied | Denied | Denied |
| GET P/public | Public projection if published | Same | Same | Same | Same, including anonymous |
| PATCH P/visibility | Set visibility and explicitly confirm publication | Denied | Denied | Denied | Denied |
| GET P/members and P/access-history | Read role management and audit | Denied | Denied | Denied | Denied |
| POST P/members | Add or update an existing account's role by email | Denied | Denied | Denied | Denied |
| PATCH and DELETE P/members/:memberId | Change or revoke a non-owner role | Denied | Denied | Denied | Denied |
| POST P/work/members | Compatibility grant of worker, preserving any existing role | Denied | Denied | Denied | Denied |
| GET P/work and P/work/:id | Read work, rollups, and ticket discussions/history | Read | Read | Read | Denied |
| POST P/work | Create tickets and planning containers | Create actionable work for self or unassigned | Create bugs and testing tasks for self or unassigned | Denied | Denied |
| PATCH P/work/:id | Edit, assign, plan, and revalidate | Edit or revalidate assigned actionable work | Edit assigned testing tasks and triage bugs | Denied | Denied |
| POST P/work/:id/comments and P/work/:id/attachments | Comment and submit evidence | Same | Same | Denied | Denied |
| GET P/work/:id/attachments/:attachmentId | Download managed evidence | Same | Same | Same | Denied |
| GET /bugs, with optional project filter | Only accessible projects | Same | Same | Same | Empty list or 404 for explicit project |
| POST P/work/:id/verification | Record bug or testing results | Denied | Record bug or assigned testing results | Denied | Denied |

Workers cannot change assignees, discipline, type, hierarchy,
prerequisites or planned dates on existing work. QA and owners record bug
validation. Recorded implementation determines self-verification or
independent QA attribution. Membership changes preserve historical assignees.
Viewers are excluded from new actionable assignments. Assignments retained
after a role change remain visible for an owner to resolve.

## Publication and existing records

Missing visibility means private. The owner must explicitly confirm public
publication and can switch back to private immediately. The public projection
contains the project identifier, name and owner-written public summary. It
does not reuse the private description or include discovery, work, statistics,
people, repository metadata, discussions, or evidence. Public responses use
no-store. Protected lookups always require project membership, regardless
of publication.

Existing owner and member fields are preserved. A member without an
explicit role is a worker. This is a read-time mapping and requires no
bulk migration. Membership and visibility changes use revision checks and
write audit entries in the same project update. Removing membership denies
subsequent protected requests, including attachment URLs, even when the
account's session is valid. Historical assignee references stay intact.
An in-flight request already authorized before revocation can finish.
Previously downloaded copies and independently hosted legacy comment URLs
are governed by their copies or external host.

## Shared tokens and release

Production refuses to start with an absent, known weak, or insufficient
signing secret. Activation checks configuration before stopping the live
runtime. Keep existing strong signing material and provision changes
through the existing secure deployment configuration.

Trusted browser clients use a seven-day host-only Secure HttpOnly session
cookie and ten-minute API tokens. A new sign-in on the compatibility path
still returns a bearer in the existing response shape. Its bearer and
server-side session last up to seven days with no cookie. Token logout
revokes that session. Shared cookie logout revokes the central session, its
API tokens and its Career or Operations grants. Password changes revoke
sessions and invalidate earlier issuerless tokens for production HTTP.
API auth checks expiry directly as well as stored session expiry, independent
of MongoDB's periodic TTL cleanup. Cookie credentials are accepted across
origins only for the exact configured Crossworld browser origins. Other
origins retain bearer-through-Authorization compatibility.

Previously issued issuerless production API tokens may run to their
original expiry, at most seven days. They require a live account, remain
subject to project authorization, and can be invalidated by password
change. They lack individual session logout. The Crossworld identity
maintainer owns retiring this verifier branch after the legacy seven-day
window and consumer verification. Shared Central, Career and Operations
session audiences and supported launch contracts remain in place.

Follow the Squash release validation runbook for deployment and rollback.
Exercise roles and publication with disposable records. Keep public checks
of existing production private projects read-only.
