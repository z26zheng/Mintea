# Google Play Financial features worksheet

Complete the declaration for Mintea on closed, open, and production tracks
where required. The list describes the proposed public production configuration,
including optional features present in the app. Recheck it against the exact
artifact and production backend before submission.
[Financial features declaration](https://support.google.com/googleplay/android-developer/answer/13849271?hl=en) · [Financial Services policy](https://support.google.com/googleplay/android-developer/answer/9876821?hl=en)

| Play Console choice | Draft answer for Mintea |
| --- | --- |
| **Other** | Select. Describe optional read-only Plaid Link, budgeting, spend and bill tracking, cash-flow comparisons, recorded investment activity, and savings goal tracking. Free file import accepts supported CSV, OFX, QFX and CAMT.053 files, plus QuickBooks Web Connect (.qbo) bank and credit card statements. If shipped, include paid SimpleFIN Bridge as a separate provider that supplies a read-only preview on demand for a reviewed import. |
| **Credit monitoring and reporting** | Use this declaration for the manual credit-score history, official report links and editable review dates, subject to Play's current category wording. Users supply scores from their lender or bureau. Official report requests and identity verification happen at the external destination, which users can open from signed-out Help. Mintea supplies no live bureau pulls, scores, credit monitoring or score-change alerts in the proposed production configuration. |
| **Stock trading and portfolio management** | Confirm whether Play includes tracking-only portfolios in this combined choice. Mintea records holdings and sales and displays portfolio performance. Describe that scope in **Other** either way. The app has no trade placement, brokerage service, custody, or discretionary management. |
| **Banking** | Read-only bank aggregation provides access to existing account activity. Classify it under **Other** on that basis. Mintea does not offer a deposit account or operate as a bank. If Play directs the listing to use **Banking** for aggregation, provide the same service and provider details. |
| **Mobile payments and digital wallets**, **Money transfer and wire services** | Leave unchecked for the public release. A manual transfer record, scheduled bill, or contribution plan tracks activity. Automated savings via Dwolla runs only in explicitly enrolled Sandbox workspaces. |
| **Financial advice** | Budget, goal, debt-payoff and cash-flow calculations are tools for user-entered scenarios. The app does not provide investment recommendations or an advisory service. |
| **Loan-related**, **payday**, **line of credit**, **earned wage advances**, **buy now, pay later**, **insurance**, **crowdfunding**, **crypto** or **NFTs** | Leave unchecked. These are outside the release. A recorded mortgage, credit-card balance, or debt forecast does not offer or facilitate a loan. |
| **My app doesn't provide any financial features** | Leave unchecked. The app handles and displays personal financial records and planning tools. |

### Plain-language explanation for Play review

> Mintea is a personal finance tracker. Users can enter records, import a
> supported statement file for free or connect a supported U.S. account
> through Plaid to read balances and transactions. Users enter credit scores
> they already have and record report review dates. A public link takes
> consumers to AnnualCreditReport.com to request reports directly. Production
> bank connections are read-only. Test bureau pulls and transfers are confined
> to restricted test configurations.

If the release exposes SimpleFIN, add that eligible existing subscribers can
authorize one read-only connection for an on-demand preview of posted
transactions. The user confirms what to import and pays SimpleFIN separately.
Check the provider's role, payment treatment and distribution scope for that
candidate. [Store submission](../STORE_SUBMISSION.md#optional-simplefin-bridge)

For a later track that exposes Connect purchases, update **Other** to
describe optional paid automation for read-only Plaid updates, cached
balances and a limited current balance check. Google Play collects payment
for the Android subscription. Keep the purchase of a Mintea plan distinct
from the declared financial features a subscriber can use. Recheck the
current category wording, the exact distributed track and its reviewer
access. The Free listing and declaration describe the currently intended
release configuration.
[Connect review gates](../STORE_SUBMISSION.md#connect-paid-review) · [Connect billing](../CONNECT_BILLING.md)

Validate the publisher category and any requested licensing or territory
answers with the publishing organization. The dedicated Sandbox paths use
test accounts and data. If a distributed test track exposes one, disclose the
test feature accurately in the applicable form and review notes without
describing it as a public service. A future live or expanded financial feature
requires a new review of declarations, consent, privacy, licensing, and
territories before activation.
[Play Console account types](https://support.google.com/googleplay/android-developer/answer/13634885?hl=en) · [Automated savings test gates](../AUTOMATED_SAVINGS.md)
