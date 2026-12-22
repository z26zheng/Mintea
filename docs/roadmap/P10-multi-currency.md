[← Roadmap index](../PRODUCT_ROADMAP.md)

# P10 — Multi-currency

**Available in the development branch** · Accounts → All currencies gives an
optional, read-only estimate of current net worth and a comparison of two
recent dates. Each balance still has
its original currency. The ordinary account views, Overview history, bills,
investments, reports, transaction filters and exports retain separate totals.
A hosted rate import is still open.

## How to read an estimate

Open Accounts with at least two currencies. The initial view uses the preferred
currency when the household has an account in it. Choose **All currencies** to
see the included account count, original balance for each currency and the
estimated contribution to one total. Choose a display currency by code or name.
This setting lasts for the combined view. It leaves every account and the
household default unchanged.

- The viewer’s authorized balances determine the answer. A Family member can
  get a different result if one person has a Private account. Hidden accounts
  still count when **Include in net worth** is on. Removed, merged and explicitly
  excluded accounts contribute nothing. The view states how many accounts
  are hidden or excluded.
- Search, zero-balance filters and grouping affect the list. Every bank and
  type subtotal uses a single currency. A credit card that is owed money and
  an overdrawn cash account keep their actual signs in net worth.
- Open **ECB reference rates** to check the exact rates used and their
  publication date. The European Central Bank publishes foreign currency
  units per euro. Mintea multiplies each original total by the display rate
  and divides by the source rate. One euro uses a rate of one.
- The [calculation](../../packages/core/src/domain/netWorthEstimate.ts)
  keeps exact fractions through the final sum and rounds once to a cent.
  A half-cent rounds away from zero. Contributions can each round separately.
  An explicit rounding line explains any difference between those displayed
  contributions and the headline.
- The latest eligible publication on or before the household reporting date
  must be no more than four calendar days old. This covers a normal weekend.
  A missing currency, invalid date, failed access check, stale publication or
  unrepresentable amount withholds the combined figure. A partial total can
  be mistaken for a real balance.

The supported display and source codes are AUD, BRL, CAD, CHF, CNY, CZK, DKK,
EUR, GBP, HKD, ILS, INR, MXN, MYR, NOK, NZD, PHP, PLN, RON, SEK, SGD, THB,
TRY, USD and ZAR. These codes are common to Mintea’s manual entry model and
the current reference-rate basket. Other supported manual accounts can still
be used separately. Zero- and three-decimal currencies require a minor-unit
model that supports them.

## Household calendar checks

[Migration 20261221048000](../../supabase/migrations/20261221048000_household_currency_calendar.sql)
uses the household reporting day for the 90-day comparison. A member may
retain a different profile time zone after joining. Check both directions
between UTC+14 and UTC−12. Today and the day 89 days earlier must be
available, while tomorrow and the day 90 days earlier are outside the window.
The bank observation date also follows the household calendar.

## P10.1 — Rate source and release procedure

Source credit belongs to the [European Central Bank](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html).
The reference quotes come from its [daily XML](https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml)
and [90-day XML](https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml).
Combined values are Mintea estimates for information only. Review the
[ECB reuse terms](https://www.ecb.europa.eu/home/disclaimer/html/index.en.html)
before public distribution. Mintea offers no currency trading or settlement.

1. Apply the [rates migration](../../supabase/migrations/20261221014400_ecb_reference_rates.sql),
   the [decimal comparison fix](../../supabase/migrations/20261221014900_compare_ecb_quote_values.sql)
   and the [restrictive assurance policy](../../supabase/migrations/20261221015200_protect_internal_financial_tables.sql)
   with the ordered database upgrade.
2. Validate the public feeds without writing to a database. From the repository root run
   `python3 scripts/import_ecb_reference_rates.py`, then repeat with `--backfill`.
   The [importer](../../scripts/import_ecb_reference_rates.py) checks the publisher,
   dates, size, full quote basket and decimal strings. Pause and investigate a
   basket change or an unexpected redirect.
3. For an authorized deployment, configure a separate libpq service named
   `mintea_reference_rates` on the import host. Use the migration administrator,
   a trusted server certificate, a private passfile and `psql`. The script
   requires host verification and never accepts credentials as arguments.
   Keep those settings out of the client, repository and logs.
4. Apply `--backfill --apply` once and `--apply` for a daily publication.
   Only the importer contacts the ECB. It sends no account data. Each import
   uses a single transaction. The first exact text is preserved. Equivalent
   trailing zeros are accepted, while changing a numeric quote aborts the
   batch. An authenticated household with the required assurance can read
   one dated publication through `read_reference_rates`.
5. **Pending hosted work** · run the first import on staging, verify replay and
   access with two viewers, establish a daily run and monitor the newest
   publication. Rehearse stale and unavailable states before enabling broad
   use. No hosted schedule has been started.

## P10.2 — Original amounts and dated history

After **Keep accounts**, an older reading can have the same amount as your
statement and still lack a verified currency. In **Balance history**, the
owner can correct that date or import a statement with Date, Balance and
Currency. Choose a number format when a separator is ambiguous. Confirm
currency changes one date at a time against the original statement. Mintea
uses the amount you enter in the account currency and performs no exchange.
If another device corrects that reading, refresh and choose again. An
identical retry leaves the saved result alone.

Account creation can start from a supported household default or a different
two-decimal currency. Changing the currency clears any typed opening amount.
Once saved, the account keeps that currency. Manual transfers require the
same currency on both sides. CSV imports flag mismatches. US property entry
and RentCast estimates use USD.

Preserve each transaction’s own recorded currency. A CAD refund offsets CAD
spending. A USD account with CAD activity can produce separate USD and CAD
tagged statements. Activity separates posted and pending totals per currency.
Investment returns require compatible observations and external flows.
See [P7](P7-investments.md).

Future display conversion for a posted purchase should use its posting date.
A future converted export should reproduce historical amounts, identify both
currencies and preserve the actual publication dates. Extend the 90-day source
coverage before offering longer intervals.

## P10.3 — Explaining change

Open **Compare past dates** in Accounts → All currencies. Select a start and
end from the last 90 calendar days in the household reporting time zone. Each
endpoint values the latest recorded balance on or before that date, using the
latest ECB publication on or before the valuation date. Each publication must
be no more than four days old. **View amounts and dates** shows the original
balances, their observation dates, the endpoint estimates and actual ECB
publication dates. A carried balance can change in estimated value as rates move.

- **Original balance changes** value changes on accounts with observations at
  both endpoints using start rates. These changes can include activity and
  corrections to recorded balances.
- **Exchange rate changes** value those accounts’ closing balances at end rates
  and compare those values to the same balances at start rates.
- **Newly represented balances** value accounts first recorded after the start
  at end rates. This separates new coverage from a change on accounts already
  represented at the start. The comparison needs at least one opening balance
  and a closing balance for every included account. A rounding line reconciles
  the displayed components to the difference between endpoint estimates when
  those amounts round differently.

Choose an account in the expanded comparison to open History for the same
two dates. After correcting a reading, return to the expanded comparison
to review the refreshed total. If a closing reading is missing, follow
the affected account link to investigate. The total stays unavailable until
all required amounts and rates can be verified.

Some older linked balances lack a recorded currency. An account’s current
currency cannot verify a past bank observation. If either date relies on
one of these balances, Mintea lists the affected accounts and dates and
pauses the entire comparison. Open History to inspect them. A later bank
refresh in the account’s original currency verifies that reading only.
The earlier amount remains in History. Choose later dates with verified
coverage. Manual balances use the fixed currency of the manual account.

Both dates use today's account visibility and net-worth settings. The
[dated read](../../supabase/migrations/20261221043000_preserve_balance_denominations.sql)
checks current household access and assurance and reads both endpoints together.
Overview continues to chart one currency at a time.

## P10.4 — Plans and notifications

Budgets and monthly scenarios currently use USD. A future household planning
currency must preserve the meaning of shared promises across viewers. Changing
that currency needs a reviewed migration for existing plans. Keep any converted
amount out of shared authored records. For [alerts](P11-notifications.md), retain
the original amount and rate date until formatting the message for its recipient.

## Verification

The local PostgreSQL rehearsal imported 65 published dates from September 21
through December 18, 2026. The overlapping daily and 90-day imports each
added zero duplicates. On December 21, synthetic balances of US$197,375.64
and CA$99.75 gave US$197,444.73, CA$285,044.23 or €184,458.83. Chrome and
an independent PostgreSQL calculation agreed. The underlying December 18
publication quoted 1.0704 USD and 1.5453 CAD per euro.

In a November 21 to December 21 comparison, a CSV contained 19 new
dates, two differences and one identical reading. Keeping CA$117 on
December 3 and accepting CA$109.99 on November 20 saved 20 changes.
The latest CA$120 balance stayed in place. The starting USD estimate rose
from $196,682.25 to $196,688.22 and the change fell from $762.48 to
$756.51. The closing amount stayed at $197,444.73. Chrome and PostgreSQL
agreed. December 20 lacked a closing reading for one other account, so
the comparison correctly withheld its total.

[Exact calculation tests](../../tests/netWorthEstimate.test.mjs),
[rate and permission tests](../../tests/referenceRates.test.mjs) and
[feed tests](../../tests/test_ecb_reference_rates.py) also cover rounding,
negative balances, out-of-range values, unavailable rates, changed quotes,
expired access and repeat imports. Verify the same flow on hosted data and
signed clients before release.

[Historical comparison tests](../../tests/historicalWorth.test.mjs) cover
signed attribution, rounding, carried balances, changes in coverage, stale
rates, the date window, and reader visibility and assurance.
