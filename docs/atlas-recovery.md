# Atlas backup and application restore

Platform [#51](https://squash.crossworldcreative.com/projects/crossworld-platform/tickets/51), [#52](https://squash.crossworldcreative.com/projects/crossworld-platform/tickets/52), [#53](https://squash.crossworldcreative.com/projects/crossworld-platform/tickets/53) and [#54](https://squash.crossworldcreative.com/projects/crossworld-platform/tickets/54) track production coverage, runbook review and restore qualification. The production data owner and operators must confirm the actual sources, access and protected destination before scheduling backups or restoring production data into isolation.

## Coverage inventory

| Item | What to capture and verify |
| --- | --- |
| Atlas application database | Confirm production database namespaces, cluster version and feature compatibility version, collection options, index definitions, and collection/document counts. Verify latest valid export by UTC time and ciphertext hash. Squash work attachment metadata and binary content use separate MongoDB collections. Reconcile both. |
| Other private attachments and public media | Confirm each application's backing store and version history separately. Attachments or media stored by a service outside Atlas require their own encrypted recovery copy and manifest. |
| Deployment configuration | Version the deployable source and retain protected deployment configuration, including reverse proxy and PM2 service metadata. Record artifact revision, hash and restore dependency. |
| Secret recovery | Record protected references, backup encryption recipient identities and authorized operators. Vault or separately protect service credentials and decryption keys. Verify key recovery by an authorized restore operator. |
| VM snapshots | Verify existence, latest timestamp, disks covered and retention through the existing GCP project. A VM snapshot is limited to the captured disks. The Atlas data, external media and independent backups require their own coverage checks. |
| Career archives | Record protected archive ownership and coverage through the established Career procedure. Preserve the Career hold. Career restoration is outside this exercise. |

On December 6, 2026 UTC, Atlas reported MongoDB 8.0.39 on the Free cluster. The database login listed only the Crossworld application database and the provider's `admin` and `local` namespaces. The scoped archive covers all 34 application collections. Atlas did not expose the exact server feature compatibility value through the data plane or cluster metadata. The isolated logical restore succeeded on MongoDB 8.2.2 and confirmed 117 documents, 118 index definitions and every captured evidence blob. The recovery point was 04:14:01–04:14:07 UTC and application verification took about 61 seconds. The Windows temporary database used a restricted local ACL and was removed after the exercise.

The Google Cloud snapshot inventory showed a daily READY copy of the `portfolio` VM disk through December 5, 2026 at 05:47 UTC. It covers that disk's deployment and proxy configuration. Atlas data is remote and has its own recovery copy. Squash private attachment metadata and binary content are both inside the application database. Creative public assets deploy from its versioned source and external media links follow their publishers' recovery arrangements. Career remains under the established protected archive procedure.

## Protection and capture

Use a separate backup principal. Verify its read access to the application database and required collection and index metadata, plus denial of writes. The current Atlas Free cluster has provider snapshots disabled. The deployment VM holds the cluster-restricted `read@crossworld` backup login and the public age recipient. Scheduled Task `Crossworld Atlas Backup` pulls ciphertext over host-key-verified SSH to the access-controlled `E:\Crossworld Recovery\Atlas` directory on the Home PC. The decryption identity is protected by the owner's Windows DPAPI account in a separate access-controlled directory. Arrange an owner-controlled offline recovery copy before accepting recovery from loss of the Windows profile. Keep dumps, secrets, and real data samples in protected storage outside the repositories.

The task runs without a console, daily at 03:30 Central Time under the logged-in Home PC owner. It starts when available, retries failures twice at 15-minute intervals and ignores overlapping triggers. The Home PC must be awake or available for a catch-up run and the owner account must be signed in. The job keeps the latest successful copy for each of seven distinct UTC dates. A failed or partial transfer does not replace a verified copy. Each published directory has an encrypted MongoDB archive, an encrypted inventory, and a manifest containing timestamps, byte lengths and ciphertext hashes. The inventory includes collection options and indexes and SHA-256 for every Squash evidence blob.

Review `last-attempt.json` for the last phase and result, `last-blocked-attempt.json` for lock contention, and `Get-ScheduledTaskInfo -TaskName 'Crossworld Atlas Backup'` for the Windows task result. Treat a failed result, missing manifest or age beyond the backup interval plus an hour as an operational failure. Inspect Task Scheduler history and verify Home PC power and sign-in, host reachability, and backup credential health. If a hard shutdown left `backup.lock`, confirm its process is gone and the task is stopped before clearing the stale lock or its unpublished directory. Use `node scripts/atlas-home-backup.mjs "E:\Crossworld Recovery\Atlas" <operator@vm> checkpoint` to take a separately retained pre-change copy. Verify its manifest before using it. Review and remove checkpoints manually after their recovery window expires.

Qualify the active Atlas tier's snapshot coverage, then keep a daily encrypted off-host copy independently of it. Record the operator responsible for the job, retention, restore access and the alert recipient. Confirm the first scheduled run, verify size and ciphertext digest after transfer, and alert on a missing or stale recovery point. Make a fresh point before a consequential migration or credential change. Daily backups can lose roughly 24 hours of changes when every scheduled run succeeds. Failed jobs and separate media schedules can extend the gap. Use more frequent protection or supported point-in-time recovery when the allowed loss is smaller.

For a scoped logical capture, use MongoDB Database Tools with a restricted YAML config containing the source connection settings. Stream the archive directly into the approved encryption tool and publish only the encrypted object and its manifest. Use a shell that preserves native binary streams and fails on either pipeline failure. With `age` chosen by the operator, the capture in a restricted directory on Linux has this form:

```bash
set -euo pipefail
umask 077
mongodump --config="$BACKUP_CONFIG" --db="$APP_DB" --gzip --archive \
  | age -R "$RECIPIENTS_FILE" -o "$PENDING_CIPHERTEXT"
sha256sum "$PENDING_CIPHERTEXT"
```

Record capture start and end, source identifier, selected namespaces, tool and server versions, ciphertext digest, and whether application writes were quiesced. A scoped dump of a live database does not establish a synchronized point across collections or external objects. Coordinate an approved write pause for a pre-change consistent capture or use a qualified provider snapshot and attest app and storage consistency. Confirm supported options for the current tier. [Atlas backup methods](https://www.mongodb.com/docs/atlas/backup-restore-cluster/) · [MongoDB dump options](https://www.mongodb.com/docs/database-tools/mongodump/)

## Isolated restore

1. Start the recovery timer at the recovery request. Confirm the disposable destination has separate credentials and network isolation, an empty target namespace, compatible MongoDB server and feature compatibility versions, and no live outbound integrations. Use protected temporary processing for authorization-approved production data. Verify the source manifest and encrypted object hash before decrypting.
2. Stream into an isolated database with an authorized restore principal distinct from the application. Confirm the destination revision and selection privately. Use namespace remapping to the isolated name. Do not supply `--drop` or select `admin`, `local`, or `config`. If the restore destination is Atlas, MongoDB documents an Atlas administrator requirement for `mongorestore`. Limit any approved credential using that role to the isolated target and revoke it after the exercise. [MongoDB restore access requirements](https://www.mongodb.com/docs/database-tools/mongorestore/mongorestore-behavior-access-usage/#required-access)

   Example using the same shell and encryption format:

   ```bash
   set -euo pipefail
   age --decrypt -i "$KEY_FILE" "$CIPHERTEXT" \
     | mongorestore --config="$RESTORE_CONFIG" --gzip --archive --stopOnError \
         --nsInclude="$APP_DB.*" --nsFrom="$APP_DB.*" --nsTo="$ISOLATED_DB.*"
   ```

3. Compare the relevant collection names, exact document counts and index definitions with the capture manifest. Check index key order, uniqueness and TTL settings. Investigate expected differences due to expiration or a live capture before accepting the restore. Start the tested backend revision using an isolated application role, signing configuration and outbound settings. Verify important record IDs, sampled attachment metadata and SHA-256 of recovered bytes. Exercise fresh sign-in with an authorized isolated identity, allowed private workspace and attachment reads, denied reads by an unrelated identity, and representative reads from other shared applications. Keep real names, IDs, export paths and attachment hashes in the restricted evidence store.
4. Record the recovery-point UTC time or interval, elapsed time through application checks, storage recovery coverage, data gaps and residual risks. The target is **two hours** through application verification. Report an RPO against the qualified point and show component gaps separately. Keep evidence for independent QA and dispose of temporary copies under the approved retention process. A synthetic rehearsal verifies the process against fixtures. Ticket #54 requires restored representative workload data and protected source evidence. [MongoDB restore options](https://www.mongodb.com/docs/database-tools/mongorestore/)

For the local synthetic rehearsal, point `CW_SAFEGUARD_MONGO_TOOLS` at the directory containing verified `mongodump` and `mongorestore` binaries and run `node --test tests/integration/atlas-runtime-role.test.mjs`. The test starts two fixture-owned, authenticated loopback replica sets. It uses a read-only dump identity and a separate, database-scoped restore identity. It verifies denial of user administration and unrelated database reads by the restore identity. It writes an encrypted synthetic archive to the target fixture directory, verifies ciphertext integrity and restores into an empty remapped database. It reconciles ordinary collection names, counts and indexes, signs in against the restored data, and verifies the restored private attachment and Community reads and the outsider denial. The test uses in-memory keys and local temporary storage.

For a representative production exercise, use `scripts/atlas-restore-exercise.mjs <copy> <age executable> <mongorestore executable>`. Supply the DPAPI-unwrapped age identity and the two ordinary synthetic credentials to the process, never to command-line arguments. The script consumes `CW_RECOVERY_KEY`, `CW_RECOVERY_OWNER` and `CW_RECOVERY_OUTSIDER`, then removes them before starting its child processes. Set `TEMP` and `TMP` to an access-controlled processing directory. The script runs an authenticated loopback replica set, imports into a new namespace with a scoped operator, checks collection definitions, counts, indexes and all attachment bytes, and tests fresh login and private access boundaries. Verify cleanup of the temporary MongoDB directory after the exercise.
