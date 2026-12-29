# Credit center

## Get a free U.S. credit report

Open Help and look for **Where can I get a free U.S. credit report?** The
article and official link work without a Mintea account. In workspace Search,
choose **Get a free credit report**. The link opens the same public destination
for every reader and carries no Mintea account details. Consumers eligible to
request U.S. reports can request one from each of Equifax, Experian and TransUnion
every week. The official site handles identity verification and delivers the
report. Handle identity details and report files outside Mintea. A report shows
credit history. A credit score comes from a separate source.
[AnnualCreditReport.com](https://www.annualcreditreport.com/)

Choose **How to find your score** in Credit center, even if private history
failed to load. Search for “request my credit score”, “check my credit score
for free” or “free FICO score” to open the same Help article. “Request my
credit report” or “review my credit report” opens the official report guide.
“Record a credit report review date” opens your private journal. Both guides
are also available when signed out.
Search for “freeze my credit” or “dispute a credit report” for the bureau
options in Credit center. “Dispute a card charge” opens the separate issuer
guidance. Mintea does not submit disputes or place freezes.

“Current credit score” opens Help with ways to obtain a score.
“Latest saved score” opens your private history. Check the date, bureau
and model on the entry. On a phone, **Free reports and disputes** jumps
to the bureau section. Search for “dispute an error with Experian” to
open the official bureau links in Help.

Check your bank, credit card issuer or lender for a dated score. The
[Consumer Financial Protection Bureau](https://www.consumerfinance.gov/ask-cfpb/where-can-i-get-my-credit-scores-en-316/)
describes where to look. Opening Help sends no score or account details.

If optional test report access cannot be verified, choose **Retry test
report access**. The check reads test eligibility and any pending cleanup.
Your private scores and review dates use a separate service. Test controls
appear only when the server confirms access.

**Add a score** starts with an empty date, bureau and model. Once you have a
history, **Add another score** starts with the bureau and model shown above
the chart. Both are editable, and the score and date start blank. Choose
**Add for another bureau or model** for a blank form. Scores from different
lenders share a history when the bureau and scoring model match.

Check the exact name and range before entering a score. The FICO choices
are base scores on the 300–850 scale. For a Bankcard or Auto score, FICO
Score 10 T, a different range or an unclear model, choose **Other or
unknown**. Mintea keeps the other fields in the open form and pauses saving.
Check the issuer’s score details before selecting a supported model. A
number in range alone cannot identify the model.

Use the score date printed by the source, even when you received it later.
Choose **Today** only for a score
dated today. Editing starts with that entry’s saved source and date. On iOS
and Android, gather the score, bureau, model and date first. Switching apps
clears unsaved score entries.

If a score already uses the selected bureau, model and date, review the
saved and entered scores together. Choose **Back to draft** to review
what you entered, or **Edit saved score** to keep your entered value in
the editor for the existing entry. Choose **Save changes** to confirm
the correction. If the values match, **Done** closes the review without
adding another score.

## Private score history and review dates

Sign in and open **Credit center** from the sidebar, **More** on a phone, **Accounts**, or Search. Try “credit score” or “credit bureau”. Your manual scores and review dates are private to your Mintea identity, including in a shared household. The journal and official links work without a linked bank or provider enrollment.

- **Refresh saved history** reloads the scores and report review dates you recorded in Mintea. Check your lender or bureau for a new score.
- Copy a whole score from 300 to 850 that you already have from a lender or bureau. Use the date, bureau and model shown with that score. Supported models are VantageScore 3.0 and 4.0 and FICO Score 8, 9 and 10. If the source does not identify the model, ask before recording the score. Each row with an earlier score shows how many points you gained or lost, along with the earlier score and date. The comparison uses the same bureau and model, even when the earlier entry is on the next page. Equal scores show **No change**. Edit an entry to correct it. Changing the date, bureau or model can move the entry to another history.
- The chart shows the score date and how old it is. When you record scores from several sources, use **Score history by bureau and model** beside the chart to see the latest score from each source and open its history.
- **Compare scores** starts with the latest two dates in the selected bureau and model. With three or more entries, choose **Change earlier date** or **Change later date** to keep one score and replace the other. Use **Older scores** for earlier entries. Mintea puts the dates in chronological order and shows the point change from the earlier day. **Done** closes the comparison. Refreshing clears your selection. This uses saved scores only.
- Download your manual scores and review dates from Credit center as `mintea-credit-history.json`. Mintea checks for changes before handing the file to the browser or system share sheet. If any export details changed, review the updated entries and export again. Keep that file private. Account and transaction exports are separate.
- After reviewing a report, choose **Add review date** or **Edit review date** beside the bureau in **Free U.S. reports**. Select the day you reviewed it, from January 1, 2000 through today in your reporting timezone. Review the proposed change and confirm **Save date**. Expand a bureau for its official dispute, freeze and fraud alert instructions or to **Clear review date**. If Mintea cannot confirm a change, **Check latest** reads the saved date. If it differs from your request, review the current date before confirming again.

The [journal rules](../packages/core/src/domain/creditJournal.ts) and [database checks](../supabase/migrations/20261222120000_private_credit_journal.sql) allow up to 600 manual entries. Each bureau, model and date can have one score. On a conflicting edit, refresh before deciding which entry to keep. Review dates come from your own checklist. The public Credit center keeps manual entries and links to official resources. It does not retrieve real reports, provide credit scores, send credit alerts or determine lending eligibility. [Review date rules](../supabase/migrations/20261224110000_credit_review_dates.sql)

For saved scores and report reviews, **Today** follows your reporting time zone.
Mintea checks for time-zone changes when the workspace returns to the
foreground or reconnects and periodically while it stays open. If the
reporting day changes, Mintea checks the new date with the server and keeps
any date you entered for a score or report review. If your device reaches
midnight before the server, the journal uses the last verified date and
checks again about five minutes later. Check the date on the original
document before saving. When you choose **Today**, Mintea checks the
reporting day with the server before saving. A changed or unverified day
pauses the save. The draft keeps the original date so you can check it
against your source. If you explicitly enter an earlier date, Mintea
keeps it even after the reporting day changes.

If a save or removal loses its reply, check the latest entry before
trying again. A temporary network error lets you keep editing in the
same session. Refresh before exporting. Losing access to the journal or
switching accounts clears the private view. A fresh sign-in starts a
new workspace, even when the same person signs in again. On the web,
an unfinished score or review date can reopen after a tab switch shorter
than two minutes. Mintea first checks your current access and saved history.
The draft stays in memory, and any review-date confirmation starts over.
Leaving Credit center or changing access clears the draft. If you leave
Credit center, hide the app or lock it while Mintea is preparing a file,
return to the journal and start the export again. Returning to the screen
does not resume the earlier download. Files already handed to another
app stay under that app’s control.

## Estimate a card payment

Sign in and choose **Estimate a card payment** in Credit center. Enter the
amount owed, credit limit, three-letter currency code and a target from 0%
to 100% in whole numbers. You can use the calculator even when saved scores
are unavailable. For a card you track in Mintea, open **Accounts → Card usage**
and choose **Payment estimate** beside a verified balance. Check the date
and credit limit before entering a target.

For example, a $140.01 balance on a $100.03 limit needs a $110.01 payment
to get down to 30% or less. Keeping $30.01 would put you just above 30%.
Mintea rounds the allowed balance down to a whole cent. If you already
meet your target, the result is zero. You may still owe a minimum payment.

The estimate uses the balance and limit you see. Interest, new charges and
the balance your issuer reports can differ. Check your statement before
making a payment. Mintea sends no money and makes no score prediction.
Closing the calculator or leaving the screen clears the entries.

## Plan card check-ins

In **Credit center**, open **Card check-ins** and choose **Plan free
reminders**. Use a check-in to review a rarely used card, verify issuer autopay
or revisit a purchase you already planned. Planning is free. Mintea makes no
charges or payments and needs no payment card or linked bank.

1. Pick a first reminder after today on your device. Choose monthly, every
   three months, every six months or yearly. Review a year of dates starting
   with the first reminder. If a month is too short, the event falls on its last day and later
   dates return to the original day when possible.
2. Choose **Download reminders** on the web or **Save or share reminders** on
   iOS and Android. If you dismiss the chooser, you can reopen it using the
   same preview. If sharing is unavailable, you can download the file from
   Mintea on the web. If your phone saves the file but cannot import it, open
   `mintea-personal-check-ins.ics` in your calendar on a computer.
3. Import the file once. Each event is an all-day **Personal check-in** with
   a date and generic title. The file contains no card details, amounts,
   scores or built-in alerts. Mintea sends no notifications for these events.
   Choose alerts in your calendar after importing.

Check who can see the destination before importing. An online calendar may
sync the dates and titles to its provider. Your calendar provider controls
who can see the events, where they are stored and how alerts are sent.
Within the same visit, a date keeps its event identifier when you change a
plan and export it again. A later visit can give the same date a new identifier,
and calendar apps can handle repeat imports differently. Changes in Mintea
leave imported events in place. Use your calendar to edit or remove them.

## Plan the next review

Choose **Plan a report check-in**, pick a future day and select **Review
check-in**. Review the date, then download the file in a browser or use
the phone’s share sheet. Open `mintea-personal-check-in.ics` in your
calendar to add the all-day **Personal check-in**. Consider who can see
your destination calendar. The file contains no score, bureau, report
history or account details. Preparing it leaves the saved review date
alone and gives Mintea no access to your calendar.
[Calendar file](../apps/mintea/lib/creditCheckInCalendar.ts)

## Test reports

An approved tester can open the fictional report flow from Credit center. It starts disabled. The local simulator and Spinwheel Sandbox both require a time-limited tester entry, an active Sandbox household, a current second-factor session and a verified authenticator. The simulator works only against a local development server. The Edge adapter accepts only the Sandbox provider origin. [Spinwheel Sandbox](https://docs.spinwheel.io/reference/api-environments)

| Step | Expected behavior |
| --- | --- |
| Select and authorize | TransUnion or Equifax, VantageScore 4.0, one report and at most 15 minutes of access. A checkbox and a separate action are required. |
| Consent | The Sandbox shows the provider’s standard authorization separately from the explanation of the fictional test. Consent applies to the reviewed mode, bureau and current sign-in. Changing the bureau clears consent. A different sign-in can finish cleanup. Review a new authorization before starting another test. The local simulation has no SMS action. |
| Verify | A challenge lasts at most five minutes and allows up to five attempts. Mintea checks the deadline when sending the code and before accepting the reply. The local code is `000000`. Spinwheel sends a real text to the approved test number and presents its [End User Agreement](https://spinwheel.io/legal/end-user-agreement) before sending. |
| Request | The server reserves the pull before calling the provider. There is at most one request per 24 hours, including when the response is lost. Refresh reads the same request. It never initiates another pull. |
| Review | A verified summary can include a score, the provider’s file timestamp, factors and aggregate counts. It stays separate from manually saved scores. **Save available test PDF** requests the latest PDF for the test user. Check its bureau and date before relying on the file. |
| Exit | Leaving the screen clears the visible file and codes. **Revoke and close test access** withdraws access. Report actions remain unavailable while provider cleanup is pending. Choose **Refresh session status** to check or **Finish cleanup** to retry. Account deletion waits for cleanup. An exported copy survives withdrawal. |

If a test request loses its reply, choose **Refresh session status** and
then **Read existing test report**. This checks the original request without
starting a second pull. A [partial provider profile](https://docs.spinwheel.io/reference/get-user-profile)
may contain an older score even when the file is frozen. Mintea withholds
the score and PDF for a partial profile. When a read confirms the file is
pending, frozen or unavailable, the next access check hides a previously
opened summary. A complete verified report can still show its summary when
the provider omits the score, model or score date. Only a dated matching
VantageScore 4.0 and its factors appear.

Read and PDF operations use the existing request. The file’s created or
updated date describes provider file activity. The separate **Score as of**
date shows the date attached to the score. A complete profile can include
an older file or score, and the PDF can reflect a provider update after
you open the summary.

The [Spinwheel PDF endpoint](https://docs.spinwheel.io/reference/get-credit-report-pdf)
accepts a user ID without a bureau or file selector. The server issues
an opaque revision for the reviewed file, login session and grant. Mintea
requires the same revision and one complete matching report before and
after the PDF request. A changed file requires another review. Choose
**Read existing test report** to review it without a new pull. After a
temporary download failure the summary can stay open only if Mintea verifies
the same grant. Withdrawal, replacement, expiration or a failed access
check clears the view.

These checks cannot establish which file the PDF bytes represent or rule
out a temporary change between reads. Only fictional Sandbox users may use
this path. PDF download requires a server-only `MINTEA_CREDIT_REVIEW_SECRET`
of 32 random bytes encoded as 64 lowercase hexadecimal characters. Generate
it independently of provider, Supabase and cleanup credentials. With no
valid key, testers can still read summaries. After a key rotation, read
the existing report again before requesting its PDF. If a summary opened
before PDF support was available, choose **Read existing test report** to
check the file again. Older installed clients that cannot send a revision
must upgrade before downloading.

The three provider calls share 24 seconds of the 30-second download budget.
The 45-second action limit includes a final grant check and local access
verification before download or sharing. Leaving the screen, locking the
device or losing the session interrupts preparation. A remote change after
the last server response can race the handoff.

The client clears a report if it cannot reverify access, including after a withdrawal on another tab. The server sends private, non-cacheable responses. It persists consent, workflow and temporary provider identifiers. It does not add full files, codes, account numbers or scores from a provider to the manual journal. See the [request handler](../supabase/functions/credit-report/run.ts) and [provider adapter](../supabase/functions/credit-report/spinwheel.ts).

## Local rehearsal

Use a disposable local Supabase project at the [current release](RELEASE.md), a fictional user and an authenticator verified through that project. Bind the following psql variable to the local user ID. Verify the target before writing. This statement enrolls only an existing Sandbox member.

```sql
insert into mintea_credit.testers (user_id, mode, enabled_until)
select p.id, 'simulator', now() + interval '1 day'
from public.profiles p
join public.households h on h.id = p.household_id
join public.household_members m on m.user_id = p.id and m.household_id = h.id
where p.id = :'user_id' and h.plaid_environment = 'sandbox';
```

Set `MINTEA_CREDIT_SIMULATOR_ENABLED=true` only on the local Edge server. Serve `credit-report` and `delete-account` with their JWT checks enabled. Use a distinct private `MINTEA_CREDIT_CLEANUP_SECRET` for recovery. Never put a service credential in the public app, a screenshot, a fixture or a command argument.

For Spinwheel Sandbox, an authorized operator uses the `spinwheel-sandbox` tester mode and the server settings `MINTEA_SPINWHEEL_SANDBOX_ENABLED`, `MINTEA_SPINWHEEL_SANDBOX_KEY`, `MINTEA_SPINWHEEL_TESTER_ID` and `MINTEA_SPINWHEEL_TEST_PHONE`. The ID must match the single approved test user. Use only the provider's documented fictional identity and an authorized test phone. The UI has no field for an SSN, birth date or phone number. Keep the key available for cleanup when disabling new connections.

### Check Spinwheel setup without sending a text

An operator can check the deployed worker before opening Credit center.
Use the server credentials described under [Cleanup and retention](#cleanup-and-retention).
For the local Supabase CLI gateway run

```sh
deno run --no-lock --node-modules-dir=none \
  --allow-env=SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY,MINTEA_CREDIT_CLEANUP_SECRET \
  --allow-net=127.0.0.1:54321 scripts/credit-cleanup.ts --check-spinwheel
```

This GET checks only the tester configured on the server. It returns
cleanup counts and boolean results. No account ID, phone, provider key
or report data appears in the response. It makes no call to Spinwheel
and never falls back to a cleanup pass.

| Result | What to check |
| --- | --- |
| `enabled`, `vendorKeyConfigured`, `phoneConfigured`, `testerConfigured` | Check the Sandbox flag, a separate vendor key, the approved U.S. phone format and the lowercase tester UUID. A format check cannot confirm credentials or phone ownership. |
| `enrolled` | Confirm a current Spinwheel tester enrollment. A simulator entry or expired enrollment does not qualify. |
| `eligibleHousehold` | After enrollment, check active Sandbox membership and confirm deletion is not pending. |
| `verifiedFactor` | For an eligible tester, confirm a verified authenticator. A real test still requires a current second-factor session and consent. |
| `pdfKeyConfigured` | Check the separate review key if you need a PDF. Summaries can work without it. |

Exit 0 means the required settings and enrollment checks passed and the
cleanup queue was empty. Exit 4 means a required setting or enrollment
check failed. Cleanup codes 2 and 3 take precedence. Exit 1 includes older
workers that cannot report these checks. Keep new connections off until
authorized testing and cleanup operations are ready.

## Cleanup and retention

Run the [one-pass operator command](../scripts/credit-cleanup.ts) from a trusted environment with the project URL, server key and separate cleanup secret already configured. The example restricts network access to a local Supabase CLI gateway. For an approved hosted test, scope network permissions to that project's verified origin.

```sh
deno run --no-lock --node-modules-dir=none \
  --allow-env=SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY,MINTEA_CREDIT_CLEANUP_SECRET \
  --allow-net=127.0.0.1:54321 scripts/credit-cleanup.ts
```

- The command reports aggregate counts. One pass checks up to 20 eligible connections and honors retry delays. The operator schedules each run.
- The 15-minute expiry closes Mintea access. Remote removal still depends on successful cleanup. Account deletion remains on hold while the temporary connection is unresolved. Keep Sandbox disabled until a monitored cleanup schedule and an operator escalation path are in place.
- Append `--check` after `scripts/credit-cleanup.ts` to read aggregate cleanup counts with the same two credentials. The check uses GET, queries the existing database summary, and works without provider credentials. It leaves provider connections, retention and the queue untouched. An older worker rejects the check without running a pass.
- `open` counts cases that already need cleanup. `retryScheduled` counts cases waiting for a future retry. `awaitingProviderEvidence` counts unresolved cases that need confirmation from the provider. The latter two counts can overlap. The check omits active sessions that do not yet need cleanup and cannot identify exactly which cases are overdue, ready to run or leased. Verify credentials, provider availability and cleanup cadence separately before enabling tests.
- Exit 1 means the check or pass could not be verified. Exit 2 means a case needs provider evidence. For `--check`, exit 3 means the queue still has open cases and exit 0 means it has none. A mutating pass can exit 0 with work remaining. Use the returned counts to decide whether to follow up.
- An authorized operator can inspect `credit_report_cleanup_review()` privately. If Mintea recorded successful cleanup but the reply was lost, refreshing after the session closes or retrying cleanup for that same consent confirms removal. An exact retry uses the retained receipt without contacting Spinwheel or withdrawing any newer consent.
- A lost provider creation or deletion reply can leave cleanup open. When the provider lookup and delete both return 404, verify the original Sandbox tenant and obtain provider evidence that the identity was removed or that creation will never complete. Record the matching owner, consent and unique evidence reference through `confirm_credit_report_provider_absence`. Keep the original evidence in an approved private system. A 404 alone leaves the deletion hold in place.
- Resolved consent metadata and its cleanup receipt become eligible for deletion in a cleanup run once removal is more than 30 days old. Expired, unresolved records become eligible for minimization once the authorization is more than 30 days old. Cleanup retains the information needed to resolve outstanding work and processes up to 200 records of each type per pass. Manual scores and review dates follow the user's edits and account deletion. [Retention rules](../supabase/migrations/20261222120200_credit_report_recovery.sql)

## Transactional notices

The [financial notice rehearsal](FINANCIAL_NOTICES.md) models one consent at
a time using minimized, verified state. The credit policy begins with a
committed consent record. A test-mode setting, a consent checkbox, a
reserved pull or a provider webhook alone cannot establish that a report
is ready. [Offline credit policy](../scripts/financial-notices/credit.mjs)

| Notice | Required evidence |
| --- | --- |
| Authorization recorded | The consent claim committed and the same receipt has its acceptance recorded. The notice confirms the authorization. Ready and verified states are separate. |
| Report ready | A report read or pull returned a verified file summary after releasing its database claim. The current check confirms the same active consent and login with the available phase. An expired authorization, a changed reader, a lost response or any subsequent observation that supersedes readiness closes the delivery window. |
| Review the next step | An accepted read or pull returned a frozen or unavailable report under the current consent. The message directs the reader to review their options in Mintea. A pending report or an unverified reply produces no action notice. |
| Access ended | The consent has a committed revocation marker. A closed screen, elapsed challenge or failed status check alone does not prove withdrawal. |
| Cleanup completed | Cleanup is committed for that same consent. A pending retry, an unconfirmed 404 or an off status without the exact receipt is insufficient. |

Subjects and previews contain no bureau, score or file details. The
signed-in credit record provides the details. Before delivery, verify the
required sender and timing, the current intended recipient, the evidence
for the original transition and its current delivery window. The rehearsal
retains prior obligations for review when a later event closes that window.
The service still needs approved provider notice and dispute terms and
end-to-end delivery evidence before enabling customer communications.

## Verification and launch gates

```sh
node --experimental-strip-types --test tests/credit*.test.mjs tests/serviceDeletion.test.mjs
deno test --no-lock --node-modules-dir=none supabase/functions/credit-report
```

For a store candidate, verify the official link from signed-out Help and the
manual journal from an authorized synthetic review account. Keep provider test
features unavailable to ordinary production accounts. Report and score
screenshots for the listing use fictional entries. Verify the bureau, model
and score date on each sample, and confirm a historical review date can be
saved, edited and cleared. [Store submission](STORE_SUBMISSION.md)

The isolated rehearsal exercised an incorrect code, one fictional pull,
duplicate rejection, re-opening, revocation, account-deletion checks,
cleanup and cross-tab withdrawal. Local regression tests use synthetic
login sessions and provider replies to check deadline expiry, consent
binding, old receipt retries and active consent during an upgrade. Apply
the [login binding migration](../supabase/migrations/20261228061000_bind_credit_consent_to_login.sql)
after the existing migrations and before updating the credit worker.
The migration closes older test grants because they have no recorded
login association. Any pending remote cleanup and deletion hold remain
in force.

### Requirements for real bureau access

Keep the official report links, review dates and private manual score
journal available. Keep hosted report testing disabled until the operator
verifies the approved fictional tester, cleanup schedule and escalation
path. The local checks used fictional responses and database records.
Spinwheel SMS, real identity verification, bureau retrieval and provider
deletion evidence remain unverified in this rehearsal.

| Requirement | Evidence for a live release |
| --- | --- |
| Bureau and vendor approval | Written Spinwheel approval and credentialing for each permitted bureau, report type, score model and display or export channel. Confirm the approved identity-verification method, inquiry classification, data-use limits, required audit fields and incident contacts. Obtain explicit approval for any PDF delivery, including evidence that the downloaded file belongs to the authorized consumer and reviewed bureau. |
| Permissible purpose | Compliance approval of the applicable FCRA purpose for each request. If the product relies on the consumer’s written instructions, retain the exact approved authorization text/version, scope, timestamp and verified consumer binding for the contractually required period. Confirm limits on reuse, sharing and further pulls. [15 U.S.C. § 1681b](https://www.law.cornell.edu/uscode/text/15/1681b) |
| Consumer disputes | Name the responsible parties for disputes about bureau information, information furnished to a bureau, and Mintea access or display errors. Give consumers bureau and furnisher contacts and a secure Mintea support escalation. Test forwarding, tracking and communication against the assigned obligations. A CRA generally has 30 days to reinvestigate under FCRA, with an extension of up to 15 days in specified circumstances. [15 U.S.C. § 1681i](https://www.law.cornell.edu/uscode/text/15/1681i) · [CFPB dispute steps](https://www.consumerfinance.gov/ask-cfpb/how-do-i-dispute-an-error-on-my-credit-report-en-314/) |
| Retention and disposal | Approve a schedule for files, scores, verification artifacts, consent evidence, backups and unresolved deletion cases. Rehearse access revocation, provider and local deletion, escalation after a lost acknowledgement, and proof of disposal under applicable contract and legal requirements. The Sandbox’s 30-day cleanup retention is a local policy. [16 CFR § 682.3](https://www.law.cornell.edu/cfr/text/16/682.3) |

Live access stays closed pending those approvals and a separately reviewed
implementation with end-to-end verification in the provider-approved
environment.
