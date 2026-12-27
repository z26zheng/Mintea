# Pause SimpleFIN activity

The database activity switch starts closed after migration
`20261227054000`. The Edge rollout settings still select approved readers.
Enable activity only after confirming the intended Edge scope and release.

Run these commands in the intended database as its operator. To check the
current setting, select the single private control row.

```sql
select enabled from mintea_bridge.activity_control where singleton;
```

To pause new claims, provider reads, previews and ledger imports, commit this
operation.

```sql
select mintea_bridge.set_activity_enabled(false);
```

The pause waits for any import already holding the activity lock. After it
commits, a previously issued review cannot authorize a new save. Existing
receipts and exact retries continue to report saves already committed.
People can still check their connection, forget it or delete their account.
If an in-flight setup already consumed a one-time provider token, the existing
lease can still save that grant so the owner can manage it. Revoke access
separately through SimpleFIN when removing the link.

After checking approval and configuration, resume with this command.

```sql
select mintea_bridge.set_activity_enabled(true);
```

Start with a fresh provider read and review. A new review follows the normal
refresh cooldown. Earlier reviews and pending provider replies from before the
pause cannot start new imports.
