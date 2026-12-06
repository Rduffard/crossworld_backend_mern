# Crossworld Platform Workshop

The Workshop runs an ASP.NET Core API against a disposable PostgreSQL database.
The API uses Entity Framework Core and Npgsql to read a synthetic Squash fixture.
This checks the language, runtime, database driver, migration and staging setup
for Platform #57–#59. The authenticated Work compatibility proof is Platform #64.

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

An empty PostgreSQL volume loads `database/001-workshop-schema.sql` followed by
`database/090-reset-fixture.sql`. PostgreSQL runs the scripts as `workshop_admin` in
`crossworld_workshop`. The first script owns the schema and grants `workshop_reader`
only schema usage and table SELECT on the Workshop data. The second script replaces
the synthetic rows in one transaction. Both scripts assert the expected database and
administrator before any changes.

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
  connection-string override fails startup. Other modes and the Production
  environment also fail startup.
- Compose publishes the API to loopback and keeps the database port private.
  TLS is disabled inside this disposable topology. Any later remote database
  qualification requires separately configured TLS and role credentials.
- The API executes reads under `workshop_reader`. Database initialization and fixture
  reset use `workshop_admin` only in the disposable stage. The CI role test attempts
  one fixture update and requires PostgreSQL to return `insufficient_privilege`.

## Native verification when Docker Engine is unavailable

Use the .NET 10.0.404 SDK, PostgreSQL 17.12 tools and Node 22.17.1. Use `initdb`
to create a new local data directory for this stage with `workshop_admin` and
SCRAM authentication. For local initialization set its password to the synthetic
value `workshop-admin-synthetic`. Start that cluster on `127.0.0.1:55432`; create
`crossworld_workshop` on that cluster. Verify that port 55432 is free before
starting, and keep the process scoped to that disposable data directory.

```sh
psql -X -h 127.0.0.1 -p 55432 -U workshop_admin -d crossworld_workshop -f database/001-workshop-schema.sql -f database/090-reset-fixture.sql
dotnet restore Workshop.Api --locked-mode
ASPNETCORE_ENVIRONMENT=Staging dotnet run --project Workshop.Api --no-restore -- --urls http://127.0.0.1:5087
```

In PowerShell, set `$env:ASPNETCORE_ENVIRONMENT = 'Staging'` separately, then run
`dotnet run` without the variable prefix. In a second shell, run the Node test and
run `psql` with the same host, port and database, `-U workshop_reader` and
`-f tests/reader-permissions.sql`. Supply the synthetic reader password
`workshop-reader-synthetic` when prompted. Stop the API and use `pg_ctl stop -D`
with the exact disposable stage directory when finished.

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
