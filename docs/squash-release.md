# Squash release validation

## Repeatable checks

- In the backend checkout, install the locked dependencies and run
  `npm test -- tests/squash/work.test.mjs`. The full backend pipeline runs
  this suite in its own MongoDB test slot.
- In the Squash checkout, install locked dependencies, install Chromium
  with `npx playwright install chromium`, and run `npm run test:browser`.
  The default sibling checkout is `../crossworld_backend`. Set
  `SQUASH_BACKEND_DIR` to use another checkout. Both suites launch a
  verified loopback MongoDB replica set with a disposable database.
- With MongoDB Database Tools on PATH, run
  `node tests/squash/restore-drill.mjs` from the backend checkout. Alternatively
  set `SQUASH_MONGO_TOOLS` to their executable directory. The drill starts two
  distinct fixture processes, dumps the source database, remaps the namespace
  during restore and compares BSON records and attachment bytes at the target.

## Completion

An actionable ticket is complete when its status, prerequisites and child
work allow it. Project, release, milestone and objective rollups count the first
actionable ticket on a branch once. Each parent shows its own child progress.
Empty planning scopes contribute
zero units. A linked bug records a QA finding and follows its own lifecycle.
Use explicit prerequisites for required sequencing or gating. Cycles are
rejected. Existing revalidation events are retained.

A blocked new Done transition returns 409 with prerequisite names. Reopening
a prerequisite leaves dependent historical Done records and evidence intact,
flags them through the dependency chain and removes them from verified
completion. Completing a prerequisite again leaves revalidation pending.
Revalidate writes a history event after prerequisite checks succeed. The
Work Tree and Kanban distinguish verified completion from historical Done.
Existing stored statuses and history are preserved. Older inconsistent
Done records can be surfaced by reads and flagged during subsequent normal
graph writes, without a bulk migration.

When creating In Progress work or entering In Progress or In QA, the API
checks prerequisites against the proposed graph, including new direct or
inherited edges. A rejected start leaves the ticket and project graph unchanged.

## Ticket creation

Send a UUIDv4 in `Idempotency-Key` to the work creation endpoint. The
authenticated actor, project and create endpoint scope the key. The graph
compare-and-swap persists the ticket and its operation record together.
Replays return 201 and the original ticket identity. Conflicting normalized
payloads return 409. New intentions use fresh keys. Legacy calls without
the header remain supported, with one creation per successful call.

A successful creation retains its identity for 168 hours from its stored
creation timestamp. At the boundary it becomes eligible for reuse as a
new operation. Expired records are ignored and pruned on the next graph
write. Tickets survive expiry. The browser stores an unresolved operation
with its original payload in session storage for the actor and project,
recovers it when opening New item after reload, and stops offering a safe
replay after the known window has elapsed.

## Deploy and rollback

Before activating a backend with restricted Squash admission, configure
`SQUASH_ADMISSION_ACCOUNT_IDS` in the existing runtime environment with the
owner-approved comma-separated Crossworld account IDs. In production, an
absent or empty list denies authenticated Squash access. Confirm the owner,
existing collaborators and permitted integration accounts against the list
before activation. Deployment validates the list format before stopping the
existing runtime. Test admission and denial, project membership, shared
sign-in, and logged-out demo access on the candidate before production use.
The configuration applies to the Squash API. It does not change shared account
registration or other applications.

1. Release the backend via its main-branch CI and Deploy Backend workflows.
   Match the successful run SHA to the `X-Crossworld-Revision` header on
   the public `/healthz` response and confirm HTTP 200.
2. Release the frontend via Deploy Squash on main. The workflow records
   the frontend SHA and tested backend SHA in `/release.json`.
   Match the manifest to the validated pair and verify the hosted deep link
   and authenticated read-only Work access.
3. Backend activation automatically restores the prior runtime when health
   or finalization fails. For an already finalized release, use a reviewed
   forward revert through the existing backend CI. Revert the frontend
   first if the backend must lose API support for pending creation or
   revalidation. A frontend revert must use the existing Deploy Squash
   workflow. While the backend is rolled back, legacy creation remains
   available, but retry protection requires the idempotent backend.
4. Code rollback leaves MongoDB data in place. Use the disposable drill to
   verify backup recovery mechanics. Production data recovery requires a
   separate operational decision and a verified recovery point.

## Engineering and QA

Engineering work and testing tasks use the same ticket endpoints. Set
`discipline` to `engineering` or `qa` and add prerequisites as needed. Bug links
use `testingTaskId` to identify the testing task where QA found the issue.

Bug status keys are `backlog`, `ready`, `in_progress`, `review`, `in_qa` and
`done`. They represent Open / Triage, Ready for Dev, In Development, Ready
for QA, In QA and Closed. Deferral and rejection require a reason. The PATCH
that moves a bug to Ready for QA includes `implementationRevision` and
`implementationEvidence`. The ticket records the evidence in its activity.
POST `/:id/verification` with `version`, `operationId` (UUIDv4),
`testedRevision`, `evidence` and `outcome`. A pass closes the bug. A fail
returns it to Ready for Dev. QA testing tasks can record verification with
no status change. Retry an ambiguous submission with the same payload and
operation ID.

### Disposable verification

Use one disposable project and four admitted Crossworld accounts. The owner
first exercises the solo workflow, then assigns Engineering to the Worker and
testing to the QA reviewer. The Viewer checks read access and write denial.
Use a fifth registered account outside the admission list, plus an anonymous
browser context, to check authenticated denial and public demo access. Check
project isolation separately by using an admitted account with no membership
in a private fixture project.

Use ordinary project membership to grant roles. For a hosted candidate, the
owner approves the account IDs for admission and grants the disposable project
roles. Run acceptance in a separate reviewer session against the exact
candidate revisions. Record the actor, environment, tested revision, outcomes
and evidence on the ordinary tickets.

### Historical records

The Squash roadmap's #1, Phase 1 Baseline Audit, records the audit dated
December 3, 2026. Its source documents and evidence directory are referenced
on #1. It has no delivery units. FOUNDATION #2 and WORKSPACE #3 retain their
original tickets, evidence and acceptance comments. Their completion comes
from their effective delivery rollups.

## Canonical ticket cutover

The existing backend activation runs the consolidation once when it replaces
the conventional Squash backend. It stops the old writer first, captures a
private EJSON recovery snapshot, and applies the changes in one MongoDB
transaction. The snapshot stays in `~/.squash-migration-backups`. The release
maps Epic records to Objective and Story records to Task, updates published
demo snapshots, and removes obsolete sprint, defect-link and policy fields.
Ticket identifiers, parent relationships, evidence, activity history and
operation receipts stay intact.

For inspection, run `node src/modules/squash/migrate-consolidation.cjs`
from the runtime directory. `--apply /private/path/before.ejson` creates a
new recovery file before making changes. `--rollback /private/path/before.ejson`
restores the previous fields after checking for intervening revisions. Pause
Squash writers before attempting either write operation.
## Archived work and projects

Project owners can archive and restore projects from Project Settings. A project
keeps its tickets, membership and evidence while archived, and authorized members
can read it. Public projections and mutation actions are unavailable until restore.
An authorized owner can permanently delete an archived project, including a
populated project. Project Settings warns that deletion removes the project and
its work, membership, invitations, and evidence. Confirm permanent deletion and
enter the current project name exactly. Verify deletion using a disposable fixture.

A ticket's stable link includes its project and ticket UUID. Only an owner can
archive or restore a ticket. Archive is reversible and keeps comments, evidence,
identity and history. An archived ticket is excluded from active rollups and
remains accessible by link or the Show archived filter. Resolve child, inbound
prerequisite and QA links first. Permanent deletion applies
to archived, unused draft tickets with no evidence, meaningful activity or
prerequisites. Deletion removes ticket content and reserves the old ID and number
so links cannot resolve to another ticket.

Cloning copies type, title, description, priority, labels, estimate and acceptance
criteria text to a fresh Backlog item. Uncheck every criterion. Keep the parent
only when the clone is a subtask, because subtasks require a parent. Assignment,
dates, prerequisites, QA links, comments, attachments
and verification history stay associated with their original ticket.

## Invitations and ticket evidence

An owner can create an email-bound invitation for an existing or future Crossworld
account. The token is only returned at issuance, is stored as a hash, and expires
after seven days. The link keeps the token in the browser fragment and presents an
explicit acceptance action after login or signup. Acceptance checks the recipient
email and applies the chosen project role once. Replaying an accepted or revoked
invitation cannot reinstate membership. Cancelling leaves an audit record. Project
membership and contents stay private before acceptance.

Ticket discussions and attachments use the Work API and project authorization.

## Public demonstration

Owners can publish up to 30 active Work items as a snapshot after deliberately
making a project public. Confirm the selected titles and work metadata in Public
demo settings. The public response contains the project name, summary and the
snapshot's ticket number, title, type, status, priority and selected parent
number. Assignments, criteria, private descriptions, repositories, attachments,
comments and unselected work are excluded. Work edits do not update an already
published snapshot. Republish to update it. Returning a project to private
clears its demo snapshot and removes it from discovery.

Kanban columns share a height based on the available board viewport. Each ticket
area scrolls independently while its heading and count remain visible. Mobile
uses horizontal column navigation with the existing column selector. Dragging
near the top or bottom scrolls only the current column. Opening a ticket keeps
the board and its scroll positions mounted.
