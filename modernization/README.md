# Crossworld Platform Workshop

The Workshop runs an ASP.NET Core API against a disposable PostgreSQL database.
The API uses Entity Framework Core and Npgsql to read synthetic Squash fixtures.
This checks the language, runtime, database driver, migration and staging setup
for Platform #57–#59 and authenticated Work compatibility for Platform #64–#67.

## Start from a clean checkout

Use Docker Engine with Compose v2 and Node.js 22.17.1 for the test client. Run the
commands from `modernization/`. The Docker build uses .NET SDK 10.0.404,
ASP.NET Core runtime 10.0.15, and the committed NuGet lock. PostgreSQL uses 17.12.

```sh
docker compose -p crossworld-workshop up --build --detach --wait
node --test tests/readiness.test.mjs
curl http://127.0.0.1:5087/workshop/fixture
```

The application returns `{"id":1,"title":"Synthetic Squash fixture"}` as JSON.
`GET /readyz` checks that PostgreSQL can serve the expected fixture row. It returns
503 if the database is unavailable or the row has yet to be seeded. The HTTP test
also checks that the read endpoint rejects `POST` with 405.

For an isolated staging rehearsal, stop the local stack before using the same
loopback port. Start a different Compose project with the Staging environment.
Each Compose project has its own database volume and network.

```sh
docker compose -p crossworld-workshop down
WORKSHOP_ENVIRONMENT=Staging docker compose -p crossworld-workshop-stage up --build --detach --wait
node --test tests/readiness.test.mjs
```

In PowerShell, set `$env:WORKSHOP_ENVIRONMENT = 'Staging'` on a separate line and
then use the same Compose command without the variable prefix. The Workshop CI
workflow runs the staging commands, confirms the database reader cannot write and
checks that the application refuses to start in Production.

## Initialize and reset data

An empty PostgreSQL volume loads the scripts in `database/` in filename order.
PostgreSQL runs the scripts as `workshop_admin` in `crossworld_workshop`. The schema
scripts grant `workshop_reader` schema usage and table SELECT. The reset scripts
replace the synthetic rows in transactions. Each script asserts the expected
database and administrator before any changes.

Run the reset against the disposable staging database as needed.

```sh
docker compose -p crossworld-workshop-stage exec -T workshop-db psql -X -U workshop_admin -d crossworld_workshop -f /docker-entrypoint-initdb.d/090-reset-fixture.sql
node --test tests/readiness.test.mjs
```

Compose applies the initialization scripts only to an empty volume. Use a new
Compose project or tear down the known disposable stage with
`docker compose -p crossworld-workshop-stage down --volumes` to test clean init.
The latter removes that stage's fixture volume. Run `down` without `--volumes`
to stop the processes and retain the stage database for investigation.

## Environment and credentials

- Use only synthetic data and the synthetic accounts documented in this directory.
  Keep real connection strings, passwords, and database dumps in their authorized
  storage. They are never inputs to the Workshop.
- The API builds its connection settings from fixed Development/Staging modes.
  `loopback` uses `127.0.0.1:55432`. `compose` uses `workshop-db:5432` on the stage
  network. The database name and read-only role are fixed. A generic Workshop
  connection-string override fails startup in either local mode. The Production
  environment also fails startup.
- Compose publishes the API to loopback and keeps the database port private.
  TLS is disabled inside this disposable topology.
- The API executes reads under `workshop_reader`. Database initialization and fixture
  reset use `workshop_admin` only in the disposable stage. The CI role test attempts
  one fixture update and requires PostgreSQL to return `insufficient_privilege`.

### Hosted PostgreSQL qualification

The Neon CLI files in this directory link to the existing BLUEPRINT sandbox.
Review `neon config plan` before `neon deploy` and confirm that the plan
preserves the existing PostgreSQL branch and adds no services. The npm
development packages support the CLI configuration. The API uses EF Core
and Npgsql directly.

For the synthetic hosted stage use `Workshop__DatabaseMode=hosted` with an
Npgsql connection string in `ConnectionStrings__Workshop`. Use the sandbox's
direct database endpoint with `Database=crossworld_workshop`,
`Username=workshop_reader`, and `SSL Mode=VerifyFull`. Provide the sandbox
reader password through the process environment. Use a separate bootstrap
identity to initialize the synthetic schema and fixtures, and assign a fresh
password to the reader before connecting the API. Keep Neon environment files
local and ignored. Run `npm run build` with the pinned SDK, then exercise the
readiness and parity tests against the hosted stage.

## Native verification when Docker Engine is unavailable

Use the .NET 10.0.404 SDK, PostgreSQL 17.12 tools and Node 22.17.1. Use `initdb`
to create a new local data directory for this stage with `workshop_admin` and
SCRAM authentication. For local initialization set its password to the synthetic
value `workshop-admin-synthetic`. Start that cluster on `127.0.0.1:55432`; create
`crossworld_workshop` on that cluster. Verify that port 55432 is free before
starting, and keep the process scoped to that disposable data directory.

```sh
psql -X -h 127.0.0.1 -p 55432 -U workshop_admin -d crossworld_workshop -f database/001-workshop-schema.sql -f database/002-squash-read.sql -f database/003-squash-public.sql -f database/004-squash-evidence.sql -f database/090-reset-fixture.sql -f database/091-reset-squash-read.sql
dotnet restore Workshop.Api --locked-mode
ASPNETCORE_ENVIRONMENT=Staging dotnet run --project Workshop.Api --no-restore -- --urls http://127.0.0.1:5087
```

In PowerShell, set `$env:ASPNETCORE_ENVIRONMENT = 'Staging'` separately, then run
`dotnet run` without the variable prefix. In a second shell, run the Node test and
run `psql` with the same host, port and database, `-U workshop_reader` and
`-f tests/reader-permissions.sql`. Supply the synthetic reader password
`workshop-reader-synthetic` when prompted. Stop the API and use `pg_ctl stop -D`
with the exact disposable stage directory when finished.

## Authenticated Work compatibility proof

`GET /squash/projects/{projectId}/work` uses the central session token's issuer,
audience, subject and session ID format with a synthetic signing key. In the
proof, the SQL `session` table stands in for the central identity decision. The
first EF Core query checks session expiry, admission and project membership. The
people and Work queries run in the same repeatable-read transaction so the
membership and revisions describe the returned data. The API returns actor-scoped
ETags after authorization.

Subject IDs are issuer-qualified. Work edges and parent and QA links have
project-qualified foreign keys to the original Work UUIDs. Project-local numbers
remain unique, including the removed item's reserved number. `fields` keeps the
optional JSON API fields that this slice neither joins nor filters. The C# Work
projection uses the relational parent and prerequisite data to compute effective
progress, readiness and revalidation. A historical release under a milestone is
part of the fixture.

To compare the same fixture on both stacks, start the native stage as above. Set
`WORKSHOP_NODE_ROOT` to a clean Node backend checkout with npm dependencies
installed and Squash admission support, and set `WORKSHOP_NODE_REVISION` to its full
Git SHA. Set `WORKSHOP_PSQL` to the native `psql`
executable if it is outside `PATH`. The Node checkout's test helper starts a fresh
loopback MongoDB replica fixture. On Windows it locates the installed MongoDB
server, or use `SA_TEST_MONGOD` to specify its executable. Then run:

```sh
node --test tests/work-parity.test.mjs
```

The test copies the Postgres fixture into that MongoDB instance and compares
the full list payload, authorization errors and cache headers. It checks active
and archived project access, removed and archived Work, role and session revocation,
conditional reads and a reporting query. The reporter counts active work per type:

```sql
SELECT type, count(*) AS total
FROM workshop.work_item
WHERE project_id = '100000000000000000000001'
  AND archived_at IS NULL
  AND removed_at IS NULL
GROUP BY type;
```

The SQL query returns one bug, one milestone, one release and four tasks. In the
list query, `project_id` selects each Work row and each edge array uses the
`(project_id, item_id, kind, position)` key to preserve link order. EF Core sends
the route and session values as query parameters and maps named columns into C#
records. The staging command log shows the generated parameterized SQL.

The private detail and attachment routes share the list route's session,
admission and project membership checks. Detail uses the same graph projection
and adds ordered comments and activity. Attachment metadata is visible to readers
of the item. Bytes are read by project, item and attachment ID together. An
archived item remains readable while a removed item returns 404. The differential
test compares full detail payloads, denial status and bodies, download headers,
and raw bytes and SHA-256 for synthetic evidence.

This proof covers ordinary GET for private detail and attachments. Express also
provides weak response ETags, conditional GETs and implicit HEAD for those routes.
Those transport behaviors remain open for the .NET implementation.

The comparison also checks anonymous demo discovery and the public project read.
The public queries use stored snapshot titles, statuses, hierarchy and QA discipline.
Project archive state suppresses discovery and direct reads. The public projection
contains the selected fields only and reads only the snapshot tables and archive
state. The shared migration matrix tracks live identity, legacy tokens, browser
acceptance and the eventual write path.

## Troubleshooting

- If the API port is occupied, stop the prior Workshop project before starting
  staging. Check `docker compose -p crossworld-workshop-stage ps` and `logs` for
  database readiness or a failed restore.
- If the stage API stays at 503 after an interrupted initial setup, read the
  database logs. Test a clean initialization in a new disposable project, or
  remove only the identified fixture volume before retrying.
- Start `dotnet` from `modernization/` so it finds the pinned SDK in `global.json`.
  Keep the provider and runtime versions coordinated when updating dependencies,
  regenerate the lock file intentionally, and rerun the stage checks.

See the [Squash migration decision and acceptance matrix](../docs/squash-postgresql-contract.md)
for identity, parity and recovery requirements and the [API and documentation
guide](API.md) for Swagger, Postman and request examples. Use the [Workshop
delivery rehearsal](delivery.md) to verify a staged artifact pair and roll it back.
