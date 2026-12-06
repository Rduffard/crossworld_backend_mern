# Squash PostgreSQL migration contract

Proposed technical decision for review under [Platform #63](https://squash.crossworldcreative.com/projects/crossworld-platform/tickets/63), [Squash #25](https://squash.crossworldcreative.com/projects/squash/tickets/25), and [Squash #81](https://squash.crossworldcreative.com/projects/squash/tickets/81). The observed Node baseline is backend `c6b439f2100a3aa4ecb4cfd7d771372275c3ed97`. Before parity qualification, record the actual Node, Squash, Lifeline and MCP revisions under comparison and update the baseline for approved product releases that have since landed. Keep the matrix here as one technical acceptance record. Squash owns application acceptance and Platform owns technical and recovery evidence.

## Architecture decision

Keep Crossworld Identity as the sole session issuer during coexistence. Use the existing central identity decision for the stable user ID, admission, active-session revocation and token audience. Preserve the current user identifier in an issuer-and-subject mapping. The observed token names that value `_id` and issues `iss=crossworld-session` and `aud=api`. Never key memberships by email, display name or a newly allocated database ID. The read proof uses a synthetic issuer/session boundary and fixture signing keys to exercise compatibility. The production validation path must demonstrate live session revocation using the existing identity authority. Confirm whether issuerless compatibility tokens still matter using the actual release date and supported consumers before they are retired.

Squash owns product authorization and Work data. An authenticated and admitted user still needs a project role for private data. Role checks use the stable identity as the key, and revocation changes subsequent authorization with the existing session. The public demonstration is an explicit synthetic snapshot with a separate anonymous response. Studio, Career, Community and Operations retain their existing authorization and module boundaries during the first Squash migration. Core source references include [`auth.js`](../src/core/middleware/auth.js), [`session.js`](../src/modules/auth/session.js) and [`access.js`](../src/modules/squash/access.js).

Target PostgreSQL tables will represent projects and membership, Work items, prerequisite edges, activity/verification, comments, evidence metadata and content, public snapshots, and idempotency receipts. Preserve external project IDs and slugs, project-local numbers and Work UUIDs. Give relationship targets project-qualified keys, preserve archived identities and ordered history, and validate graph cycles and lifecycle constraints at the transactional write boundary. Keep revisions and client-visible projections stable. `complete`, `waitingOn` and `revalidationIds` reflect the effective graph and remain distinguishable from persisted status. Concurrency and membership revocation must remain consistent across an operation. Introduce one PostgreSQL write boundary after parity and rehearsal. Keep Google Cloud as the application host through stabilization. Record hosting and measured recovery in #68 before requesting placement approval.

## Terms

| Term | Meaning in this migration |
| --- | --- |
| Stable subject | Issuer-qualified Crossworld user ID carried in the current token `_id` claim. |
| App admission | Application access checked separately from a user's membership and role in any individual project. |
| Work graph | Per-project tickets, parent and prerequisite edges, QA links and projected effective progress. |
| Public snapshot | An owner-selected, stored projection with only explicitly published demonstration data. |
| Parity | Equivalent observable outcomes, including denial, errors and history, on the same fixture and client operation. |
| Reconciliation | Counts, stable IDs, normalized row values/relationships and evidence digests compared at a specified write watermark. |
| Cutover watermark | Confirmed final source write position after stopping source writers. |
| RPO and RTO | Maximum accepted data-loss interval and recovery time, set before production acceptance and checked against measured rehearsal results. |

## Parity and recovery matrix

All entries below require recorded evidence. The disposable Workshop fixture proves its own PostgreSQL setup only.

| Area | Baseline and measurable acceptance | Evidence gate |
| --- | --- | --- |
| Identity and admission | Compare anonymous 401, expired/revoked sessions, wrong audience, admitted and unadmitted paths, role grants and revocations. Existing source checks Bearer authentication, API audience for `crossworld-session`, and an active session. Product admission follows qualified Squash #124 behavior. Compare valid active tokens across versions without changing subject or minting a second production issuer. | Platform #64/#67 and Squash #124. |
| Projects, roles and private Work | Compare Owner, `worker` (Engineering), QA, Viewer, revoked member and non-member responses. Verify 404 concealment for private project access and 403 for insufficient authorized actions. Match `_id`, slug, UUIDs and project-local numbers. Preserve direct links and old records. | Platform #64/#67; standalone Squash, Lifeline Work and MCP read fixtures. |
| Work responses and graph | Compare `GET /squash/projects/:projectId/work` and detail behavior, role, people, project/access revisions, ETag/304, no-store behavior, camel-case fields, archive/removal filtering, status, effective completion, readiness and revalidation. Preserve hierarchy, QA finding links and dependencies. Require zero unexplained fixture differences. | Platform #64/#67; revision-pinned normalized comparison. |
| Input limits and transactional writes | Match the supported create/edit/verify paths and stable 400/401/403/404/409 client behavior. Source applies limits including 50 prerequisites, 20 labels, 40 criteria, 5 MiB per evidence file, and a 10 MiB serialized Work graph/receipt guard. Compare retries, same-key conflicts, version conflicts and graph concurrency. Retain observable limits until separately approved. | Platform #69/#72. |
| Public demo | Compare anonymous discovery and snapshot reads. Verify only selected title, type, number, status, priority and selected parent number appear. Exercise the 30-item snapshot limit, 20-project discovery limit, archived project behavior, stale snapshots and return to private. Verify zero private fields and zero live private data leakage with synthetic data. | Platform #67 and Squash public acceptance. |
| Comments, activity and evidence | Compare ordered authors, timestamps and revision/evidence attribution, and authorized access boundaries. Match attachment metadata, filenames, bytes and SHA-256 from export to restore, including historical links. Require zero missing/orphaned blobs and zero digest differences. | Platform #69/#70/#72. |
| Archive and deletion | Compare reversible archive, private visibility, write denial while archived, dependency checks and preserved history. Record the approved project permanent-delete contract before implementing its writer, as described below. Verify deletion only against dummy fixtures. | Platform #63 contract decision and #69/#72 behavior evidence. |
| Import and cutover rehearsal | Record exact source revisions, source fence/watermark, PostgreSQL schema and app revisions. Match entity and relationship counts, external IDs, normalized fields, byte digests and operation receipts. Require zero unexplained differences and zero concurrent source and target writers. | Platform #69/#70/#72 and separate #73 cutover authorization. |
| Recovery before first target write | Prove encrypted off-host source recovery, restore into isolated infrastructure, compare data and evidence at the watermark, and exercise roll-forward and return to the last-good client/server revision. Record restore result and timing. | Platform #54/#62/#71/#73. |
| Recovery after target writes | Stop writes, preserve PostgreSQL export/journal and reconcile target-only changes to a tested destination or repair PostgreSQL forward. Prove the controlled procedure and log timings, last recovered write and unresolved differences. Preserve independent encrypted backups and prove restore without provider snapshots. Agree RPO/RTO and escalation thresholds before asking for cutover. | Platform #68/#71/#73/#74. |

## Project archive and permanent deletion decision

The [release runbook](squash-release.md#archived-work-and-projects) says project deletion requires a private, empty, archived project. The observed [project lifecycle handler](../src/modules/squash/projects/lifecycle.js) requires owner, archive and exact name confirmation. It transactionally removes the project, Work graph, invitations and attachments and does not enforce empty/private preconditions. Keep the archive-first behavior in the baseline. Squash product ownership must confirm which documented preconditions govern permanent deletion before its write path is qualified. Update the runbook and tests to the approved contract. Preserve both observations with the baseline revision until resolved.

## Product changes and migration differences

Squash #118–#121 and #124 are approved product work. Capture changed behavior against their qualified revisions and carry their independent outcome into the comparison. File any resulting difference as a product change only when the Squash acceptance record authorizes it. Provider-specific connection pooling, schema mapping and SQL query choices are technical implementation details. Changed public errors, permissions, IDs, traversal, concurrency or history remain parity findings unless product acceptance explicitly approves a difference.
