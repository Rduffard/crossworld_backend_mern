# Workshop API and documentation conventions

The [environment guide](README.md) launches the interactive Swagger UI at
`http://127.0.0.1:5087/swagger/` and the OpenAPI document at
`http://127.0.0.1:5087/openapi/v1.json`. These routes are available in Development
and in the loopback-only synthetic stage. Keep production runtime docs disabled
by default. An explicitly approved private docs service can use a static generated
spec with the same revision as the deployed API.

## Run one request

In Swagger, open `GET /workshop/fixture`, select **Try it out**, then **Execute**.
The same request works in Postman with method GET and no authentication, or in a
terminal with `curl http://127.0.0.1:5087/workshop/fixture`. In PowerShell use
`curl.exe` or `Invoke-RestMethod`. The response contains the integer `id` and
string `title`, with the values in the [fixture SQL](database/090-reset-fixture.sql).

ASP.NET Core matches the request to the handler in [Program.cs](Workshop.Api/Program.cs).
EF Core applies the entity mapping in [WorkshopDatabase.cs](Workshop.Api/WorkshopDatabase.cs).
Npgsql runs the query as the PostgreSQL reader. The handler returns 200 with JSON
if the row exists and 404 if it is absent. `GET /readyz` returns 503 when the stage
cannot serve the expected row. The read is repeatable. It takes no input body,
pagination, idempotency key or version check. A `POST` to the fixture path returns
405. This loopback-only endpoint uses synthetic data and needs no account.

## Document an endpoint

Keep request and response contracts beside the handler and generate OpenAPI from
declared types. Identify the consumer and acceptance ticket. Record method, path,
headers, examples, auth/admission/role rules, success status and error shapes.
State who can see any private response. Use response status and failure cases that
match observed behavior. Flag approved breaking changes and state the compatibility
period. The Workshop document name is `v1`. The existing Squash paths and behavior
are governed by the [migration contract](../docs/squash-postgresql-contract.md).

For writes, explain optimistic versions, duplicate requests and operation ID reuse
after an ambiguous result. For lists, specify stable ordering, pagination and limits
if the endpoint supports them. For both, tell reviewers which operations are safe to
retry and which need inspection before retry. Keep credentials out of OpenAPI examples,
shared Postman environments, fixtures and QA evidence. Record the source revision,
environment, role, input and observed response in ticket verification. Use the
[Squash release guide](../docs/squash-release.md) for deployment, rollback and QA, and
use the [permission matrix](../docs/squash-permissions.md) for the current project roles.
