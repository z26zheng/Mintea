# Google Play Financial features worksheet

Complete the declaration for Mintea on closed, open, and production tracks
where required. The list describes the proposed public production configuration,
including optional features present in the app. Recheck it against the exact
artifact and production backend before submission.
[Financial features declaration](https://support.google.com/googleplay/android-developer/answer/13849271?hl=en) · [Financial Services policy](https://support.google.com/googleplay/android-developer/answer/9876821?hl=en)

| Play Console choice | Draft answer for Mintea |
| --- | --- |
| **Other** | Select. Describe read-only bank account aggregation through optional Plaid Link, budgeting, spend and bill tracking, cash-flow comparisons, recorded investment activity, and savings goal tracking. |
| **Credit monitoring and reporting** | Include for the manual credit-score history, official report links, and recorded review dates. Explain that users enter scores themselves and obtain reports at the official destinations. The public release provides no live bureau pulls, automatic monitoring, or score-change alerts. |
| **Stock trading and portfolio management** | Confirm whether Play includes tracking-only portfolios in this combined choice. Mintea records holdings and sales and displays portfolio performance. Describe that scope in **Other** either way. The app has no trade placement, brokerage service, custody, or discretionary management. |
| **Banking** | Read-only bank aggregation provides access to existing account activity. Classify it under **Other** on that basis. Mintea does not offer a deposit account or operate as a bank. If Play directs the listing to use **Banking** for aggregation, provide the same service and provider details. |
| **Mobile payments and digital wallets**, **Money transfer and wire services** | Leave unchecked for the public release. A manual transfer record, scheduled bill, or contribution plan tracks activity. Automated savings via Dwolla runs only in explicitly enrolled Sandbox workspaces. |
| **Financial advice** | Budget, goal, debt-payoff and cash-flow calculations are tools for user-entered scenarios. The app does not provide investment recommendations or an advisory service. |
| **Loan-related**, **payday**, **line of credit**, **earned wage advances**, **buy now, pay later**, **insurance**, **crowdfunding**, **crypto** or **NFTs** | Leave unchecked. These are outside the release. A recorded mortgage, credit-card balance, or debt forecast does not offer or facilitate a loan. |
| **My app doesn't provide any financial features** | Leave unchecked. The app handles and displays personal financial records and planning tools. |

### Plain-language explanation for Play review

> Mintea is a personal finance tracker. Users can enter records or connect
> supported U.S. accounts through Plaid to read balances and transactions.
> Budgets, bill schedules, portfolio views, and goals help users organize those
> records. Credit scores are manually entered and official credit report links
> open the provider's site. Production use is read-only with respect to bank
> accounts. Automated transfers and bureau report pulls exist only in
> restricted Sandbox configurations.

Validate the publisher category and any requested licensing or territory
answers with the publishing organization. The dedicated Sandbox paths use
test accounts and data. If a distributed test track exposes one, disclose the
test feature accurately in the applicable form and review notes without
describing it as a public service. A future live or expanded financial feature
requires a new review of declarations, consent, privacy, licensing, and
territories before activation.
[Play Console account types](https://support.google.com/googleplay/android-developer/answer/13634885?hl=en) · [Automated savings test gates](../AUTOMATED_SAVINGS.md)
