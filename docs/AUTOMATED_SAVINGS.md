# Automated savings transfers

A private, synced goal can schedule transfers from the owner's verified USD
checking account into the verified USD savings account linked to that goal.
Mintea shows setup in **Plan → Goals → Automated savings** after the workspace,
both accounts and a worker are enrolled. The local simulator and Dwolla Sandbox
adapters use synthetic test accounts. A production household or an ordinary
Plaid connection cannot enable transfers.

## What the owner reviews

The review names both accounts, the amount, checking reserve, first and last
dates, cadence, household time zone and maximum total. It shows up to five
scheduled dates and the maximum number and total of possible transfers. The
first date must be one to 90 days away. The rule ends within 365 days of its
first date or when the remaining cap is smaller than one transfer. Monthly
schedules keep the original day of the month, using the last day of shorter
months. The test program limits each transfer to $0.01–$1,000 and each
rule to $10,000. The minimum checking reserve is $25.

Review lasts ten minutes and can be accepted only by the same signed-in goal
owner in the same current workspace. The consent binds the versioned terms,
time zone, immutable schedule and both verified funding references. Renewing a
binding for a different account requires a new authorization. Changes to the
goal's account link pause the schedule. To change amount, cadence or caps,
revoke the schedule and review a new one.

Pause and revoke stop future authorization. A transfer already authorized for
submission may finish or return. Resume uses the next future scheduled date.
A missed date expires at local midnight. The worker skips a scheduled date
if the accounts or balance cannot be verified, another transfer from this
checking source is unresolved, or the available balance would fall below the
reserve. Other bank activity can change availability before settlement.

The owner can see scheduled dates, outcomes and recent rule changes in
**Transfer activity**. A schedule may end while an authorized transfer is
still being confirmed. Mintea waits for unresolved submissions before deleting
the goal containing their history. Goal progress comes from its linked account,
and transfer history is separate from recorded contribution history.

## Execution and recovery

- A scheduler calls the `savings-transfer-worker` Edge Function with an
  authenticated POST and a JSON body of `{"provider":"simulator"}` or
  `{"provider":"dwolla-sandbox"}`. It supplies both the service-role bearer
  credential and `x-mintea-savings-worker-secret`, matching the server-side
  `MINTEA_SAVINGS_WORKER_SECRET`. Use a five-minute cadence. Requests handle
  bounded batches and return aggregate counts.
- The scheduler stages one occurrence per rule and calendar date. Before
  authorizing a submission, Postgres rechecks ownership, current workspace,
  approved accounts and goal link, program status, schedule, pending
  transfers, remaining cap, and a source availability observation no older
  than five minutes. The dispatch window closes no later than the occurrence's
  local midnight. A worker heartbeat older than fifteen minutes makes the
  workspace unavailable for enrollment.
- A consumed authorization transitions the occurrence to reconciliation.
  The occurrence UUID stays the processor correlation and idempotency key.
  After a timeout, later ticks make read-only status calls. The rule cap counts
  authorizations, including returns and unresolved attempts. A pending or
  ambiguous result blocks another run from the same checking account until it
  is resolved.
- The simulator stores its test debits, holds, credits and returns in dedicated
  tables. Dwolla Sandbox uses paired transfers. Both verified legs must succeed
  for settlement. If one leg may have succeeded and the other failed or cannot
  be verified, the occurrence stays under review and preserves its reservation.
  The worker rechecks settled Dwolla Sandbox transfers daily for 65 days for
  later returns.
- Pause a single rule in Goals. For an operational pause, set the workspace's
  program `active` field to false and keep the processor worker running for
  reconciliation. Disabling the adapter stops provider calls, including
  reconciliation, until it is enabled again.

The processor contract requires verified, distinct funding sources of the
same customer, source-specific availability, a stable key and dispatch
deadline, and status lookup by the occurrence key. The adapter receives opaque
references, verified generations and approved amounts. Provider secrets stay
at the worker. Provider references stay out of client responses and logs.
[Processor interface](../supabase/functions/savings-transfer-worker/processor.ts)

Plaid activity sync can track an account. The separate Plaid Transfer product
uses a platform-ledger and funding-account model. Mintea's existing Plaid
connection does not establish authorization for consumer bank-to-bank debits
and credits. [Plaid Transfer documentation](https://plaid.com/docs/transfer/) · [Plaid Transfer API](https://plaid.com/docs/api/products/transfer/initiating-transfers/)

Dwolla Sandbox uses its dedicated Sandbox API host. Its integration needs a
verified personal Sandbox customer, two verified test bank funding sources and
an eligible Bank Balance Check result for the checking source. A server
operator must obtain and verify the funding-source IDs before enrollment.
[Dwolla developer documentation](https://developers.dwolla.com/docs/)

## Isolated local exercise

Run the migration and worker harness from the root. It creates its own
synthetic users, testing enrollment, reservation, the scheduled worker,
timeout reconciliation and ledger isolation without connecting to a bank.

```sh
node --experimental-strip-types --test tests/automatedSavingsMigration.test.mjs
```

For a local UI exercise, start an isolated Supabase CLI project and connect the
app to its loopback URL. Create a synthetic Mintea user and two owned, manual
USD **Cash or bank** accounts. Use only synthetic names and amounts.

Via the local database console, set the psql variables `household_id`,
`user_id`, `checking_id` and `savings_id` to those local fixture IDs. Then
classify the two fixtures and provision their bindings as the local database
operator.

```sql
begin;
update public.households set plaid_environment = 'sandbox' where id = :'household_id';
update public.accounts
set subtype = case when id = :'checking_id' then 'checking' else 'savings' end
where id in (:'checking_id', :'savings_id') and household_id = :'household_id'
  and owner_user_id = :'user_id' and type = 'depository' and currency = 'USD'
  and is_manual and plaid_item_id is null and plaid_account_id is null;

insert into public.automated_savings_programs (household_id, provider, active)
values (:'household_id', 'simulator', true);

insert into public.automated_savings_bindings
  (account_id, household_id, owner_user_id, provider, customer_reference, funding_reference, verified_until)
select id, household_id, owner_user_id, 'simulator', owner_user_id::text, id::text, now() + interval '30 days'
from public.accounts where id in (:'checking_id', :'savings_id')
  and household_id = :'household_id' and owner_user_id = :'user_id'
  and is_manual and plaid_item_id is null and plaid_account_id is null;

insert into public.automated_savings_simulator_accounts (account_id, available_cents)
values (:'checking_id', 100000), (:'savings_id', 0);
commit;
```

Serve the worker with `MINTEA_SAVINGS_SIMULATOR_ENABLED=true` and a distinct
local `MINTEA_SAVINGS_WORKER_SECRET`. The simulator also requires a local build
and the Supabase CLI gateway or loopback URL. Invoke the worker once to record
its heartbeat, then link the savings account to a private synced goal and use
the goal to review and authorize a schedule. Future
ticks execute due dates and reconcile outcomes. The Node harness uses fixture
dates to exercise due occurrences immediately.

Dwolla Sandbox is separately disabled by default. It requires
`MINTEA_DWOLLA_SANDBOX_ENABLED=true` and server-side Sandbox keys, plus a
`dwolla-sandbox` program and current verified bindings for its synthetic
customer and account IDs. It uses the same application enrollment and review
flow. Provisioning those Sandbox resources and testing with Dwolla's network
requires an authorized Sandbox operator.

A live rollout needs an approved processor relationship, production account
and consent enrollment, applicable compliance and disclosures, and tested
financial operations for returns, partial settlements and customer support.
The current schema and worker accept only test providers.
