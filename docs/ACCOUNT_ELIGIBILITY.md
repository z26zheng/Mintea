# Opening an account

New accounts start **paused**. The current release requires both markets to
stay closed. Existing customers can sign in, confirm an existing account,
recover access, review or revoke connections, export and request deletion.
Help, Privacy policy and Delete account are available before sign-in.

The separate privacy notice on the eligibility screen explains possible
processing outside Canada and how to request Mintea’s policies and practices.
It points to the Privacy and Security Lead through **Privacy policy → Privacy
contact** before a person sends the declaration or enters credentials. The
adult and residence declaration does not record consent to a provider,
a policy revision or a transfer. Keep historical decisions unchanged.

## How the check works

1. The current app reads `mintea_signup_open()` without a session. A negative
   answer, an unavailable server, an old schema or an invalid reply keeps
   signup fields and social signup hidden. The earlier
   `mintea_registration_available()` always answers false. A server hold
   also protects earlier clients that show the form on a failed status read.
2. For a future approved opening, a person must choose the 50 US states or
   D.C., or Canada outside Québec, and explicitly confirm they are at least
   18 **and** a legal adult where they live. No choice is preselected.
   Outside or uncertain residence and a missing adult declaration cannot
   proceed to an email or password form. The app does not send those choices.
   The server accepts only the exact two eligible values and the reviewed
   notice version. It has a separate switch for each market.
3. This is a self-declaration. It does not verify address, legal capacity
   or service jurisdiction. The eligibility check uses no date of birth,
   postal code, precise location, device language, reporting time zone,
   bank country or IP-based guess. Verify scope, targeting, work locations,
   distribution, terms, age rules, foreign processing and applicable language
   support separately before opening. A store country selection cannot by
   itself exclude a province.
4. An accepted check issues one random handle. Only its digest and the
   coarse declaration, revision and time go into the pending table. It
   expires in 15 minutes. The app drops it after 14 minutes or on departure.
   A launch-policy write clears pending checks. Eligibility reserves no
   account and spends no capacity. The queue holds at most 2,048 checks.
   Rate-limit the anonymous endpoint and test saturation and recovery
   before opening. Never record request bodies or Auth action links.
5. Auth accepts the handle as signup metadata. Only the Auth-managed email
   provider with a password is supported for new accounts. An Auth insert
   consumes the handle, records the declaration, claims any lifetime
   allowance and creates the household in the same transaction. A rollback
   saves no identity or declaration. The spent handle in Auth metadata has
   no authority and cannot prove any later decision. Edited account
   metadata cannot change the private declaration. Use the dedicated record.
   The local Auth v2.200.0 rehearsal found a spent reference in both
   `auth.users.raw_user_meta_data` and `auth.identities.identity_data` and
   on the returning user's Auth response. Treat both copies, session stores,
   unconfirmed identities, email confirmation logs and recovery media as
   account data. Never log the metadata or edit Auth tables directly. The
   pending-table sweep below cannot remove these Auth-managed copies. Use
   supported Auth account lifecycle operations and verify their actual
   retention with the operator before opening.
6. External provider login is for returning users. Implicit social signup,
   new Auth invitations, passwordless creation, anonymous, SSO, phone and
   unreviewed administrative creation have no new-account path here.
   Before the rollout disable new users and anonymous creation in the Auth
   service too. A database rejection prevents persistence. An older client
   or a direct HTTP request may already have sent fields to Auth. Never
   treat the trigger as a substitute for disabling the upstream routes.
   Test every provider and identify any historical unconfirmed identities
   before opening a market. Preserve the assisted route for returning users.

## Retention and changes

The private declaration contains the Auth ID, broad market, version and
declaration and registration times. The revision `manual-account-2026-12-28`
covers the adult and residence statement above and the pre-signup summary in
[SignupEligibility](../apps/mintea/components/auth/SignupEligibility.tsx).
Archive the displayed copy and reviewed privacy policy together per client.
The decision applies to the manual account only. It does not authorize any
optional data sharing. Historical users receive no inferred eligibility.

For a move, error or withdrawal, open **Settings → Access → Signup
declaration**. Only the current verified reader can see the selected region.
A reader with no recorded declaration sees that status. **Review withdrawal**
and **Confirm withdrawal** mark the choice once. The app reads it back even
after a lost reply. This records a withdrawal without inferring a new region
or changing product permissions. For corrections, use the Privacy contact.
Keep sign-in, corrections, export,
revocation, support and deletion available. The signed-in withdrawal
operation marks the caller's declaration withdrawn once and does not ask
for the new address. Escalate conflicting market information or a request
to change a declaration to the privacy contact. No public operation can
restore it. Review any ongoing processing separately. A hard Auth delete
removes the declaration. Document any different retention duty before a
future opening. Keep no silent duplicate in a secondary analytics system.

Expired pending records are unusable even when traffic is zero. Physical
removal occurs on a subsequent eligible preflight or launch-policy change.
The low-traffic procedure must also cover expired entries after a restore.
Use a reviewed maintenance role and verify a zero expired backlog before
reopening, including the independent deletion-receipt and invitation checks.
Time limits for use and evidence of actual disposal are separate.

## Quiet periods and restored records

Apply the following to both `signup` and `deletion`. The first selects pending
forms whose 15-minute validity has elapsed at the cutoff. The second selects
expired seven-day deletion proofs and retired capabilities. It always skips
an outstanding request's bound receipts, including unresolved deletions.
Neither mode changes identities, completed declarations, withdrawal records
or active requests. For invitations use the [separate procedure](FAMILY_INVITATION_RETENTION.md).

1. Before activation, approve the accountable operator, retention cutoff,
   frequency, exceptions and holds for each class. Do not run an affected
   batch if a hold applies. Use private operator credentials with only
   `USAGE` on `mintea_ephemeral_retention` and `EXECUTE` on its
   `prune(text,timestamptz,integer,text)` function. No app, worker,
   anonymous or general support access is needed.
2. During the approved maintenance window or after an isolated restore,
   use a fixed UTC cutoff no later than server time. Preview with the
   reviewed connection and a batch of 1–200. The default is read only.

   ```sh
   psql -X -w --set=kind=signup --set=cutoff="$CUTOFF_UTC" --set=batch_limit=100 \
     --file=scripts/expired-account-records.sql
   ```

3. Confirm the scope, hold review, count and digest. To apply the exact
   batch, rerun with the same parameters and add
   `--set=review_digest="$REVIEW_DIGEST"`. The database locks the selected
   rows. A changed or locked batch fails and must be previewed again.
   Repeat with a fresh preview until the eligible count at the approved
   cutoff is zero. Repeat independently with `--set=kind=deletion`.
4. Record the environment, cutoff, approval, preview and applied counts,
   outstanding exceptions, completion time and next review privately.
   Recheck both backlogs, replay later withdrawals and erasures and
   reconcile provider retention before reopening a restored copy.
   No recurring cleanup is installed by this migration. Include both checks
   in operator maintenance even without traffic and alert on missed runs.

## Verification

The registration allowance remains an independent [funding control](BANK_COST_RECONCILIATION.md).
Only database operators can change the launch row. The release verifier
checks the private tables, grants, Auth bootstrap, invalidation trigger,
both closed switches and prior contract. Never open a production market
to run these tests. Use disposable data only.

Run the following from the repository root with the local PostgreSQL and
PostgREST tools described in [Contributing](../CONTRIBUTING.md) and the
[reviewed GoTrue binary](DELETION_RECEIPTS.md#real-gotrue-rehearsal).

```sh
MINTEA_LOCAL_ENROLLMENT_QA=1 MINTEA_LOCAL_AUTH_GOTRUE="$LOCAL_GOTRUE_EXE" \
  node --experimental-strip-types --test --test-concurrency=1 \
    tests/launchEnrollment.test.mjs tests/launchEnrollmentLocal.test.mjs \
    tests/expiredAccountRecords.test.mjs tests/expiredAccountRecordsLocal.test.mjs
```

The disposable test switches each market on separately, then closes it.
It checks denied identities, expired or repeated handles and stale forms,
compares user, identity, household, profile, declaration and session counts,
and signs an existing customer back in. In the [local mail rehearsal](AUTH_EMAIL.md#local-rehearsal),
`HELD_RETURN` starts with a confirmed reader and an unconfirmed reader
before the upgrade. It changes the upstream Auth configuration while
keeping the database and signing key. It checks session continuity,
renewal, a new password login without email and rejection of new signup.
The existing confirmation and a requested reset must work for the original
identity. `HELD_PROVIDER` starts with a provider-only account, refuses
a new provider identity after the pause and verifies that both provider
and password sign-in still reach the original user and household. Its
local provider and mailbox do not establish real Google or relay delivery.
`INVITATION` separately exercises a pre-upgrade Auth invitation.
A separate dummy Auth schema gives fictional readers explicit preflights
for ledger tests only. It refuses to install on a real Auth schema.

Before publication, compare the reviewed contract, workers and exact web
and signed app revisions. Exercise closed and unavailable signup, an old
client, OAuth returns, invitation deep links, recovery, privacy requests,
withdrawal and deletion on both approved origins and signed clients. Verify
the Auth settings separately from the anonymous read. Stop promotion if any
new account can be created or an existing user loses a rights path.
