# Atlas runtime credential containment

Platform [#46](https://squash.crossworldcreative.com/projects/crossworld-platform/tickets/46) tracks the shared backend's Atlas administrator credential replacement. Production rotation requires owner authorization and an Atlas database access operator and Google Cloud host operator. Keep the live credential procedure available for future changes.

The December 6, 2026 rotation started from the recovery checkpoint verified at 04:26:20 UTC. The API activated the scoped role at revision `7fb2ce8242709fee0b8e131e0a655e2e959d49af`. Hosted sign-in, admitted Squash access, protected evidence bytes, guest and outsider denial, Community, Archipelago, Socket.IO, the authorized owner client and Lifeline status passed. Atlas recorded removal of the old principal at 04:27:54 UTC in event `6b14e44a21fe6b7b78c56e93`. A fresh connection under that identity was rejected. PM2 recovery metadata and the subsequent cold start of backend `ac0187d243e892f375c9b3344efbf37e31f59732` confirmed the scoped identity remained active.

## Runtime grant

Create a new Atlas database user and restrict it to the intended cluster. Apply a custom role to the single database selected by the backend's effective `DB_URI`. Confirm the exact namespace and the connection source privately from the deployed configuration. A URI's `authSource` selects the authentication database. It does not define which application databases the user may read.

| Action | Runtime use |
| --- | --- |
| `find` | Reads, existence checks, counts and application aggregates |
| `insert`, `update`, `remove` | User, session, Squash, Community and Archipelago writes and transactional work |
| `createCollection`, `createIndex` | Mongoose model initialization and automatic index creation on startup |

Scope the actions to ordinary collections in the application database. Use no inherited role, global database grant or administrative action. Assign migration and backup permissions to their respective identities. Confirm the candidate role in Atlas configuration before changing any runtime secret. The rehearsal defines the exact action list in `tests/integration/atlas-runtime-role.test.mjs` for comparison. [Atlas custom roles](https://www.mongodb.com/docs/atlas/security-add-mongodb-roles/) · [Atlas database users](https://www.mongodb.com/docs/atlas/security-add-mongodb-users/)

## Candidate qualification

1. Run `node --test tests/integration/atlas-runtime-role.test.mjs` in a clean checkout with MongoDB Community installed. The test starts a loopback-only authenticated replica set with generated credentials. The role test covers model and index initialization, read and write transactions, sign-in, session revocation, the Lifeline backend handoff, Squash work and private evidence, the denied private-evidence read, a Community read, an unrelated database read denial and administrative read denials.
2. Repeat positive and negative checks in an isolated Atlas environment with the candidate role. Use synthetic records, TLS verification and the same Atlas version and tier where feasible. Check ordinary browser, MCP, Squash, Lifeline and affected Community clients. Use the Archipelago client workflow where it shares the runtime credential. Record the test revision, Atlas tier and version, role scope, outcomes and the reviewer.
3. Inventory every consumer, then capture the running revision, pre-change health and smoke observations, and the authorized rollback credential reference. Confirm whether PM2 inherits `DB_URI` or the backend reads its protected `.env` file. Check by inspecting variable names and service configuration with redaction. Avoid printing process environments or connection errors containing connection details. Record the available recovery point using the [backup runbook](atlas-recovery.md).

## Authorized change and rollback

1. With production approval, create the scoped credential and store it in the protected source used by the live service. Limit access to the service and authorized operators. Rehearse the configuration change and rollback using disposable values. Coordinate with deployment concurrency and any other service using the old principal.
2. Apply the new configuration atomically and restart the existing backend process so its database pool reauthenticates. Verify local and public `/healthz` plus ordinary authenticated reads and the normal client workflows. Check startup and runtime errors, then verify after a cold restart or new connection. Production smoke should use read-only checks. Keep any synthetic mutations in isolation.
3. If startup, normal traffic or authorization checks fail, restore the approved prior configuration reference and restart the same process and revision, then verify health again. If the prior credential is suspected compromised, recover using a separately generated scoped credential instead. Escalate unexpected reach or loss of service to the owner.
4. After acceptance, with explicit authorization, revoke the old principal promptly and clear stale secret references from the relevant runtime and deployment stores. Persist the live configuration through the existing PM2 recovery path. Confirm every identified consumer is working and the former principal is disabled via metadata. Record the deployed revision and relevant Atlas activity references with secret values omitted.

On the current API host, `.env` and PM2 both carry the effective database connection. `scripts/atlas-runtime-switch.cjs` stages the previous and next configuration in protected files, verifies an aborted scoped CRUD transaction and unrelated database denial, and checks the intended Git revision during restart. Run it as the existing deployment operator and serialize the change with deployments. Supply the replacement account via standard input to `prepare`, then take and verify a fresh checkpoint before `activate`. If hosted application checks fail, use `rollback` while the former principal still works. After hosted verification, use `persist`, revoke the former principal in Atlas, confirm access again and use `clean`. Keep plaintext credentials out of shell arguments, task logs and notes.
