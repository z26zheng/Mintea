# Family invitation retention

Family invitations contain the invitee’s email and a digest of the invitation
token. Expiry and revocation stop redemption. The invitation row can outlive
those events and even the later deletion of the invitee’s Mintea account,
because the inviting household owns the row. Non-users can also be invitees.

## Approve the retention rule

The privacy owner approves the purpose, retention window, custodian, review
schedule and any justified holds before a hosted cleanup. Convert that rule to
an explicit UTC cutoff and record the decision in the restricted operations
log. The tool uses revocation as the end event when it exists, otherwise it
uses expiry. A never-accepted row qualifies when that end event is at or before
the approved cutoff. A recently revoked row therefore keeps its review window
even if its earlier expiry is already outside it. Use the approved cutoff for
each household and withhold execution while an applicable hold is under review.

The cleanup purges eligible rows, including the address and token digest. Keep
the aggregate review and applied counts, batch digest, cutoff, private case or
approval reference, responsible operator and date in the operations record.
Preserve any case-specific evidence required for an open dispute under its
approved hold. Accepted invitations remain available to support confirmation
after a lost join reply. Active invites, Family membership and notification
preferences, opt-outs, complaints and bounce suppressions retain their own
lifecycles.

## Run a bounded review

Use a trusted database maintenance connection with access to the private
schema. The migration grants no app or service API role access. An authorized
database maintainer can grant an existing dedicated maintenance role usage on
`mintea_family_invite_retention` and execute on
`mintea_family_invite_retention.prune(uuid,timestamptz,integer,text)`. These two
grants are sufficient for the operation. Preserve the maintenance role’s
separation from app users and delivery workers.

Set `INVITATION_RETENTION_HOUSEHOLD` to the reviewed household UUID in the
private operator environment and `INVITATION_RETENTION_CUTOFF` to the approved
UTC timestamp. Select the intended database connection before running either
command. Omit the review digest to preview a single batch in a read-only
transaction. This example limits the batch to 50 rows. Valid batch sizes are
1 through 200.

```sh
psql -X --no-password \
  -v household_id="$INVITATION_RETENTION_HOUSEHOLD" \
  -v cutoff="$INVITATION_RETENTION_CUTOFF" -v batch_limit=50 \
  -f scripts/family-invitation-retention.sql
```

The result shows the expired and revoked counts, how many rows were removed,
and the review digest. Review the scope and counts before applying. For an
approved apply, set `INVITATION_RETENTION_REVIEW` to that batch’s review digest
and pass it with the same household, cutoff and limit.

```sh
psql -X --no-password \
  -v household_id="$INVITATION_RETENTION_HOUSEHOLD" \
  -v cutoff="$INVITATION_RETENTION_CUTOFF" -v batch_limit=50 \
  -v review_digest="$INVITATION_RETENTION_REVIEW" \
  -f scripts/family-invitation-retention.sql
```

If an invitation is being redeemed or the reviewed batch changed, the apply
stops with `40001`. Start with a fresh preview and verify the previous run’s
outcome before approving more work. Reusing a completed review digest cannot
remove the next batch. Repeat the review with the same approved cutoff until
both candidate counts are zero. Record the outcome privately. The current
operator workflow uses explicit approval for each batch. Hosted scheduling
and backup restoration checks require separate authorization and evidence.

## Verify requests and recovery

Support’s verified request process should cover former users and people who
never signed up. Record the verified scope, stores reviewed, the customer
response and any hold or third-party redaction in the restricted case record.
The batch report has no email lookup. A separately authorized request review
handles individual identification, records held beyond this cutoff and copies
in logs, backups and other services. Replay approved cleanup after restoring a
backup before returning the restored data to service.

The focused checks use fictional data. The first file applies the actual
migrations in PGlite and exercises Family creation, acceptance, revocation and
completed account deletion. The second runs the real acceptance RPC and
cleanup in separate PostgreSQL sessions and holds the invitation row across
expiry. Its disposable database listens only on a private Unix socket. Use
the [local ledger PostgreSQL tools](../CONTRIBUTING.md#optional-local-ledger-integration-check).

```sh
MINTEA_LOCAL_INVITE_RETENTION_QA=1 node --test --test-concurrency=1 \
  tests/familyInvitationRetention.test.mjs tests/familyInvitationRetentionLocal.test.mjs
```
