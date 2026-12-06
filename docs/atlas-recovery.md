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

## Protection and capture

Use a separate backup principal. Verify its read access to the application database(s) and required collection and index metadata, plus denial of writes. Use a separate object-storage uploader identity with the minimum access needed to create a new backup object and a separate principal for reading restore material. Restrict decryption key access to approved recovery operators, outside the backup host and storage account. Use TLS for connection and transfer. Keep dumps, secrets, and real data samples in approved protected storage outside the repositories.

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

For the local synthetic rehearsal, point `CW_SAFEGUARD_MONGO_TOOLS` at the directory containing verified `mongodump` and `mongorestore` binaries and run `node --test tests/integration/atlas-runtime-role.test.mjs`. The test starts two fixture-owned, authenticated loopback replica sets. It uses a read-only dump identity and a separate, database-scoped restore identity. It verifies denial of user administration and unrelated database reads by the restore identity. It writes an encrypted synthetic archive to the target fixture directory, verifies ciphertext integrity and restores into an empty remapped database. It then reconciles ordinary collection names, counts and indexes, signs in against the restored data, and verifies the restored private attachment and Community reads and the outsider denial. The test uses in-memory keys and local temporary storage. Production storage, key custody, scheduling, consistency and recovery point remain to be qualified.
