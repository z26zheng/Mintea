[← Roadmap index](../PRODUCT_ROADMAP.md)

# P6 — Family accounts and household collaboration

**Shared money** opens the current Family balances and the posted activity
behind them. Choose **Account sharing** to control visibility, **People** to
check membership or **Invitations** to manage outstanding links. Members can
see each other’s sign-in email, role and any display name.

**Join a family** lets someone review a received invitation. New web links
use a URL fragment so the invitation token stays out of HTTP requests to the
website. Older links still open. If the email shown is wrong, use **Switch
account** and confirm. A pasted invitation stays in memory through password
sign-in and two-factor verification. On the web, Google or an email link may
require pasting it again. **Check invitation** previews a change. Joining
requires a separate confirmation.

If you open an invitation while an account switch is interrupted, choose
**Retry account switch** on that screen. Mintea keeps the invitation in
memory through the switch and opens a blank form. Sign in with the invited
email to review the invitation. If you leave that screen or reload the
form, reopen the original invitation if needed.

If the connection fails before joining, reconnect and check the invitation
again. If the reply is lost after confirmation, choose **Check join
status**. This reads the invitation without sending another join request.
A completed join shows the family name. A late reply can refresh membership
for the original login but cannot move a different reader to the dashboard.

Verified non-owners can leave when they have no dependent records. Moving
financial history between households remains planned.

The development branch rechecks eligibility on acceptance. A populated source
household stays intact when a join is blocked. Eligible users carry personal
synced goals and saved reports across an invitation. Review account visibility
after joining. The bank connection owner's phone remains private even when
another member can see the account.

### Access after removal

The [live account policy](../../supabase/migrations/20261221050000_hide_removed_account_records.sql)
excludes removed accounts and merged source rows. Their former Family
readers lose access to the balance, limit and any history left on those
rows. The connection name cannot remain visible solely because of that
former sharing. History moved to a surviving account follows that account’s
visibility. Hiding an active account from lists keeps its existing access.

An owner can still review an eligible removal or merge through the private
history tools. Recovery restores a manual account as private. To share it
again, review the current readers. Existing exported copies cannot be
withdrawn by changing visibility.

"Family" is the customer-facing name for the existing `household` data boundary.
A solo user already has a family of one. Enabling Family Sharing adds members to
that household, while each bank or manual account keeps an individual owner and
one of two visibility settings:

- **Family** — every active member may see the account, its balances and its
  past and future transactions. People who join later gain the same access.
- **Private** — only the account owner may see it; it is excluded from every
  family-facing list, total, report, export, search result, notification, rule
  preview, and duplicate detail

Publishing a Family goal, report or bill schedule uses a separate recipient
selection. Receipt files, recorded sales and open purchase lots stay with
their owner.

### New accounts and properties

Manual accounts start at **Only me** and properties start at **Private**.
Choosing Family visibility identifies current members and lists the kinds of
records they can see. For a manual account, that includes the account and its
transactions. For a property, it includes the address, value and history.
Check **Share with current and future members** before saving. A solo reader
can share after reviewing what a future member would see.

Returning to private clears the confirmation. A membership change requires a
fresh review. The creation RPC checks the reviewed membership at the write.
Apply `20261221046400` before enabling the updated shared-creation flow.
Browser verification covered the manual account’s private
default, named audience and clearing the review on switching back.

### Family goals

Plan → Savings keeps private goals separate from **New Family goal**.
The creator chooses specific current members. Invitees see the name,
USD target, participant list and recorded contributions. They do not gain
access to anyone’s accounts, transaction history or private plans.
A contribution records an amount only. No money moves.

A participant can leave and remove their additions from the shared total.
Leaving the household also cuts off access. Rejoining does not reinstate
the previous invitation. The creator can stop sharing for everyone.
The archive rechecks access and progress, marks the reader’s contributions
and omits participant names. Apply `20261221011600` and `20261221041000`
before updating clients. A repeated contribution request that was already
recorded returns the existing receipt. If the contribution was subsequently
removed, the repeat reports removal and leaves the shared total unchanged.
Verify a concurrent contribution, a withdrawal and a departure during
export with two readers on staging.

### Family reports

From Reports, open Saved reports and choose Family. Review a name,
dates, currency, grouping, shared accounts and named recipients. Publishing
creates settings for a live view. It leaves personal saved reports and
the account archive private. No transaction rows are copied or sent.

Accounts and recipients start unchecked. A saved account filter narrows
the choices. Publication fails if any selected recipient’s membership has
changed. Install `20261221010800` before enabling publication. Older
clients cannot publish to an implicit audience.

Access depends on current membership and the continued availability of
all selected accounts and filters. New members receive no past reports.
Leaving and rejoining does not restore access to old publications.
The publisher can withdraw a view, including one with unavailable filters.
Rehearse withdrawal with a second client open and verify renewal, lost
membership and reauthentication.

### Family bill schedules

Bills stay private until their owner chooses an eligible manual schedule
in **Family bills**, reviews the due date and names the current recipients.
The read-only view contains the bill name, amount, currency, frequency and
next scheduled due date. Recipient access is separate from account and
transaction access and does not affect private exports, forecasts or alerts.

The server rechecks the schedule and named audience before publication.
Editing a schedule or its date marks invalidates the existing share, even
if the values later revert. Newly joined and returning members receive no
earlier schedules. Owners can stop sharing, and each reader can dismiss
their own access. Applying migration `20261221032000` leaves all existing
schedules private.

### Joining with retained plans

The recipient checks the invitation before accepting. The review shows
the destination, role, counts of personal goals and reports, and any
blockers in the signup household. If eligibility changes, review the
invitation again. Migration `20261221014600` verifies the reviewed state
during acceptance. A review alone leaves both households unchanged.

An otherwise empty household may still hold private caps whose tags were
deleted or an open Family goal whose last participant has left. Accepting
an invitation in this state would delete those records. Migration
`20261221013420` blocks the join. Staying in the current household keeps
the plans. To proceed, a cap owner can choose the correct month in
**Budget → Tag plans** and confirm **Remove plan** on the unavailable tag.
A goal creator can use **Plan → Savings → Family goals → Stop sharing**.
Reopen the invitation to retry. Other existing-data checks still apply.

### Account views

**Shared money** includes Family-visible accounts only. In personal ledger
views, members see those shared accounts plus their own Private accounts.
Reports offers its own scope controls. A common Family/My switch across
all financial surfaces remains planned.

The initial product promise is: **share the accounts you choose, keep the rest
private, and count each known real account once.** Privacy is enforced by the
database and inherited from the account; it is not a client-side filter.

| Situation | Family-account behavior |
|---|---|
| A current solo user | Their existing household is their family of one. |
| A user sets up Family Sharing | **Account sharing** offers a review for all Private accounts or individually selected changes. The existing account settings keep their current visibility until the user confirms. |
| An invited new or empty user | They join the target family and can review each account's visibility after adding it. Their automatically created empty household is removed. |
| An invited user with existing accounts or bank connections | The join is blocked and the original household stays intact. Reviewed migration with per-account visibility is planned. |
| The same real account exists twice | Use the existing duplicate review for eligible accounts. Detecting and resolving duplicates during a populated-household join is planned. |
| A member wants to separate | **People → Separation review** explains which records need attention and offers eligible verified non-owners a two-step exit that keeps their Mintea sign-in. |

## P6.1 — Family sharing and account privacy

- **Shipped** — family setup and renaming in Settings, backed by the existing
  `households` row rather than a new parallel account type
- **Shipped** — secure, expiring, revocable email invitations that work whether
  the recipient signs up first or signs in first
- **Shipped** — owner and member roles: owners manage membership and ownership;
  members can use and edit Family-visible financial data; neither role can read
  another member's Private accounts
- **Shipped** — an account owner and `family` or `private` visibility setting on
  every linked, manual, property and debt account, enforced by
  `current_visible_account_ids()`
- **Implemented** — a private default for new manual accounts and properties,
  with [explicit Family consent](#new-accounts-and-properties) when sharing
- **Implemented** — an owner can review an individual visibility change from
  Account details, using the same impact and confirmation flow as Family
- **Shipped** — an empty-household join that atomically moves the recipient's
  membership and profile to the target family and disposes of the bootstrap
  household created at sign-up
- **Implemented** — Family opens to **Shared money**, with current signed balances,
  posted money in and out, and exact transaction drilldowns from Family-visible
  accounts in the current household. Choose this month or last month in the
  household’s reporting time zone. Each currency is shown separately.
- **Implemented** — **People** identifies the signed-in member and their role.
  Active invitations have their own section. Account owners can select one
  or several accounts for a confirmed visibility change under **Account sharing**.
- **Implemented** — first-time Family setup explains account access before inviting
  someone. Owners can review every Private account at once or choose individual
  changes. The preview shows the institution when available, account type, last
  four digits, current balance, and how many other members are affected.
- **Shipped** — member attribution for Plaid connections and manual accounts;
  only the connection owner can reconnect, disconnect, or change the visibility
  of accounts from their bank authorization
- **Implemented** — impact previews count posted, pending, hidden and split
  activity, balance snapshots, account rules, manual positions, and property
  details on the reader's own selected accounts. They explain future access and
  how Shared money and other members' reports may change.
- **Implemented** — confirmation updates the selected accounts together only
  if their versions, current visibility and family audience match the review.
  Changed accounts or membership require a fresh review.
- **Planned** — choose visibility while moving existing accounts from a populated
  household during invitation acceptance
- **Planned** — extend the explicit Family and My views across dashboard,
  accounts, transactions, reports, budgets, net worth, search, export, and notifications

Shared balances show current account values, with debts reducing the net balance.
**Gross money in**, **Gross money out** and **Net flow** cover the selected
dates and currency. Open a total to see the transactions behind it. Gross money
in includes spending credits and gross money out includes income reversals.
Reports deducts each adjustment from the corresponding spending or income figure.
Pending or hidden transactions, transfers and covered split parents stay out of
the shared totals. Eligible split children appear in the drilldown.
Family checks current membership and account visibility on opening or
returning to the screen, periodically while open, and again after loading
period activity. Making an account Private removes its balances and history
from Shared money. The owner keeps access in their personal views.

P6.1 invitation acceptance covers eligible households without an existing
ledger to move. Full financial-history migration belongs to P6.2.

An empty-household join uses the **Join family** confirmation. The server locks
the household and checks for saved resources and changes to the signup category
tree before moving the membership and profile. A household with accounts
(including removed accounts), Plaid connections, rules, tags, budgets, or bills
stays in place. Private savings goals, recurring contribution plans, saved
reports and saved Activity searches move with their owner. The review counts
searches whose filters may need updating after the move. A search change
requires a new review. Personal plans on the joining device stay with the signed-in user.
Native device plans written by an older app are carried forward when opened
from their original household or when joining from that device.

Account deletion has a separate confirmation. A sole member can delete their
account and household. In a shared household, a member can delete their Mintea
identity and their own private records while other members keep the household
and its shared history. The last owner must appoint another owner first. If the
departing member owns shared accounts or history, they must resolve that
ownership before confirming deletion. A preflight gives the user the current
outcome. After confirmation the server records each Plaid disconnection,
rechecks household scope, commits the database cleanup together, and removes
the sign-in identity. A retry can resume at the unfinished step.

## P6.2 — Join and proactively deduplicate

- **Planned** — a pre-join preview showing the source household's accounts,
  connections, transactions, properties, rules, categories, plans, and history
  that will move, plus the Family or Private visibility selected for each account
- **Planned** — an explicit, server-side migration of all household-scoped
  records to the target family while preserving each account's owner and chosen
  visibility, with an auditable result and no client access to Plaid tokens
- **Planned** — deterministic migration mapping: match system categories by
  system key, coalesce unambiguous case-insensitive merchants and tags, and show
  category, rule, and budget-plan conflicts for review instead of copying a
  second default tree or silently overwriting a plan
- **Planned** — an automatic duplicate scan as soon as both account sets are
  available, before the joined family dashboard is activated; no separate trip
  to Settings is required to discover known duplicate accounts
- **Planned** — an in-onboarding duplicate review spanning both members'
  accounts and reusing P0's conservative candidate rules, dry-run summary, and
  one-to-one transaction reconciliation; every high-confidence candidate must be
  classified as distinct or merged before joining finishes
- **Planned** — privacy-preserving duplicate handling: trusted server code may
  compare all candidate accounts, but a Private account's identity, balance, and
  transactions are never disclosed to another member; a confirmed merge adopts
  the more restrictive visibility unless the account owner explicitly shares it
- **Planned** — two-owner consent when a candidate spans accounts owned by
  different people; each person sees their own account plus only non-sensitive
  context about the match, and either person may classify it as distinct
- **Planned** — idempotent retry and recovery behavior so an expired invite,
  repeated tap, or interrupted migration cannot produce two memberships,
  orphaned households, or double-counted history
- **Planned** — the case where **both households are already paying**: two live
  subscriptions arrive at one household, on two different store accounts. The
  preview must say which survives and what happens to the other, and the join
  must not complete leaving both billing. See
  [P12.4](P12-subscriptions.md) for the reconciliation mechanics — this slice
  owns the moment that creates the situation
- **Planned** — an application-level single-membership guard: the join moves a
  `household_members` row inside one server-side transaction rather than adding
  a second, asserts the invariant before returning, and is covered by a check
  that reports any user holding two memberships
- **Planned** — refusal of a join whose two households disagree on
  `plaid_environment`, checked before any preview is offered and stated in plain
  language rather than as a validation error
- **Planned** — a transfer-candidate scan across the combined account set once
  migration completes, reusing P0's exact-opposite, same-currency,
  seven-day-window rules, so transfers between two members' accounts stop
  counting as income and spending
- **Planned** — visibility-aware transfer suggestions: a candidate is offered
  only to a person who can see both sides, so a pair spanning a Private and a
  Family account is never surfaced to anyone but the private account's owner

During the planned join, the scan should recommend a surviving connection and
require an explicit distinct-or-merge decision for every high-confidence
candidate. The merge keeps unique history and archives confirmed overlap before
the combined Family view becomes available.

Transfer pairing is the quieter half of the same reconciliation. Candidates are
scoped to one household today, so a transfer from one partner's checking to the
other's savings is invisible while they are separate and pairable the moment
they are not — money moving between two members currently reads as one of them
earning and the other spending. Joining a family is therefore the point at which
that whole class of miscount becomes fixable, and the same joined data makes it
more visible: shared budgets and reports inherit every unpaired transfer.

The environment guard is a smaller rule with a worse failure mode. Because
`plaid_environment` sits on both `households` and `plaid_items`, a join across
environments would migrate sandbox Items into a production family and quietly
break the invariant that environment is a property of the household. Refusing
the join is the only safe answer; there is no partial migration worth offering.

## P6.3 — Quit a family safely

**Separation review** is under **People**, with a shortcut in **Account sharing**.
It lists the current reader’s records and Family dependencies and links to
the relevant controls. It returns no account names, balances, other readers’
private records, or provider details. Opening it makes no changes.

### Self-service eligibility

A verified non-owner can leave when another owner remains and the member
has no accounts, including hidden, removed and merged accounts, bank Items
or unfinished bank work. Private server records, account-specific alerts,
receipts, history and review dependencies, Family reports or goals tied
to the member, and in-flight notification delivery also block departure.
The review explains the affected area and links to it where available.
Request help when records need a supported move. Members with dependent records keep their current membership and history. Other members’ owned accounts and
the existing Family ledger remain in that Family.

**Review leaving Family** shows the side effects. **Confirm leaving Family**
rechecks the membership, Family settings, delivery state and eligibility
inside the write. Mintea creates a personal workspace with default
categories and preserves the reporting currency, time zone and bank
environment. It keeps the member’s sign-in and plans saved on that device.
The departing member loses Family access, pending Family alerts for them
are suppressed, and their old device registrations are revoked. Remaining
members receive a generic member-left notice. Earlier deliveries and
saved exports stay with their recipients.

The write is atomic. A transaction-scoped lock coordinates writes in
the Family being reviewed. A concurrent write prompts a retry. A completed
request can return its original personal workspace without creating
another one. The original sign-in must verify membership again. An
active client cancels any older access check and blocks the former
Family view while checking. A background or renewing client waits for
normal activation. When membership changes, the new cache keeps the
person’s latest device plans. Only the uninterrupted separation review
opens Overview. A late reply cannot move someone else away from their page.

Leaving also closes the departing member’s old inbox items. A snooze or
read marker from the old Family cannot mute a new alert in the personal
workspace. Delivery history stays with the original notice. Other members’
inboxes and the departing member’s channel preferences are unchanged.

Apply migrations `20261221015300`, `20261221020200`, `20261221025000`,
`20261221026100` and `20261221033000` before deploying the client. The last
two protect departure receipts and retire earlier alerts for members who
are still absent. Verify a revoked view, interrupted confirmation,
previously enrolled device and subsequent identity deletion on staging.
Repeat with someone who has already rejoined the same Family.

### Later departure work

- **Planned** — before a billing owner leaves, explain which household keeps
  automation, how to manage renewal with the store and when paid coverage
  ends. Preserve free access, private data boundaries and verified paid time.
  Resolve competing subscriptions with their payers. A Family role change
  cannot transfer a store purchase. See [P12.4](P12-subscriptions.md#p124--lifecycle-mechanics).
- **Planned** — a departure preview showing which owned accounts, connections,
  transactions, properties, and history will move or stay before confirmation
- **Planned** — Private accounts always move with their owner into a newly
  created family of one, together with their balances, transactions, splits,
  properties, and directly dependent history
- **Planned** — for each Family-visible account owned by the departing member,
  a choice to **Take with me** or transfer stewardship to a consenting remaining
  member; take is the default, and no live bank connection is copied
- **Planned** — deterministic remapping of categories, merchants, tags, rules,
  and plans needed by moved records without exposing financial data belonging to
  members who remain in the former family
- **Planned** — safe repair of cross-boundary relationships such as transfer
  pairs, splits, review assignments, and duplicate metadata when one account
  moves and its counterpart stays
- **Planned** — immediate revocation of former-family access after the atomic
  departure succeeds; the departing user lands in their new My view with their
  selected data intact
- **Planned** — owner transfer before an owner can leave a multi-member family;
  a sole remaining member simply returns to a family of one
- **Planned** — owner-initiated member removal through the same separation path:
  the removed member's owned accounts move to their new family of one by default,
  and the family administrator never receives access to their Private details

For a future departure that supports moving accounts, moved accounts disappear from
the former family's current and historical views. An account transferred to a
remaining member stays in the family and does not appear in the departing
member's new household.

## P6.4 — Coordinate across shared accounts

- **Implemented** — record who spent or received money on a Family-visible
  entry. Account ownership stays separate. The whole entry has one attribution,
  which its split allocations inherit. In Shared money, open **My attributed
  activity** to filter in the database before paging. Hidden entries,
  transfers and Private accounts have no attribution in this view.
- **Implemented** — changes require a current transaction, account, membership
  and attribution revision. Making an account Private clears its assignments.
  Sharing it again starts unassigned. A member leaving also clears their
  assignments. Posting against the original transaction keeps its attribution.
- **Planned** — owner filters across all Family-visible data
- **Implemented locally** — open a shared transaction that needs review
  and choose **Assign reviewer**. Current owners and members can select
  one reviewer, change that choice or clear it. **Assigned to me** filters
  the database before pagination. Choosing a reviewer leaves spending
  attribution, ownership and everyone else's access unchanged.
  Reviewing the original transaction, hiding it, moving it to a transfer
  or ending Family visibility clears the assignment. Sharing again starts
  unassigned. The editor checks the current roster, transaction, account
  and assignment before saving. Deploy `20261221011000` before the client.
- **Implemented locally** — **Account sharing → Sharing history** shows owners
  when they changed visibility for an account they still own in their current
  household. Each entry shows the eligible audience at the time and current
  visibility. Recording starts with migration `20261221014100`. The history
  retains the visibility change, time, and audience count. Account names come
  from the current account, and deletion, merging, or a change of owner or household
  removes its entries.
- **Planned** — broader activity history for membership, budget plans, and
  other high-impact shared-account changes
- **Implemented locally** — [shared goal journals](#family-goals) for selected members.
- **Planned** — shared budget assignments and explicit links from Family-visible
  transfers to savings contributions.

## Authorization, data, and exit rules

- A person has exactly one active family in P6. This preserves the current
  `profiles.household_id` contract and avoids an ambiguous family switcher;
  multi-family and advisor access are later products.
- That single-membership rule is enforced in the server-side join and departure
  operations, not by a unique constraint on `household_members.user_id`. A
  database constraint would be the stronger guard, and it is deliberately not
  used: it would foreclose the multi-family and advisor access named above, and
  removing it later is a migration on the table every RLS policy depends on.
  The rule is a product decision for P6, not a permanent property of the schema.
- Because that guard is not in the database, the join must **move** a membership
  row within one server-side transaction and never insert the new one before
  deleting the old. `current_household_ids()` returns every membership a user
  has, so a second row — even for the duration of a retry — makes every
  RLS-scoped read silently union two families across accounts, transactions,
  budgets and net worth. The failure is invisible rather than loud, so the join
  path also asserts single membership before it returns, and a periodic check
  reports any user holding two.
- One owner must always remain. Ownership transfer is explicit and confirmed;
  no role change, removal, or deletion may leave an active family ownerless.
- Every account has exactly one Mintea owner. Ownership records connection
  stewardship, not legal ownership at the financial institution; it can change
  only through an explicit transfer accepted by the new owner.
- Only the account owner may change Family or Private visibility. A family owner
  cannot override another member's privacy choice merely because they administer
  membership.
- Account privacy is inherited by balances, transactions, splits, properties,
  transfers, rules, reports, budgets, goals, search, export, notifications, and
  all aggregate SQL. A private account must not be inferable through totals,
  counts, institution lists, duplicate details, or error messages.
- Household membership is the first authorization gate and account visibility
  is the second. Existing household-only RLS is insufficient and must be replaced
  or extended with shared access helpers used consistently by tables, database
  functions, views, and Edge Functions.
- Plaid secrets remain in the server-only `plaid_item_secrets` table. A single
  Plaid Item may contain both Family and Private accounts, but only its owner can
  manage the connection and private account metadata cannot leak through it.
- A family has exactly one `plaid_environment`, and joining may never mix them.
  The column exists on both `households` and `plaid_items`, so a cross-environment
  join would leave sandbox Items inside a production family; the join is refused
  rather than partially applied.
- A transfer pair may only be suggested to someone who can see both of its
  accounts. Pairing is an account-visibility question before it is a matching
  question, and an unpairable transfer is preferable to a disclosed one.
- Joining and leaving both use explicit consent screens. Before joining, a user
  sees exactly which accounts become Family-visible; before leaving, they see
  which records move, stay, or require ownership transfer.
- Invitation acceptance, migration, role change, visibility change, deduplication,
  and departure run through server-authorized operations rather than directly
  client-writable ownership or membership rows.

## Explicit non-goals for the first family release

- Minor or dependent logins, custody workflows, and parental controls
- A financial-advisor portal or multi-family switching
- Merging two populated, already-shared families; P6.2 accepts only a
  single-member source household, so a person cannot unilaterally move another
  member's data
- Per-transaction privacy inside a Family-visible account; visibility is set at
  the account boundary so dependent data cannot disagree
- Automatic destructive account merges or transaction deletion without a
  reviewed candidate and explicit confirmation
- Copying household-global budgets, goals, or collaborative history into two
  households during departure; owned account data moves, shared planning stays
- Family billing, split payment responsibility, or separate premium entitlements

## Success measures and release gate

- An account owner can review all their Private accounts or select individual
  accounts. Shared money matches the confirmed selection. A new member only
  gains access to accounts whose owners set them to Family.
- Verify manual account and property creation with two members and an unrelated
  reader. Exercise a changed roster, a switch back to private and a retry after
  an interrupted response. Check that private records stay outside other
  members' lists, totals and archives.
- Direct queries, aggregates, reports, exports, search, and notifications expose
  zero metadata from another member's Private account.
- For a future populated-household join, show what will move before
  confirming. A failed or repeated attempt must preserve single membership
  and one copy of each record.
- In that future join, start duplicate detection automatically and require a
  decision on each high-confidence candidate before onboarding completes.
- An eligible member can leave, keep their Mintea identity and immediately
  lose access to accounts left behind. Future departure with owned accounts
  must also preserve the selected data.
- Measure invitation acceptance, Share-all versus selective-sharing choice,
  private-to-Family visibility changes, duplicate candidates and decisions,
  time to first shared dashboard, successful departures, two-member day-30
  retention, and authorization failures.

Invitation and visibility controls use the existing household and member tables.
Populated-household migration, duplicate review during joining and departure
with owned records remain gates for the full Family experience.
