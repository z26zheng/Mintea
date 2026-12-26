# Assisted bill cancellation and negotiation

Choose **Open cancellation guide** in Bills → Subscriptions or **Open
negotiation guide** in Bills → Manage. Both buttons also appear if bill
schedules are unavailable. You can open the guides in Help while signed
out under **Can Mintea cancel a subscription for me?** and **How do I ask
for a lower bill?**

In Search, “stop a subscription” opens cancellation steps. To check an
existing request, search for “cancellation request status” or “negotiation
request status” to open your private history. Opening these screens leaves
the service and your Mintea schedule unchanged.

Use the searchable provider directory and copy or save a request template
without tracking a bill. The templates leave account details for you to
provide directly to the biller and include a checklist for saving written
confirmation or quotes privately. Use the provider or app store on your
receipt and confirm changes directly with them.

After reviewing the template, download it in your browser or choose a
destination in the iOS or Android share sheet. The plain-text files are
`mintea-cancellation-request.txt` and `mintea-lower-price-request.txt`.
Saving a file leaves the tracked bill unchanged. Mintea sends no message
to the provider. Keep any copy you edit with your details private.

For an eligible tracked subscription, open **Cancellation options** and
record the effective date after the biller confirms it. For a tracked bill,
open **Compare prices → Prepare to negotiate** for official billing links,
a script and a price target when enough terms are available. These tracked
flows also offer request templates. [Compare prices](roadmap/P4-recurring-bills.md#compare-prices-and-savings)

## Choose a calendar follow-up

Both guides offer **Plan a calendar follow-up** in public Help and while
signed in. You can use it without a saved bill or concierge access. Choose
a future date and review it, then download the file in your browser or
save or share it through the iOS or Android share sheet. Import the file
yourself to add the event.

The file is named `mintea-personal-check-in.ics`. It contains one all-day
event titled **Personal check-in**, marked private. It contains no provider
or bill names, account details, amounts, notes, or alarm. Anyone who can
open the file can read it. The destination calendar controls visibility
and reminders after import. Mintea creates the file on your device and
keeps the check-in outside the bill and request records.

## Check and track concierge requests

Contact the provider directly for cancellation or a written quote. If you
want help, choose **Optional concierge help** from the tracked bill’s
cancellation or negotiation flow. It checks coverage and keeps the provider
directory and request template available. Concierge intake starts disabled
and requires a verified, enabled provider and an on-duty concierge. Each
request requires separate authorization and appears under **Bill requests**.

The concierge works through the provider’s verified billing channel. In a provider-supported process, a concierge can initiate a handoff for the owner to verify and finish directly. If the provider requires the customer to begin, the concierge supplies the verified next steps. For negotiation, the concierge asks for a nonbinding quote in the schedule’s currency and reports the full terms. The owner decides and confirms any change directly with the provider.

When a private request needs attention, Bills shows **Review bill requests**.
Open it to see requests with a reply, paused service, or permission that
has ended. The button shows no provider, amount or case count. The list
checks older pages until it finds a match. If the check stops, use **Load
older requests** to continue. **Show all requests** brings back the full
history and both templates. A plain **Bill requests** button is also
available when the automatic check cannot confirm the status.

Use **Bill requests** to check status, see what the concierge did, withdraw permission, or record what the provider confirmed. Outcomes update request history. After recording a confirmed cancellation or accepted offer, use the link from the request to review the tracked schedule. A cancellation effective date still goes through the schedule’s confirmation step. Review a negotiated price alongside the next bill before editing the recurring schedule.

Search for **Find cancellation steps** or **Prepare to negotiate a bill**
for self-service guidance. Choose **Bill requests** to open your history.
When two requests have identical names, types, dates and
status, the list and detail show the submission time in UTC. Ties in the
same second include a request number. **Close without a provider outcome**
ends permission and leaves the recurring bill as scheduled.

## Self-service provider directory

Public Help, cancellation options, negotiation preparation, and the concierge fallback offer a searchable directory for common U.S. billers. Guide selection uses the biller you choose and is independent of concierge coverage. When a provider is missing, use the billing channel on the receipt.

The [guide catalog](../packages/core/src/domain/billProviderGuides.ts) covers direct streaming subscriptions, app stores, internet and TV, wireless, and other subscriptions including software, gaming and memberships. Each entry links to the biller’s own public instructions or billing help. Sources were checked on December 22, 2026 via unauthenticated HTTPS document requests and visible article titles. When updating entries, verify the canonical destination and its guidance. Keep customer details, query parameters, sign-in destinations, direct action endpoints, and provider messaging links out of the catalog.

## Availability and operation

Intake and desk work start disabled. The migration seeds one disabled setting and no providers or staff. There is no external vendor, scheduled job, messaging integration, or payment integration. This first version supports monthly quotes with a verified fixed price, currency, taxes, fees, intro rate, term, renewal, and offer deadline. A provider that can’t confirm all material terms can still receive a verified next-step handoff.

Before enabling a provider, a maintainer verifies their jurisdiction, supported currency, official HTTPS billing/support page, and permitted process for an assistant. Keep the provider runbook in the private operations workspace. It should include the public entry point, known handoff phrases, how the owner verifies directly, and whether the provider accepts a Mintea reference. Configure a separate provider row for each region or billing channel where the process differs.

Use a dedicated Mintea staff identity with verified MFA and ordinary client credentials. A maintainer who can administer the database provisions staff and provider rows. The following setup uses synthetic data in an isolated environment.

```sql
insert into bill_concierge.staff (user_id, enabled)
values ('00000000-0000-4000-8000-000000000001', true);

insert into bill_concierge.providers
  (id, name, market, url, channel, currencies, cancellation, negotiation, enabled)
values
  ('example-ca', 'Example ISP', 'Canada', 'https://support.example.test/billing',
   'support', array['CAD'], true, true, true);

update bill_concierge.settings set enabled = true where singleton;
```

After signing in with MFA, open **Settings → Tools → Service desk** and start a shift. Only authorized staff see the entry. The desk shows available cases and current assignments. Leaving the screen or backgrounding the app drops desk data and drafts from view, and returning rechecks access. An availability lease lasts four hours, is tied to the verified Auth session that started it, and may be renewed. Ending the shift, signing out, or starting a shift from a different session stops desk work from the old session. An assignment becomes available for another concierge when its lease ends or its assigned concierge goes off duty. A concierge on a new shift can resume the assignment if nobody has reclaimed it. The assignment lease lasts up to 24 hours. Use Release request if you want to return work to the queue while you are still on duty. Each staff member can hold 12 current assignments. Intake allows one open request per tracked bill, five open requests per owner, and up to 50 cases waiting for concierge work. Keep coverage sufficient to review the backlog before consent expires.

Update `settings.enabled` to pause intake and desk work. Existing owners can always read and close their requests while signed in. Deactivate a provider to cancel operator access to that provider’s cases. Changing its public support channel or market also invalidates prior provider scope. Removing a staff member from the allowlist blocks their desk reads and writes.

## Concierge procedure

1. Check the desk in a verified MFA session, start a shift, and claim an available case. Use **Check contact scope** immediately before any provider contact. A fresh scoped check shows the approved provider channel and separate reference as text. Use your organization’s approved contact channel outside the desk. An assignment can expire or be withdrawn while a human is working outside Mintea.
2. Use the approved public provider channel from the case. Introduce yourself as Mintea concierge, explain the scoped request, and ask for the approved owner handoff or nonbinding quote. If the provider can attach a reference, use the case’s separate `MT-…` reference and ask the provider to tell the owner where to enter or mention it. The reference identifies a request and grants no access. The provider must verify the owner directly and wait for the owner to confirm any change.
3. Record provider contact only after it happens. If the right process requires the owner, publish the verified steps or the owner-required handoff. Staff have no customer account identifier, personal contact details, or login information. Ask the owner to contact their provider directly if the provider requires any of that information.
4. Verify a quote against the provider’s written terms before publishing it. The recurring and one-time figures must include taxes and required fees. Record the maximum early exit fee separately from the full-period total. Send the limitation if material conditions cannot be represented by the supported price, service, and term fields. Sign-up restrictions, service credits, rebates and plan changes that alter the cost outside these fields need direct review with the provider.
5. Stop work when the owner withdraws or closes the case, consent expires, the assignment expires, or the app reports that the case is unavailable. The desk has no path to publish a cancellation confirmation, accept an offer, edit a schedule, or represent the customer in a signed agreement. The owner records the outcome only after personal confirmation with the provider.

These steps involve humans. The provider can deny a handoff or quote, and an external conversation already in progress cannot be recalled through Mintea. The owner sees the service limit and can use the provider directly.

## Desk API

Use the signed-in Supabase client from a session with a current `aal2` JWT and matching Auth session. A roster entry and verified session are required on every operator RPC. The desk uses the user’s session instead of a service key. Staff cannot access their own cases through the desk.

| RPC | Purpose |
| --- | --- |
| `assisted_bill_staff_access()` | Returns current staff eligibility as a boolean. No case data is read for Settings discovery. |
| `assisted_bill_staff_prepare_contact(p_case_id uuid, p_revision integer, p_reference text)` | Rechecks the current assigned concierge, active shift, exact case revision, scope, lease and reference. Returns a contact review bound to the earliest scope deadline or five minutes. |
| `assisted_bill_staff_shift(p_on_duty boolean)` | Starts or ends a shift. Returns the UTC shift end, or null when off duty. |
| `assisted_bill_staff_queue()` | Returns `{available_until, intake_enabled, queue, assigned}`. Off-shift or paused desk sessions have empty case lists. |
| `assisted_bill_staff_case(p_case_id uuid, p_revision integer, p_request_id uuid, p_action text, p_result jsonb default null)` | Makes a revision-checked transition and returns the case ID. Reuse the request ID and exact arguments after an uncertain response. Refresh the desk after stale, reassigned, or revoked responses. |

Case rows expose case ID, revision, kind, provider public name/market/channel/URL, the separate handoff reference, currency, queue status, creation and expiry timestamps, assignment expiry, and whether provider contact has been recorded. The queue may contain a case in `working` state if its prior assignment can be reclaimed. Case records are projected explicitly. Owner names, ledger and account identifiers, schedule names, personal contact information, and the owner’s comparison baseline are outside the desk response.

| Action | Payload and transition |
| --- | --- |
| `claim` | Null result. Claims an eligible case and makes it `working`. |
| `provider_contacted` | Null result. Records actual provider contact once per assignment. |
| `release` | Null result. Returns an assigned case to `queued`. |
| `cancellation_steps` | `{next_step}`. Moves the case to owner review. The value matches the verified channel. Use `cancel_online` for `online`, `contact_support` for `support`, or `store_subscription` for `app_store`. |
| `quote` | Uses the fixed fields below. Moves a negotiation case to owner review. |
| `unavailable` | `{reason}`. Reports `provider_declined`, `owner_required`, `no_eligible_offer` (negotiation), or `terms_unverified`. The owner controls closure. |

Quote fields are `monthly_cents`, `intro_cents` (null for no introduction), `intro_months` (zero for no introduction), `setup_cents` (combined one-time charges), `exit_cents` (maximum early exit fee), `commitment_months` (zero for month-to-month), `expires_on` (inclusive UTC YYYY-MM-DD), `renewal` (`month_to_month` or `ends`), `service` (`same`, `reduced`, or `bundle`), and `verified_terms: true`. Use provider-confirmed calendar dates and integer amounts. The expiry must fall between the current UTC date and 90 days later. Intro and commitment periods are bounded to 36 months. The app calculates an all-in total for 12 months or the longer commitment. If the service ends at a fixed date, the app totals that exact term. The summary lists the conditional maximum exit fee separately. It shows a recorded-baseline comparison only for a monthly schedule and the same service.

## Ownership and lifecycle

The owner RPCs verify the current Mintea session. Intake also checks the current household, member instance, exact schedule revision, owned visible account when linked, provider snapshot, enabled service, and staff coverage. A saved shared schedule gives a reader no permission over the owner’s requests. Mintea sends intake fields only after explicit versioned consent. Desk access ends when scope changes, the request expires, or the owner revokes permission. Scope changes include account or schedule changes, leaving and rejoining a household, pausing the service, or changes to the provider’s supported process.

The requester can still see private history when the bill was removed or the household changed. New intake links to an existing active request for that bill, including cases outside the first history page. Comparisons use the recorded schedule at intake. Pending account deletion suspends concierge access immediately. Completion of database deletion removes the owner’s cases and events and any staff roster entry. Auth deletion also cascades to those records. The app collects no provider credentials, payment details, customer number, attachments, or arbitrary staff or customer notes. Save reference numbers and written provider confirmations privately on the owner’s device. Verify end-to-end provider workflows with authorized fixtures before opening intake for that provider.
