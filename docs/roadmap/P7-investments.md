[← Roadmap index](../PRODUCT_ROADMAP.md)

# P7 — Investments

Open **Investments** from the web sidebar or **More**. **Investment holdings**
in Accounts opens the portfolio. **Holdings** on an investment account
opens the same workspace scoped to that account. The route remains
`/holdings`. Account and currency selectors appear when there is a choice.

Before positions are entered in the selected currency, Investments shows
recorded account balances and puts **Account return** next to the balance for
eligible accounts. Owners can use **Add a holding** and **Import CSV** where
eligible. **Recorded sales** opens the private sale journal. A recorded
balance can include cash and positions that have yet to be entered.

When one eligible account is in scope and no positions are shown, **Account
value history** shows up to 90 dated balances with a verified currency.
Selecting a chart point or a row
in **View values** compares it with the earliest balance shown. Gaps are
left open. **View full account history** opens the underlying snapshots.
A deposit or withdrawal also changes account value. Use **Account return**
for an estimate that accounts for those cash flows.

With entered positions, **Overview** shows value, basis and exposure.
**Movers** compares saved observations and **Positions** opens holding records
by account. **Account return** uses recorded balances and reviewed cash flows.
Eligible shared accounts offer a read-only return journal to other members.
**Investing tools** offers Recorded sales and CSV import where available.

- **Implemented** — add, edit, and remove a holding on an investment account you own.
  Shared holdings follow account visibility and stay view-only for other
  members. Removed or hidden accounts are left out of the portfolio.
- **Implemented locally** — an owner can import positions from CSV. Map
  the columns and inspect every row before confirming the accepted records.
  Unique headings such as **Unit price (USD)** or **Total cost basis ($)**
  map automatically. Competing price columns need an explicit choice.
  Choose the decimal mark when a value such as `12,375` could be a price
  of 12.375 or 12375. The same choice applies to quantities, prices and
  costs. Confirm the estimated value and total cost in the preview.
  Replacing the file clears that choice. If more than one account is
  eligible, select the new file’s destination again.
  Escape or Android Back closes a column chooser first. Leaving a loaded
  file asks for confirmation. **Keep editing** retains the current review.
  The preview separates duplicates, conflicts and invalid rows. Check
  the currency in the file and in the mapped price and cost basis headings.
  A conflicting currency code or symbol blocks that row. An empty optional
  cost basis stays unknown. Mintea does not convert imported prices.
  The confirmation is atomic and a retry preserves the original result.
  Recorded account balances are unchanged. Use `20261221012900` and
  `20261221013410` together for the import and its retry records.
- **Implemented** — security names, optional tickers, asset classes, and quantities
  and unit prices with up to six decimal places. Prices are manually dated.
  Prices older than 30 days are flagged.
- **Implemented** — dated price history for each manual holding. Open a position
  and choose Price history to see recorded unit prices and their change across
  the latest 24 observations. Earlier observations remain in the list. Enter
  the quantity held on a date to see the exact recorded value for that date.
  When multiple observations in the chart include quantities, switch to the
  recorded value chart. Existing holdings start with their recorded price and
  date.
- **Implemented** — the account owner can record older dates and correct an
  existing observation after reviewing it. Newer prices update the holding’s
  current valuation. Older corrections stay in price history. Account balances
  remain the source of net worth, and price history follows holding visibility.
- **Implemented** — estimated value and asset allocation in one currency at a
  time, with drilldowns to matching positions, older prices, and the original
  quantity and dated price. Position values round once, to cents.
- **Implemented** — concentration among entered positions, including the share
  of value in the largest three. Positions with a matching name, ticker,
  asset class, and currency are grouped. Review the contributing accounts,
  asset classes, recorded cash, older prices and overlaps. Open an overlap to
  see each account's entered value and the positions behind it. Separate names
  with the same ticker and positions without tickers stay distinct. Funds
  appear as individual investments. The analysis cannot infer their holdings.
- **Implemented locally** — compare entered asset-class weights with your own
  targets and an optional cash deposit. The comparison stays in the selected
  accounts and currency, and can include a class with no entered positions.
- **Implemented** — unrealized gain or loss compares recorded value with the
  purchase cost of the units still held. The view shows how much of the entered
  value has cost basis and the largest individual gains and losses. Only
  positions with a known cost contribute to that gain. A deposit
  changes account balance coverage and leaves this calculation unchanged.
- **Implemented** — coverage by account in matching currencies. Cash and
  unentered positions can leave balances higher than entered holdings, and
  different price dates can leave holdings above or below balances. Account
  balances remain the source of net worth.
- **Implemented** — the account archive includes eligible holding observations,
  including recorded quantities and dated prices. Tests cover private and shared
  account visibility and owner-only changes.
- **Implemented locally** — in **Account return**, select one investment
  account and two recorded, completed days in its currency. Only the owner
  can add or correct each day's total external cash deposits and withdrawals.
  Other eligible readers can review the journal. Mintea checks the number
  of loaded balances and cash flows against fresh counts. A difference or
  failed verification requires a refresh before comparing returns.
  Investment fees paid from the account reduce its return. Exclude these
  from cash withdrawals. Cash-flow entries have no
  effect on ledger spending, positions, account balances or real transfers.
  The archive includes eligible entries and the observed balance currencies.
- **Implemented locally** — confirm all external flows for the period before
  seeing a Modified Dietz estimate. Deposits and withdrawals count at the
  end of the day, after the opening balance through the closing date.
  A $1,000 opening balance, $200 midpoint deposit and $1,255 close give a
  $55 investment gain on $1,100 weighted capital, or 5.00%. The estimate is
  for that period only. Withhold it for in-kind transfers, missing evidence,
  incompatible currencies or nonpositive weighted capital.
- **Implemented locally** — time-weighted return requires a recorded closing
  value on every external-flow date and confirmation that deposits and
  withdrawals occurred at day end. Mintea removes the cash flow from the
  end of each subperiod and compounds the returns. For $1,000 at opening,
  $1,300 including a $200 midpoint deposit, then $1,430 at close, the two
  10% gains compound to 21.00%. Modified Dietz estimates 20.91% for that
  example. A missing midpoint valuation withholds the time-weighted figure.
  A change to the reviewed dates, balances or journal requires another check.
- **Implemented locally** — compare a reviewed time-weighted account return
  with a benchmark total return you enter. Use the same closing dates, the
  account currency, and a cumulative return with distributions reinvested.
  A 21.00% account return and a 17.50% benchmark are 3.50 percentage points
  apart. The difference subtracts the displayed returns after rounding to two
  decimals. The Modified Dietz estimate remains available for periods with
  less evidence. Benchmark entry and comparison stay in the dialog and clear
  when the reviewed period or its evidence changes.
- **Release dependency** — `20261221010900` stamps currency on new
  investment observations. It can establish prior currency on manual
  accounts. Linked history needs two new verified completed-day observations.
  Compare corrections, shared reads and lost access on staging.
- **Planned** — Plaid Investments and a security catalog, quote refresh,
  investment transactions and provider reconciliation.
- **Implemented locally** — record completed sales from a broker statement
  and review net proceeds and realized gains for entries with known cost basis.
- **Implemented locally** — reconcile a recorded sale with the specific
  purchase lots shown on the statement. A reviewed allocation updates the
  private open-lot journal and stores the quantities and costs used.
- **Planned** — market benchmark data, fund analysis, equity vesting and tax planning.

## Compare account returns

In **Investments**, choose **Compare account returns** when two eligible
accounts are available in the selected currency. Select two and choose
**Check recorded balances**, then pick a common opening and closing date
before today. Each account needs end-of-day balances on both dates and on
each cash-flow date in the period. Check the details in **Account return**
and confirm that the balances and external cash flows are complete.
**Compare returns** checks that evidence again before showing the
time-weighted results. If only one account qualifies, the comparison shows
that result and explains what the other account is missing.

Verify date gaps, same-day cash flows, a concurrent balance edit and loss
of access to a shared account. Market feeds and provider reconciliation
remain planned. [Comparison component](../../apps/mintea/components/holdings/InvestmentComparison.tsx)

## Allocation comparison

In **Investments → Overview → Portfolio exposure**, choose **Compare allocation
targets**. Set percentages that total 100%, or start with the entered weights.
An optional hypothetical deposit adds to the Cash class before comparison.
Review the modeled weight, target amount, and amount above or below target for
each class. Exact target amounts add up to the modeled value after rounding
to cents. For example, a portfolio with $600 in stocks, $300 in bonds and $100
in cash grows to $1,200 in the model after adding $200 to cash. Targets of
50% stocks, 30% bonds and 20% cash leave bonds $60 below target and cash $60
above target. The comparison uses dated entered prices, and closing it clears
the scenario.

## Position movers

Open **Investments → Movers** and choose two dates from the saved observations.
The comparison ranks changes in recorded value for positions with a price
and quantity on both exact dates. Open a row to see the two unit prices and
quantities, then review the position or its price history. Quantity changes
use the opening unit price. Unit-price changes use the closing quantity.
When effects round differently from the endpoint values, a rounding line
reconciles the displayed change.

Figures use the selected original currency. Choose another currency to inspect
its own positions. Positions with a first recorded value after the opening
date appear under **Newly recorded coverage** if the closing value is known.
A previously recorded position lacking an endpoint appears under **Missing
evidence**, as do prices with missing quantities when the value cannot be
established. Record a historical quantity in **Price history** only when the
quantity for that date is known. Current quantities cannot establish historical
values. Movers describes the positions visible today. Removed positions are
outside the comparison, and the value changes do not establish investment return.

## Open purchase lots

A holding owner can expand **Open purchase lots** to record dates, quantities
of units still held, their purchase cost and fees. Review the total quantity
and cost including fees against the entered holding. The journal accepts
quantities to six decimal places. Unrealized gains use the holding’s entered
basis. Editing a lot leaves the holding, price history, balance and ledger
unchanged.

Lots stay private when the account is visible to Family. The owner’s archive
keeps amounts as exact strings. A change to the holding or journal requires a
new review. Removing the holding also removes its lots. Apply
`20261221014700` and verify this workflow with an owner and a second viewer.
The open-lot journal tracks purchase evidence for units still held.

## Recorded sales

Open **Recorded sales** in Investments. When positions are shown, find it
under **Investing tools**. Choose an investment account you own.
Enter the statement's trade date, security, quantity sold, gross proceeds and
selling fees. Enter the cost basis of the sold units if the statement gives
it. Review each sale before saving. Net proceeds are gross proceeds minus
selling fees. The realized gain or loss subtracts the entered basis from
net proceeds. Unknown-basis sales count toward proceeds and stay out of the
gain or loss subtotal. Totals are separate for each currency and can be
filtered by trade year.

Open **Review annual statement**, choose a calendar year, and expand an account
to inspect its sales. The statement groups rows by original currency and account.
It separates net proceeds with unknown basis from the realized gain or loss on
sales with a recorded statement basis. **Export statement CSV** rechecks your
private sales before saving one row per active sale. The file includes the latest
correction, leaves unknown basis and gain blank, and excludes voided sales.
An applied purchase lot basis appears in a separate reference column. Undone
and released reconciliations retain their status without contributing a basis.
The CSV is for personal records, and remains available for retained inactive
accounts you still own through **Recorded sales** in the all-accounts view.

Use **Correct sale** or **Review void** to update the private record. Voided
sales remain inspectable and are excluded from totals. Open a sale's details
and choose **Reconcile purchase lots**. Pick one matching holding in the
same account and currency. Use the full recorded cost and fees for a whole
lot, or enter the statement's sold quantity, purchase cost and purchase fees
for part of a lot. The selected units and any known statement basis must match.
Review the allocated and remaining quantities and costs before applying.
Review the entered holding separately if its quantity or basis has changed.

Use **Manage lot reconciliation** before correcting or voiding an applied sale.
Undo restores the selected purchases when the journal is unchanged. Release
keeps the journal as it is and reopens the sale for correction or void. It
prevents another application to that sale so later edits cannot deduct the
same units again.

The journal records your statement amounts for reference. A sale may require
separate tax adjustments, and the journal makes no tax-lot elections.

Records stay private even on Family-visible accounts. The owner can still
read sales after hiding or removing an account while that account is retained.
The owner's JSON archive includes recorded and voided sales and the latest
lot reconciliation with exact cents and quantities. For a retained account
or holding missing from the archive, the original label stays in the evidence.
Apply migrations `20261221015700` and `20261221035000` before enabling the app update.
