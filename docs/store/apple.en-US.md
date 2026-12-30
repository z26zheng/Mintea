# App Store Connect · English (U.S.)

Initial iPhone and iPad listing. Enter **Finance** as the primary category.
Set the price to **Free** and leave in-app purchases empty. The version in this
candidate is 0.1.0. Use the actual reviewed artifact's version at submission.
[App information](https://developer.apple.com/help/app-store-connect/reference/app-information/app-information/) · [Platform version fields](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/)

## Seller, copyright and contacts

- Use **Mintea** in the App name field. Apple uses the enrolled
  organization’s verified legal name as the seller. Before creating
  the first listing, check the seller name and the developer name in
  the store preview against the [same approved publisher record](../STORE_SUBMISSION.md#verify-the-upload-file)
  used for the public site and Google Play. Keep personal verification
  contacts out of those fields.
- For **Copyright**, confirm who owns the exclusive app rights and the year
  the rights were obtained. Verify the publisher’s authority to distribute
  the app and use that copyright notice separately from the seller identity.
- Use the authorized representative's work contact for enrollment and the
  approved public Support URL for users. Supply the review contact and
  fictional account credentials only in the secure App Review fields.

[Publisher setup](../STORE_SUBMISSION.md#publisher-setup-and-remaining-gates) · [Apple organization enrollment](https://developer.apple.com/programs/enroll/) · [Platform version fields](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/)

## App name

```text
Mintea
```

## Subtitle

```text
Budget and track spending
```

## Promotional text

```text
Import a statement or enter spending by hand. Plan for bills and savings goals, or explore a fictional household before signing in.
```

## Keywords

```text
net worth,expenses,bills,subscriptions,savings,goals,cash flow,finance,ledger
```

## Description

```text
Track your spending and plan for what comes next with Mintea Free. Start with a manual account or import a statement.

• Record account balances and purchases by hand. Review transactions before importing them from supported CSV, OFX, QFX and CAMT.053 files or QuickBooks Web Connect (.qbo) statements. See balances and net worth across your accounts.
• Organize transactions, review spending by category, and set monthly budget limits.
• See upcoming bills and recurring payments, and mark bills paid as you go.
• Use self-service subscription cancellation guides and compare the first-year cost of a quote before switching plans.
• Track savings goals and compare cash-flow scenarios before deciding how much to set aside.
• Keep a private history of credit scores you enter, record when you reviewed each bureau’s report, and find official U.S. credit report resources.
• Review access to accounts you already share with Family. Export a copy of your records when you need one.

Explore a fictional household without signing in. Sign in with an existing Mintea account to use your saved records. New account registration is paused.
```

## App Review notes

```text
From the welcome screen, tap Explore a sample household. The sample uses fictional data, opens without sign-in, and resets when you leave. Under Try a change, reviewers can categorize a purchase, adjust a budget limit, or mark a bill paid. Choose Try a savings contribution to compare how different monthly amounts change the projected goal date.

New account registration is paused. Sign in with the dedicated email and password in the secure App Review fields. Use only fictional data.

Open Accounts. If it’s empty, tap Add manual account. Name it Review Checking, choose Cash or bank in USD and enter 500 as the opening balance. Tap Add account, then Done. If Review Checking already exists, use it again.

Open Settings from More on a phone or the sidebar on a tablet. Go to Tools > Import transactions. Tap Choose statement file, pick the supplied fictional CSV and select Review Checking. Check “This file contains transactions for one account” and select “Deposits positive” before tapping Preview import. If both purchases are new, confirm the $23.00 total and tap Import 2 transactions once. If both already match, find Sample Bookshop and Sample Coffee in Activity for December 2026 (Transactions on the full sidebar). You don’t need to import them again.

Open the checking account from Accounts to record a separate purchase using Record activity. Review Budget and create a goal under Plan, which opens from More on a phone or the sidebar on a tablet.

Open Credit center from More on a phone or the sidebar on a tablet. Add fictional scores, switch histories by bureau and model beside the chart, and edit an entry. Under Free U.S. reports, choose a bureau and save a past review date. Signed-out Help also links to AnnualCreditReport.com, where consumers request and receive reports directly. The credit journal stores scores and dates entered by the user. Bills includes self-service guides for working directly with providers.

Settings > Profile > Household plan shows Mintea Free. Review can proceed without a bank login, a payment method, or an in-app purchase. Savings goals track recorded progress. The Free review scope excludes live credit pulls, money movement and staff-assisted bill services.

Find the Privacy policy in Settings > Access. Leave the primary review account intact. To test permanent deletion, open Settings > Profile, tap Switch account and confirm. Sign in with the separate deletion account. Check its email at the top of Settings > Profile before opening Settings > Access > Review account deletion.
```

Supply a confirmed synthetic Free review account and keep the review backend
available throughout review. Start with an empty household or a private USD
account named Review Checking. Provide the [fictional statement](apple-review-statement.csv)
for the Files picker. Verify the exact signed build and backend keep new
Plaid enrollment restricted and Connect purchases,
paid SimpleFIN access, live credit pulls, money movement and staffed bill
requests unavailable to the Free reviewer. Keep credentials and contact details
in the secure App Review fields. Obtain prior App Review approval to substitute a
fully featured demo for the review account if a legal or security constraint
requires that approach. The first version has no **What's New** field.
[App completeness, §2.1(a)](https://developer.apple.com/app-store/review/guidelines/#app-completeness)

## App Privacy

The iOS store project includes a Mintea privacy manifest for account-linked
data used by Free features, including the optional credit journal, saved
searches and existing private receipt files. New receipt uploads and scanning
are paused. Keep **Phone Number** in the declaration while new bank linking
is paused. Owners can save a private label on an existing connection in
**Settings → Banks → Edit phone**.
**Product Interaction** covers saved read, snooze and dismissal choices
in Alerts. Push adds a device identifier declaration when enabled.
Generate the Xcode privacy report from the exact signed archive and
compare the app and SDK entries with the App Privacy worksheet and the active
backend. Verify which optional services can collect data, how long the
backend and SDK vendors retain requests and diagnostics, and whether any
additional data types or purposes apply before submitting the answers.

[App Privacy worksheet](privacy-worksheet.md) · [Apple privacy manifest guidance](https://developer.apple.com/documentation/bundleresources/describing-data-use-in-privacy-manifests) · [Signed iOS build checks](../STORE_BUILDS.md#verify-before-uploading)

## Connect paid review

For the Free submission, verify that **Settings → Profile → Household plan**
shows Mintea Free and no purchase action for the review account. Keep the
listing and review notes focused on the submitted experience.

For a later Connect submission, add the monthly and annual products and
their required metadata to the App Review submission. Provide secure
synthetic reviewer access that reaches the gated iOS offer. From
**Settings → Profile → Household plan**, select a term, compare the
displayed price and renewal disclosure with the App Store sheet, then
purchase and check verified coverage. Include directions for an interrupted
purchase, **Check plan status**, **Restore purchase** and **Manage Connect**.
Identify a separate expendable account for deletion testing. The payer
manages any ongoing App Store billing through Apple after account deletion.

Verify both product IDs, U.S. pricing and availability, the subscription
group, the signed purchase flow and subscription management. Check the
privacy policy, terms and applicable EULA in the app and App Store metadata.
Use Apple sandbox with isolated test services for testing and record which
backend the signed build uses. Verify App Review access for the exact
submission separately.
[Connect review gates](../STORE_SUBMISSION.md#connect-paid-review) · [Connect billing](../CONNECT_BILLING.md) · [Apple in-app purchase rules, §3.1](https://developer.apple.com/app-store/review/guidelines/#payments)
