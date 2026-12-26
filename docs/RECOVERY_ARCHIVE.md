# Rehearse recovery from a PostgreSQL archive

For the first Mintea upgrade, use the [release checklist](RELEASE.md#start-the-initial-upgrade).
The [operator tool](../scripts/recovery-archive.mjs) can check a private
logical copy when the project has **no Storage objects**. It can read
the pinned hosted project and restore only into an isolated local
PostgreSQL 17 rehearsal database. It has no deployment operation.

## What the local checks prove

Use two disposable PostgreSQL 17 clusters, matching command-line clients,
`pgcrypto` and `pg_trgm`. Run from a dedicated checkout with dependencies
installed. The [fixture](../scripts/test-local-legacy-family-upgrade.mjs)
uses fictional data and removes both clusters, the key and the archive.

```sh
MINTEA_LOCAL_LEGACY_FAMILY_QA=1 MINTEA_LOCAL_LEGACY_FAMILY_SNAPSHOT_QA=1 \
  node --experimental-strip-types scripts/test-local-legacy-family-upgrade.mjs
```

The fixture exercises a large archive, a missing extension, the original
Family schema, a second restore into an occupied target, a changed ledger,
source drift and rejection of Storage objects. A separate fixture
checks synthetic Storage bytes, lost writes, grants and the upgrade.
Neither check connects to Supabase or verifies a provider restore.

## Prepare a private copy

1. Confirm the project, access scope and retention plan with the owner.
   Use a trusted machine, a private encrypted volume and a short-lived
   export role with unfiltered reads. Do not put passwords in commands,
   URLs, logs, workflow inputs or the repository. Disable shell tracing.
2. Set `MINTEA_RECOVERY_PG_BIN` to an absolute path containing trusted,
   matching PostgreSQL 17 `psql`, `pg_dump` and `pg_restore` binaries.
   Use Node 22.15 or later. Use canonical absolute paths for each file
   below. Resolve symlinks, including the macOS temporary directory.
3. Set `MINTEA_RECOVERY_KEY_FILE` to a separately protected, independently
   recoverable file containing exactly 32 cryptographically random bytes.
   Set `MINTEA_RECOVERY_ARCHIVE` to a **new** filename in another private
   directory. Keep both outside repositories, shared folders and build
   artifacts. Use owner-only files and directories with modes 0600 and
   0700 respectively. Check that no other ACL grants access. Symlinks
   and hard-linked credential or archive files are rejected.
4. For a hosted read only, set `MINTEA_RECOVERY_ROLE` to the approved
   role and `MINTEA_RECOVERY_PGPASSFILE` to its private libpq password file.
   Scope the password entry to the exact host, port 5432, database
   `postgres` and username. Use the direct database host by default.
   For an approved session pooler, set `MINTEA_RECOVERY_SESSION_POOLER` to
   its exact hostname and append the project reference to the username
   in the password file, separated by a dot. Use the session pooler on
   port 5432. Transaction pooling is unsupported.
   TLS uses `verify-full` and the system roots. An approved CA file may
   be selected with `MINTEA_RECOVERY_SSLROOTCERT`.
5. Allow space for the archive and decrypted buffers in private memory.
   Stop if the compressed database exceeds 128 MiB, metadata exceeds
   512 KiB, a required permission is missing, an unsupported relation or
   large object exists, or Storage requires a separate object backup.
   Use a verified alternative recovery procedure in those cases.

Before capture, run the read-only source check with the same PostgreSQL
client directory, role, password file, and TLS settings. It checks the
versions of `psql`, `pg_dump` and `pg_restore` before connecting. Then it
verifies that a second connection can import the original session's snapshot
and checks the source runtime and unfiltered table and sequence access,
including Auth. It checks whether the Storage object catalog is empty. It
requires no archive or key path and writes no dump, inventory, or local files.

```sh
MINTEA_RECOVERY_READ_HOSTED=1 node scripts/recovery-archive.mjs check-source
```

Passing this check verifies the connection and catalog prerequisites. Capture,
backing object bytes, restore, and the final write window require separate
verification. The backend deployment preflight accepts PostgreSQL 17 or later.
The archive procedure requires PostgreSQL 17 on the source and rehearsal
servers. Resolve failures with the approved operator before attempting capture.

For an authorized capture, run the command once. A failed or interrupted
attempt may leave an incomplete file. Keep it private, select a new
destination and investigate before trying again.

```sh
MINTEA_RECOVERY_READ_HOSTED=1 node scripts/recovery-archive.mjs capture
```

The tool uses a read-only repeatable-read transaction and exports the same
snapshot to `pg_dump`. It checks sequences before and after the dump.
The copy contains the migration history, Auth, Storage catalog and the
tables in `public`, `bill_concierge` and matching `mintea_` schemas.
The archive and metadata are encrypted together with AES-256-GCM.
Successful readback checks the sealed bytes. Keep the UTC capture time
and evidence privately. Verify a durable copy and separate key recovery.
Do not store private data, file paths or identifiers in a PR.

## Rehearse offline

Restore only a trusted copy. PostgreSQL restores can execute code.
Use a disposable, egress-blocked machine with no hosted credentials,
provider connectivity, mail, scheduled workers or inbound clients.
Disconnect the original access credentials before rehearsal. Use
encrypted temporary storage for the restored database and its logs.
Copy in the archive and provide the separate key through the agreed
private channel. Configure the three local binary and file paths again.

To prepare the fresh database, choose a new absolute
`MINTEA_RECOVERY_PREREQUISITES_FILE` path in a canonical, owner-only directory
outside every repository. Use the same private storage and ACL checks as for the
archive. Run this on the offline rehearsal machine with the archive and key
paths configured.

```sh
MINTEA_RECOVERY_PREREQUISITES_FILE=/absolute/private/restore-prerequisites.json \
  node scripts/recovery-archive.mjs export-prerequisites
```

The command authenticates the archive and saves an owner-only JSON file without
connecting to PostgreSQL. It contains the PostgreSQL version and collation,
database owner and grants, public schema owner, roles and memberships,
extension versions and schemas, global default grants, and the recognized
PostgREST hook status. In the grants lists,
a null grantee represents PostgreSQL's `PUBLIC` role. Use the JSON as a
reference when setting up local roles and configuration. Keep it off shared
storage, CI and PRs. Remove it with the other disposable rehearsal files.

- Match PostgreSQL 17, UTF-8, the database collation provider and version,
  all role names, inheritance, superuser and RLS bypass flags, role
  memberships, extension versions and schemas, database ownership and grants,
  the `public` owner, and global default privileges. Apply the recorded database
  grants and revocations to `mintea_rehearsal` and recreate global default
  privileges before restoring. The database permission comparison uses role
  names and effective ACLs so a different database name and implicit default
  grants can match. The dump restores schema-specific default privileges in the
  covered schemas. Leave those to the restore and verify them afterward.
  Recreate the necessary roles from the private operator inventory without
  copying production passwords. Managed dependencies outside the selected
  schemas must be provisioned independently. A stock local database can
  lack required Supabase extensions, roles or functions.
- Match the effective PostgreSQL pre-request hook for the `authenticator`
  role. An archive with Mintea's MFA gate requires the known hook setting
  on the rehearsal database before restore, even while its routine is absent.
  Check both database-level and role-level overrides. The tool reports only
  whether the hook matches, and archives with unrecognized settings or a
  missing installed gate cannot pass. Earlier archive versions lack current
  gateway or privilege coverage. Use a newly verified copy for release recovery.
- Provide a fresh database named `mintea_rehearsal` with only the expected
  prerequisites. Use a single private Unix socket directory on port 5432
  and an empty `listen_addresses`. Set `MINTEA_RECOVERY_LOCAL_SOCKET` to the
  canonical directory and `MINTEA_RECOVERY_LOCAL_ROLE` to the local restore
  role (default `postgres`). Grant only the local access needed to restore
  ownership and verify all rows. Exclude other writers during rehearsal.
- Run the read-only prerequisite check. Use its mismatch categories to
  check the local prerequisites privately before continuing. The isolation
  check verifies the database, socket and inbound
  settings. The operator must independently block **outbound** traffic
   before setting `MINTEA_RECOVERY_NO_EGRESS=1`. `check-local` verifies all
   three PostgreSQL 17 client versions again on the rehearsal machine.

```sh
node scripts/recovery-archive.mjs check-local
MINTEA_RECOVERY_RESTORE_LOCAL=1 MINTEA_RECOVERY_NO_EGRESS=1 \
  node scripts/recovery-archive.mjs restore-local
node scripts/recovery-archive.mjs verify-local
```

The tool authenticates the archive before passing it to PostgreSQL.
Only numeric restore-order identifiers go into a temporary file.
The restore keeps the pre-existing `public` schema and restores its
grants. A single transaction stops on SQL errors. If verification fails
after commit, keep the database isolated and use a new empty target for
another attempt. The tool never cleans or drops an existing target.

The comparison checks row contents and multiplicity, sequence state,
table definitions, indexes, constraints, enum labels, domains, collations,
ownership, database and object grants, schema-specific default grants, RLS
policies, functions and triggers. Separately
exercise application and service-role access, Family visibility, private
account denial, Auth ownership and the provider’s actual restoration path.
On an isolated PostgREST instance, verify that a reader with an enrolled
authenticator is denied at AAL1 and allowed at AAL2 for an authorized read.
Check any Storage bytes and dependencies outside the selected schemas
with their own recovery procedures.

The CLI reports known configuration, client version and coverage failures
using fixed messages. Keep private paths, credentials and raw PostgreSQL
client diagnostics on the operator machine when investigating a failure.

## Check changes since capture

On the approved source machine, with a valid read grant and the original
private paths, check for drift using a new snapshot.

```sh
MINTEA_RECOVERY_READ_HOSTED=1 node scripts/recovery-archive.mjs compare-source
```

Matching snapshots establish equality of the covered data at the two
observations. They cannot exclude later writes, a changed then reverted
value or a new object outside the covered schemas. Verify a continuous
pause or a final capture or delta for [all relevant writers](RECOVERY_INVENTORY.md)
through cutover. Confirm the acceptable data-loss window separately.
Revoke temporary access, remove disposable data and keep recovery materials
according to the approved retention plan.

## Fence a later hosted restore before rollout

Before restoring a previously published database, pause and drain Edge workers,
webhooks, scheduled jobs and other writers. Hold application and provider
ingress, and suspend automatic deployment paths, including CI and production
promotion. Use the [writer inventory](RECOVERY_INVENTORY.md) to identify the
controls to check. Verify each hold and drain at the service that controls it.
Keep the restored target isolated while verifying data, privileges, Auth,
Storage coverage and the final write window.

A later archive can contain a published revision in `mintea_deploy.backend`.
With workers, ingress and automatic deployments still fenced, use the approved
administrative path to clear the singleton row’s `revision` and verify that it is
`NULL`. Keep the contract, schema and migration ledger intact. The restored
revision records what shipped before capture. Fresh recovery approval is
required before release.

After those checks, the owner can authorize a new deployment through the
[release recovery checklist](RELEASE.md#start-the-initial-upgrade). Keep ingress
held until the expected worker versions and restored access are verified. Record
the recovery point, fence checks, and authorized revision in the private
operator record.
