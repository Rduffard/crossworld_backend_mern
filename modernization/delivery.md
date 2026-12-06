# Release and rollback in the Workshop stage

[Platform #60](https://squash.crossworldcreative.com/projects/crossworld-platform/tickets/60) rehearses activation and rollback against the isolated ASP.NET Core and PostgreSQL Workshop. The frontend is the synthetic Workshop delivery check. Use the [environment guide](README.md) to initialize its loopback PostgreSQL 17.12 cluster and seed the fixture. Reserve port 5087 for the staging API and stop any previous Workshop API before activation.

## Package a revision pair

Use the pinned .NET SDK and generate one frontend directory and one backend directory for each commit under a local artifact root outside the checkout. Keep both directories after verification. Run from `modernization/` in a clean worktree at the intended commit. For first rehearsal use `505c5005bb83332c2710c3a5ac8e9096cf256365` as last-good and `73ebf11f6f097134c44a61033c116ad7f4417c20` as candidate. Keep the repository checkout separate from artifact storage.

```powershell
$ArtifactRoot = 'C:/path/to/workshop-release-artifacts'
$Revision = git rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $Revision -notmatch '^[a-f0-9]{40}$') { throw 'Git revision is unavailable' }
$Release = Join-Path $ArtifactRoot $Revision
if (Test-Path -LiteralPath $Release) { throw 'The revision already has artifacts' }
$Backend = Join-Path $Release 'backend'
$Frontend = Join-Path $Release 'frontend'
dotnet restore Workshop.Api --locked-mode
if ($LASTEXITCODE -ne 0) { throw 'Locked dependency restore failed' }
dotnet publish Workshop.Api --no-restore -c Release -o $Backend
if ($LASTEXITCODE -ne 0) { throw 'Publishing the release failed' }
New-Item -ItemType Directory -Path $Frontend | Out-Null
Set-Content -LiteralPath (Join-Path $Backend 'release-revision.txt') -Value $Revision -Encoding ASCII
@{frontend = $Revision; testedBackend = $Revision} | ConvertTo-Json -Compress |
    Set-Content -LiteralPath (Join-Path $Frontend 'release.json') -Encoding ASCII
Copy-Item -LiteralPath @((Join-Path $Backend 'wwwroot/delivery-check.html'), (Join-Path $Backend 'wwwroot/delivery-check.js')) -Destination $Frontend
Get-ChildItem -LiteralPath $Release -Recurse -File | Get-FileHash -Algorithm SHA256
```

Record the source SHA and the checksum output with the rehearsal evidence. Treat artifacts as immutable after recording the checksums. A file added to an existing artifact or a content change requires a new package and fresh verification.

## Activate, verify, and roll back

Set `$Revision` to a packaged revision and rebuild neither artifact. The backend loads its revision from `release-revision.txt` and sends it in `X-Crossworld-Revision`. The frontend reads its own `release.json` and compares the expected backend to the response header from the live database-backed API.

```powershell
$Release = Join-Path $ArtifactRoot $Revision
$Backend = Join-Path $Release 'backend'
$Frontend = Join-Path $Release 'frontend'
$env:ASPNETCORE_ENVIRONMENT = 'Staging'
dotnet (Join-Path $Backend 'Workshop.Api.dll') --urls http://127.0.0.1:5087 --webroot $Frontend
```

From another shell, run `node --test tests/readiness.test.mjs`. Exercise `/delivery-check.html` in a headless browser and require `main[data-state="verified"]`, the two expected revision strings and `Synthetic Squash fixture`. The fixture request must return 200 and the same backend revision. A stale frontend manifest paired with a different backend must be rejected by this page. Validate both pairs and keep the original artifact hashes beside the test results.

To roll back, stop the candidate API and activate both last-good artifact directories with the same command. Repeat the browser and API checks and compare the retained hashes. The rehearsal uses an unchanged fixture and compatible schema. This rollback switches code and static assets only. Changes to database schema or data require a compatible restore or forward-recovery procedure with reconciliation. See the [migration matrix](../docs/squash-postgresql-contract.md) for pre-write and post-write recovery gates.

To verify the failure path at candidate revision, stop only the disposable stage PostgreSQL cluster and run `node --test tests/database-offline.test.mjs`. Expect `/readyz` to return 503. Restart that same cluster and repeat the browser fixture check. The database remains isolated throughout.

## Engineering rehearsal evidence

The local Windows rehearsal used .NET SDK 10.0.404, the pinned dependency lock, PostgreSQL 17.12, and headless Chromium. Chromium read the correct frontend/backend revision and PostgreSQL fixture on last-good, then candidate, then the original last-good package. It rejected a deliberately mixed pair. At candidate, stopping PostgreSQL yielded HTTP 503 from `/readyz`. The browser read the fixture again after PostgreSQL restarted. The checked file hashes matched before and after rollback. No database records were changed during activation or rollback.

| Revision | Backend `Workshop.Api.dll` SHA-256 | Frontend `release.json` SHA-256 |
| --- | --- | --- |
| `505c5005bb83332c2710c3a5ac8e9096cf256365` | `b779eda61f42527af399bdaa6e2f8bc2a7ef7dfac82ab7d5974189cacc0d40` | `47c890526e4003f24966656d01bf65c810e270adeae55932aa25d6eb73a6b451` |
| `73ebf11f6f097134c44a61033c116ad7f4417c20` | `1300baec5764e660790e5800c1bac861bf90e384b09eb7a05d569cf39c7941e1` | `833929564aa8395a892f4ed00c337de0284a2676c7cc8b5edf2b9c0ba4d134b3` |

The checksums identify the exact set built for this rehearsal. Record new checksums when building a separate artifact on another host.

Independent QA rebuilt both cited revisions from fresh Git archives with locked dependencies. It confirmed HTTP 503 both before PostgreSQL started and after it stopped, then HTTP 200 and the expected fixture after restart. The browser rejected a mixed pair and verified rollback. All 50 packaged file hashes and the database fixture row hash matched before and after the rehearsal.

Platform #62 repeated the fresh archive builds with locked dependencies and a separately bound loopback API. Headless Chromium checked last-good, mixed, candidate and last-good again. The database-backed fixture and release IDs matched on each valid pair. All 50 fresh package hashes matched after rollback. The ticket records the QA pass at `73ebf11`.

## Hosted delivery evidence

The [backend CI workflow](../.github/workflows/ci.yml) packages the validated runtime, and its [deploy workflow](../.github/workflows/deploy.yml) installs `VM_KNOWN_HOSTS` from configured secrets. The Squash frontend workflow `d7f14578553ba4f08f80e71cd71ab0c11231c076` uses a separate `VM_KNOWN_HOSTS` secret and strict host checking for both SSH commands. Its isolated host fixture rejected a missing or mismatched host and accepted the matching host. The ED25519 key retrieved over an existing strict SSH connection to the production VM matched the established local pin before it was stored in Squash Actions.

The [main-branch workflow run](https://github.com/Rduffard/squash/actions/runs/47608221294) passed trusted-host setup, strict SSH transfer and hosted verification. The hosted frontend manifest reported `d7f14578553ba4f08f80e71cd71ab0c11231c076` and tested backend `7fb2ce8242709fee0b8e131e0a655e2e959d49af`. The API health revision agreed with the manifest during acceptance. The public entry and demo routes returned 200, and an authorized MCP read returned eight synthetic Demo Work items at graph revision 11. This was the hosted delivery proof for Platform #60. The rollback rehearsal used the isolated artifacts described above.
