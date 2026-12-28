# Google Play Financial features worksheet

Complete the declaration for Mintea on closed, open, and production tracks
where required. The list describes the proposed Mintea Free production
configuration. Recheck it against the signed artifact and production backend
before submission.
[Financial features declaration](https://support.google.com/googleplay/android-developer/answer/13849271?hl=en) · [Financial Services policy](https://support.google.com/googleplay/android-developer/answer/9876821?hl=en)

| Play Console choice | Draft answer for Mintea |
| --- | --- |
| **Other** | Select. Describe manual accounts, budgeting, spend and bill tracking, self-service cancellation guides, cash-flow comparisons, recorded investment activity, and savings goal tracking. Free file import accepts supported CSV, OFX, QFX and CAMT.053 files, plus QuickBooks Web Connect (.qbo) bank and credit card statements. Disclose any existing read-only Plaid access and the ability to check the outcome of an earlier connection attempt on the distributed track. |
| **Credit monitoring and reporting** | Use this declaration for the manual credit-score history, official report links and editable review dates, subject to Play's current category wording. Users supply scores from their lender or bureau. Official report requests and identity verification happen at the external destination, which users can open from signed-out Help. Mintea supplies no live bureau pulls, scores, credit monitoring or score-change alerts in the proposed production configuration. |
| **Stock trading and portfolio management** | Confirm whether Play includes tracking-only portfolios in this combined choice. Mintea records holdings and sales and displays portfolio performance. Describe that scope in **Other** either way. The app has no trade placement, brokerage service, custody, or discretionary management. |
| **Banking** | Classify any read-only activity available from existing eligible Plaid connections under **Other**. If Play directs the listing to use **Banking** for that access, provide the same service and provider details. |
| **Mobile payments and digital wallets**, **Money transfer and wire services** | Leave unchecked for the public release. A manual transfer record, scheduled bill, or contribution plan tracks activity. Automated savings via Dwolla runs only in explicitly enrolled Sandbox workspaces. |
| **Financial advice** | Budget, goal, debt-payoff and cash-flow calculations are tools for user-entered scenarios. The app does not provide investment recommendations or an advisory service. |
| **Loan-related**, **payday**, **line of credit**, **earned wage advances**, **buy now, pay later**, **insurance**, **crowdfunding**, **crypto** or **NFTs** | Leave unchecked. These are outside the release. A recorded mortgage, credit-card balance, or debt forecast does not offer or facilitate a loan. |
| **My app doesn't provide any financial features** | Leave unchecked. The app handles and displays personal financial records and planning tools. |

### Plain-language explanation for Play review

> Mintea Free is a personal finance tracker. Users enter records by hand or
> review supported statement transactions before importing them. They can track
> bills and savings, follow cancellation guides, and compare quotes they enter.
> Mintea saves credit scores and report review dates that users enter. A public
> link takes users to AnnualCreditReport.com to request reports directly.
> Existing eligible Plaid access is read-only. Users can check the outcome of
> an earlier connection attempt. New live bank setup, repair and attaching a
> previously authorized connection are paused. Subscription purchases, staffed
> bill requests, bureau pulls and automated transfers are disabled for this
> submission.

For a later track that exposes SimpleFIN, disclose the read-only preview of
posted transactions and the provider relationship. Review who can authorize a
connection, how the user confirms an import, how the provider is paid, and
the scope of distribution. [Store submission](../STORE_SUBMISSION.md#optional-simplefin-bridge)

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
