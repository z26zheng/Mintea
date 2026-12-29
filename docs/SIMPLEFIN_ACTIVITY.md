# Pause SimpleFIN activity

The database activity switch starts closed after migration
`20261227054000`. During the market review the release also holds Bridge
setup and previews at the Edge worker, including when an older rollout
setting enables them. Keep the database switch closed to pause saves from
previously issued reviews. Readers can still import a statement file and
check or forget a saved connection.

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

Once a future release has separate approval for the provider, market and
Edge scope, an operator can resume the database activity with this command.

```sql
select mintea_bridge.set_activity_enabled(true);
```

Start with a fresh provider read and review. A new review follows the normal
refresh cooldown. Earlier reviews and pending provider replies from before the
pause cannot start new imports.
