# Squash PostgreSQL migration contract

The original JavaScript and MongoDB implementation has a separate
[Crossworld Legacy recovery record](crossworld-legacy-mern.md) with pinned
Git refs and clean-checkout instructions.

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
| Public demo | Compare anonymous discovery and snapshot reads. The Node baseline exposes the selected title, type, number, status, priority and selected parent number. The #124 candidate also includes the QA discipline for selected actionable testing tasks. Compare the public fields of the qualified release used for parity. Exercise the 30-item snapshot limit, 20-project discovery limit, archived project behavior, stale snapshots and return to private. Verify zero private fields and zero live private data leakage with synthetic data. | Platform #67 and Squash public acceptance. |
| Comments, activity and evidence | Compare ordered authors, timestamps and revision/evidence attribution, and authorized access boundaries. Match attachment metadata, filenames, bytes and SHA-256 from export to restore, including historical links. Require zero missing/orphaned blobs and zero digest differences. | Platform #69/#70/#72. |
| Archive and deletion | Compare reversible archive, private visibility, write denial while archived, dependency checks and preserved history. Verify owner-only permanent deletion of a populated archived project with explicit confirmation and the current exact name. Require atomic cleanup, no orphaned data, preserved unrelated projects, and inaccessible old links. Verify deletion against disposable fixtures. | Platform #63 contract decision and #69/#72 behavior evidence. |
| Import and cutover rehearsal | Record exact source revisions, source fence/watermark, PostgreSQL schema and app revisions. Match entity and relationship counts, external IDs, normalized fields, byte digests and operation receipts. Require zero unexplained differences and zero concurrent source and target writers. | Platform #69/#70/#72 and separate #73 cutover authorization. |
| Recovery before first target write | Prove encrypted off-host source recovery, restore into isolated infrastructure, compare data and evidence at the watermark, and exercise roll-forward and return to the last-good client/server revision. Record restore result and timing. | Platform #54/#62/#71/#73. |
| Recovery after target writes | Stop writes, preserve PostgreSQL export/journal and reconcile target-only changes to a tested destination or repair PostgreSQL forward. Prove the controlled procedure and log timings, last recovered write and unresolved differences. Preserve independent encrypted backups and prove restore without provider snapshots. Agree RPO/RTO and escalation thresholds before asking for cutover. | Platform #68/#71/#73/#74. |

## Project archive and permanent deletion decision

The approved baseline is the existing archive-first behavior in the [project lifecycle handler](../src/modules/squash/projects/lifecycle.js). An authorized owner may permanently delete a populated archived project. The [release runbook](squash-release.md#archived-work-and-projects) documents the warning, explicit confirmation, and current exact-name requirement. Archive already suppresses public discovery and reads, so stored visibility does not affect deletion eligibility.

The PostgreSQL writer must recheck ownership, archive state and the exact name within the delete transaction. Keep the current 400 response for missing or incorrect confirmation, 409 for an active project or an intervening change, and 204 for a successful delete. Preserve existing authorization and concealment responses. In the same transaction, delete project-owned memberships, invitations, Work records and relations, history, comments, receipts, evidence metadata and bytes, and the public snapshot. Preserve shared identity records and other projects. A failed transaction must leave the project and all data intact. Rehearse the wrong name, missing confirmation, non-owner, active project and successful populated archive cases using an isolated fixture with private evidence and an existing public snapshot.

## Product changes and migration differences

Squash #118–#121 and #124 are approved product work. Capture changed behavior against their qualified revisions and carry their independent outcome into the comparison. File any resulting difference as a product change only when the Squash acceptance record authorizes it. Provider-specific connection pooling, schema mapping and SQL query choices are technical implementation details. Changed public errors, permissions, IDs, traversal, concurrency or history remain parity findings unless product acceptance explicitly approves a difference.

## Isolated Work read evidence

The [Workshop API and parity test](../modernization/README.md#authenticated-work-compatibility-proof) at `07b044122942c1e67230236e55f4ecd6070909ae` matched the Node route at `7fb2ce8242709fee0b8e131e0a655e2e959d49af` against the same synthetic data. It used Node 22.17.1, MongoDB 8.2, .NET SDK 10.0.404 and PostgreSQL 17.12 on loopback. The comparison sorted only the people array, whose ordering is unspecified by the Node route. It matched the full Work list JSON, archive and removal behavior, all four project roles, 401/403/404 outcomes, live revocation within the fixture, the work revision, and cache headers on successful and denied responses. Stable project IDs, Work UUIDs, a legacy hierarchy edge, QA links, prerequisite order, readiness and revalidation were included.

A separate Codex session inspected those exact source revisions and verified the SQL and authorization boundary. Its fixture review found that the Node seed needed project-qualified edge lookups. The strengthened fixture at `8ec2f5bca9f5edbdefa5dbab6afcea2add4c2a2e` reuses UUIDs across two projects and verifies distinct ordered links without changing the C# endpoint. Both readiness tests and the parity test passed.

The standalone Squash fetch adapter `d1ce7ab`, Lifeline Work fetch adapter `ad801ae` (Squash library `305e03b`), and the MCP `squash_list_work` handler `e3ffca0` exercised the loopback .NET list route. Both fetch adapters returned the eight owner and Viewer items, denied an unadmitted user with 403, and concealed revoked membership with 404. The Lifeline dependency preserves the denial status and message. Standalone Squash also exposes the machine-readable admission code. MCP passed owner, Viewer and former-member cases with its production transport replaced by a loopback test transport. Browser acceptance and live sessions remain open.

The [anonymous snapshot read](../modernization/Workshop.Api/SquashPublic.cs) at `1eaefd770394b9a203b982e1219f86f810c61e96` matched the same Node revision on public discovery, stored titles, selected hierarchy, QA discipline, cache headers, archived and missing project denial, invalid IDs and the 20-project discovery cap. The comparator checked that a private description in the source fixture was absent from the public payload. Changing synthetic data to represent a private project suppressed the public read and preserved member Work access. Both readiness tests and the comparative test passed. Future write qualification covers publishing and unpublishing operations and the snapshot item limit.

The [private detail and attachment revision](https://github.com/Rduffard/crossworld_backend/commit/9c91b55522ca5f2c2b496a7cb59db1c1b5c3b37f) passed both readiness tests and the full synthetic comparison against Node `ac0187d243e892f375c9b3344efbf37e31f59732`. Owner, Engineering, QA and Viewer received the same item detail, ordered comments and activity, attachment metadata and downloads. Both stacks matched anonymous, unadmitted, nonmember, membership-revoked and session-revoked denials. Wrong project and item, a removed item, malformed attachment ID and missing blob returned the expected 404 bodies. Archived items and projects remained readable by authorized members. The public snapshot continued to exclude private data.

All four downloadable fixtures matched the database, HTTP response and pinned fixture bytes and SHA-256, including a zero-length file and a Unicode filename. Both stacks supplied download disposition, binary content type, correct length and `nosniff`. The PostgreSQL reader could select evidence and was denied updates. The nine-byte fixture's SHA-256 was `fdc28b11a4cd48831ea8d13f36096bc803678df35375e854aac81872b4bb0bfc`.

Independent source review confirmed the project and item boundary. The differential suite now covers weak ETags, conditional GET and HEAD for detail and attachments. Each server validates its own serialized representation. Live identity and ordinary Squash browser acceptance remain open under #67. Evidence migration and the write path retain their separate gates.

## PostgreSQL placement evidence

The Home PC rehearsal used native PostgreSQL 17.12 with 1,000 synthetic Work rows in one project. The Work reporting query grouped active rows by type under the reader role. At one, four and eight clients, `pgbench` completed 150, 600 and 1,200 requests with zero failures. Mean query latency was 0.481, 0.900 and 1.182 ms. Initial connection setup for each run took 59, 294 and 860 ms. Work table and index storage totaled 856 kB. End-to-end qualification still requires API and cross-cloud measurements, provider resume, payload transfer, private evidence and sustained concurrency.

A `pg_dump` custom archive of the small parity fixture under the reader role took 0.97 seconds and was 17,162 bytes. Restore into a separate local database and count-and-digest reconciliation of the seven fixture tables took 4.16 seconds total. These values measure the synthetic exercise only.

### Hosted sandbox qualification

The existing Neon Free sandbox now hosts a dedicated synthetic `crossworld_workshop` database. The Workshop API used standard Npgsql with verified TLS and the scoped reader role. Readiness, private detail, four allowed roles, anonymous and nonmember denial, invalid and expired tokens, attachment bytes, HEAD, and conditional GET passed against the hosted data. A headless browser read a private detail and its attachment with a synthetic session, and received 401 as a guest. The expanded local differential suite also passed against Node revision `ac0187d243e892f375c9b3344efbf37e31f59732` with per-server weak validators for details and downloads.

| Concurrent Home PC clients | Work list requests | Failures | p50 | p95 |
| --- | --- | --- | --- | --- |
| 1 | 10 | 0 | 170 ms | 305 ms |
| 4 | 40 | 0 | 170 ms | 542 ms |
| 8 | 80 | 0 | 170 ms | 232 ms |

These are short end-to-end samples from a Home PC API instance to the managed database. Five credential-free, hostname-verified PostgreSQL TLS handshakes from the existing Google Cloud host took 193, 128, 122, 126, and 122 ms. This measures connection setup, with no database authentication or queries. The current Google Cloud host is an e2-micro in us-central1-c with two visible CPUs, 955 MiB of memory and a 30 GB boot disk. A read-only spot check found 520 MiB available memory, 101 MiB in use on swap and 19 GB free. Sustained Google Cloud application workload, coexistence sizing, provider recovery, and actual cost comparison remain open. Browser evidence covers direct API navigation with synthetic identity. Ordinary Squash browser login and the live shared identity authority still require isolated qualification.

The hosted login had SELECT and no INSERT, UPDATE, DELETE or TRUNCATE grants on all 12 Workshop tables. PostgreSQL 18.7 client tools made a 26,092-byte logical dump over verified TLS in 4.061 seconds. Restore into a fresh loopback PostgreSQL 17.12 fixture and reconciliation took 0.698 seconds. All 12 table counts and digests matched. This exercises portable logical recovery. The provider's snapshot and point-in-time restore remain untested.

Neon Free remains the first managed candidate. The earlier accountless provisioning failures were superseded by the owner's existing authenticated sandbox. Measure warm and resumed paths from the intended Google Cloud workload, exercise provider recovery, and compare projected database and evidence capacity with the current free quota before accepting placement. [Neon Free limits](https://neon.com/blog/neon-free-plan-1-gb-per-project) · [Neon security FAQ](https://neon.com/faqs)
