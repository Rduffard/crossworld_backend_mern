# Crossworld Legacy — MERN

The original repositories are the source of record for the MERN implementation.
Keep their Git histories and release refs in place. The release recovery anchors
below include the JavaScript before any future TypeScript conversion.
Each original remote has the annotated recovery tag
`legacy/mern-baseline-2026-12-05` at its listed revision.

| Component | Original repository | Recovery anchor |
| --- | --- | --- |
| Shared Express, Mongoose, authentication and Squash API | [crossworld_backend](https://github.com/Rduffard/crossworld_backend) | `ac0187d243e892f375c9b3344efbf37e31f59732` |
| Squash React and JavaScript client | [squash](https://github.com/Rduffard/squash) | `a772a21cc9a3973d1a43b77704bcdf29a3b6e61c` |
| Crossworld Creative React client | [crossworld_creative](https://github.com/Rduffard/crossworld_creative) | `8b4a85969f3d65bb39216181370fd14dabefca34` |
| Archipelago React client | [archipelago](https://github.com/Rduffard/archipelago) | `9e1c44c76f00f7865bcab71258728c9148273537` |

The standalone Community frontend has a protected source snapshot at
`E:\Crossworld Recovery\Legacy Source\crossworld-community-source-2026-12-05.zip`.
SHA-256 is `86e091e5e595ef4194c2a0b093ec194292756973a1e1f5953537bc6d128799e2`.
Its authoritative Git upstream and release anchor still need confirmation.
The shared backend's Community module is in `src/modules/community`.
Lifeline and Career retain their own [Operations](https://github.com/Rduffard/crossworld_operations)
and [Career](https://github.com/Rduffard/crossworld_career) repositories and
service configuration. Existing working copies contain local changes.
Review those changes and preserve unique JavaScript before any conversion or
retirement.

## Crossworld modernized applications

The ASP.NET Core, EF Core and PostgreSQL Workshop proof resides under
`modernization/` on [platform/workshop](https://github.com/Rduffard/crossworld_backend/tree/platform/workshop),
with its active local worktree at `D:\Crossworld Development\crossworld_backend_workshop`.
The hosted read and HTTP parity checkpoint is `8db78f7db8ce8d0abe0fd3075defe2be9ca73334`.
The modernized architecture uses React and TypeScript for new client work and
ASP.NET Core, C# and PostgreSQL for the target backend. Keep the Workshop proof
on its isolated branch during BLUEPRINT. Use a dedicated modernized repository
when the target application needs its own release lifecycle. Carry the
modernization history and contracts forward while retaining the original repos.

## Independent Squash recovery

Use Node.js **22.17.1**, npm **10.9.2**, MongoDB Community **8.x**, and a
Playwright-compatible Chromium. Use separate clean checkouts of the API and
client with their recovery anchors above.

```powershell
git clone git@github.com:Rduffard/crossworld_backend.git api
git clone git@github.com:Rduffard/squash.git web
git -C api checkout --detach ac0187d243e892f375c9b3344efbf37e31f59732
git -C web checkout --detach a772a21cc9a3973d1a43b77704bcdf29a3b6e61c
npm.cmd --prefix api ci
npm.cmd --prefix web ci
npm.cmd --prefix web run build
```

Copy the [API template](legacy-api.env.example) to the API checkout's `.env`.
Generate a fresh local signing secret. Run a disposable MongoDB replica set
on loopback for manual work that uses transactions. Its primary must match the
template or the locally configured connection string. For a fresh local
directory, use these commands in separate terminals. Use a spare port and
update the template if port 27017 already belongs to another instance.

```powershell
New-Item -ItemType Directory -Force ./legacy-mongo-data
mongod --dbpath ./legacy-mongo-data --replSet legacy --bind_ip 127.0.0.1 --port 27017
```

```powershell
mongosh --host 127.0.0.1 --port 27017 --eval 'rs.initiate({_id:"legacy",members:[{_id:0,host:"127.0.0.1:27017"}]})'
```

Wait for the new replica-set member to become primary. Start the API with
`npm.cmd start` in the API checkout and check `http://127.0.0.1:3001/healthz`.
Copy the [client template](legacy-web.env.example) to the web checkout's
`.env.local` and run `npm.cmd run dev -- --host 127.0.0.1` there.

The API accepts ordinary synthetic signup and sign-in. Workflows involving
access changes and attachments should use a replica set. The backend can issue
compatibility bearer sessions to local clients. Shared cookie sessions depend
on the application origins and secure cookie settings in `src/modules/auth/session.js`.
Lifeline and Career handoff require their matching service audiences and an
authorized owner. Their production identities and outstanding operations are
outside the disposable fixture.

For an isolated integrated run, install Chromium if necessary with
`npx playwright install chromium` in the web checkout. Then set
`SQUASH_BACKEND_DIR` to the absolute API checkout path and run
`npm.cmd run test:browser` from the web checkout. This builds and serves the
client, starts a fixture-owned MongoDB replica set and Express router, and
creates synthetic users and projects. Run backend checks with
`node --test tests/auth/session.test.mjs tests/squash/access.test.mjs` in the
API checkout. See each original repository for its integration settings.

Creative, Archipelago and the standalone Community client use Vite and accept
`VITE_API_BASE_URL`. In each client use `npm.cmd ci`, `npm.cmd run build`, and
`npm.cmd run preview -- --host 127.0.0.1`; set the API URL before building a
fixture that needs it. The Community client also reads `VITE_SQUASH_URL`,
`VITE_DASHBOARD_URL`, `VITE_ARCHIPELAGO_URL` and `VITE_COMMUNITY_URL` for
cross-app links. Set local destinations when exercising those links.
For the Archipelago tests, place the API checkout next to the Archipelago
checkout with the name `crossworld_backend`. The tests use relative imports
from that sibling. Run
`node --experimental-test-isolation=none --test tests/game-foundation.test.mjs tests/creator-presentation.test.mjs`.

## Recovery data and retirement

The MongoDB recovery copies remain in the protected Home PC Atlas backup
directory. Use the [versioned Atlas recovery runbook](https://github.com/Rduffard/crossworld_backend/blob/platform/safeguard-wave1/docs/atlas-recovery.md).
Restore production-derived data only into authorized isolation. Use synthetic
records for ordinary development. Keep signing secrets, client credentials,
database dumps and recovery keys outside Git. Take a fresh consistent pre-change
recovery point before any migration that needs it.

Before retiring a corresponding service, recover it from a clean checkout.
Record exact revisions, dependency installation, builds, startup, MongoDB
connectivity, authentication, a representative product workflow and tests.
Verify external dependencies, last consumers, recovery points and rollback.
Retirement and production cutover each require the established authorization.

## Study the two implementations

| MERN reference in the API repository | Target implementation in Workshop |
| --- | --- |
| Express `src/modules/squash/work/routes.js` | ASP.NET Core `Workshop.Api/SquashRead.cs` and `SquashPublic.cs` |
| Mongoose project, work graph and attachment models under `src/modules/squash` | EF Core `WorkshopDatabase.cs` and SQL `002-squash-read.sql` through `004-squash-evidence.sql` |
| MongoDB graph queries, projections and project-scoped attachment reads | Parameterized Npgsql SQL, `WorkProjection.cs` and project-qualified joins |
| `src/core/middleware/auth.js`, `src/modules/auth/session.js` and Squash admission and role checks | Workshop JWT fixture validation and session, admission and membership queries |
| Joi request validation and work lifecycle guards | Route, claim and parameter checks plus relational constraints |
| Mongoose Work mutations and transaction-backed project lifecycle | PostgreSQL repeatable-read snapshot for the read slice. Target write transactions still require migration qualification. |
| Node integration and Playwright browser tests | `modernization/tests/work-parity.test.mjs` and the [migration contract](squash-postgresql-contract.md) |

## Verification

The four Git recovery anchors were cloned independently and passed
`git fsck --no-dangling`. Node 22.17.1 and npm 10.9.2 installed dependencies
from the checked-in lockfiles.

| Component | Verified outcome |
| --- | --- |
| Squash and the shared API | **Runnable together.** Vite build, standalone Express startup on loopback, disposable MongoDB readiness, signup, sign-in, private project creation/read and guest denial passed. Both backend test cases passed. The integrated browser suite passed on desktop and mobile Chromium, including draft recovery, account switching, public demo isolation and project lifecycle. |
| Creative | Clean checkout installed, built and rendered locally with outbound requests blocked. Full connected ecosystem workflows remain outside this exercise. |
| Archipelago | Clean checkout installed, built and rendered locally with outbound requests blocked. Fourteen representative tests passed with the expected sibling backend checkout. Full service integration remains outside this exercise. |
| Standalone Community | The protected source ZIP unpacked, installed, built and rendered locally with outbound requests blocked. Upstream provenance and authenticated integrations remain outstanding. |

The Squash exercise used a synthetic database. The earlier isolated restore
of the protected Atlas copy is recorded separately under Platform #54.
