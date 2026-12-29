# Recovery writer inventory

The repository owner can run **CI** on protected `main` with **Check the hosted database** enabled. This manual preflight checks the pinned Mintea project and reports optional writer observations using its existing database access. The observations come from separate read-only probes. They report only `yes`, `no`, or `unknown`, with no new database grants required. See the [release recovery checklist](RELEASE.md#start-the-initial-upgrade) for the backup and restore procedure.

| Observation | Scope |
| --- | --- |
| Connected PostgreSQL server in recovery | `yes` indicates recovery on the connected server, as on a physical standby. `no` says only that this server is outside physical recovery. Confirm the intended primary and other replication sources independently. |
| Preflight transaction read-only | Applies to the probe's own transaction. Other connections can have different settings. |
| Concurrent write or maintenance lock evidence | Checks for relation locks held or requested by other backends or prepared transactions in this database. The selected lock modes include ordinary writes and maintenance. `no` means none of those locks were observed in that sample. |
| Local pg_cron extension and active catalog entries | Checks the connected database for the extension and for rows marked active. An active entry can be reported from a row-filtered view. A filtered view with no visible active entries yields `unknown`. Check schedulers hosted elsewhere separately. |
| Unfiltered reads of both Auth identity tables | Checks schema and table privileges and effective row-level security for `auth.users` and `auth.identities`. No identity records are read. Repeat the coverage check for the actual temporary exporter and verify complete Auth restore coverage separately. |

`unknown` means that a probe could not establish the observation. This includes unavailable privileges, timeouts, and unexpected responses. The existing Storage inventory checks bucket and object metadata. Verify backing object bytes and any external Storage separately. The [private archive tool](RECOVERY_ARCHIVE.md) stops when the Storage object catalog contains a record.

To establish a continuous pause, the operator must identify, pause and drain the relevant API clients and RPCs, Edge workers and webhooks, scheduled and replication jobs, privileged or direct database writers, and durable Auth and Storage mutations. Verify the pause through the final capture and cutover, or verify a final capture or delta that covers the last allowed write within the agreed recovery point objective. The manual inventory has no deployment authorization role.
