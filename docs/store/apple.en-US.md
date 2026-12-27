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
See where your money goes, plan for upcoming bills, and track savings goals. Try the fictional sample household before setting up an account.
```

## Keywords

```text
net worth,expenses,bills,subscriptions,savings,goals,cash flow,finance,ledger
```

## Description

```text
See where your money went and plan for what comes next. Mintea brings your accounts, spending, bills, and savings goals into one place.

• See balances and net worth across your accounts. Add records manually or connect a supported U.S. bank to sync account activity. Free imports accept supported CSV, OFX, QFX and CAMT.053 files, plus QuickBooks Web Connect (.qbo) bank and credit card statements.
• Organize transactions, review spending by category, and set monthly budget limits.
• See upcoming bills and recurring payments, and mark bills paid as you go.
• Find a provider’s subscription cancellation guide and compare the first-year cost of a quote before switching plans.
• Track savings goals and compare cash-flow scenarios before deciding how much to set aside.
• Keep a private history of credit scores you enter, record when you reviewed each bureau’s report, and find official U.S. credit report resources.
• Choose which eligible accounts to share with invited household members. Export a copy of your records when you need one.

Explore a fictional household to try Mintea without signing in. Create a Mintea account to save your own records.
```

## App Review notes

```text
From the welcome screen, tap Explore a sample household. The sample uses fictional data, opens without sign-in, and resets when you leave. Under Try a change, reviewers can categorize a purchase, adjust a budget limit, or mark a bill paid. Choose Try a savings contribution to compare how different monthly amounts change the projected goal date.

For the signed-in experience, choose Sign in and use the dedicated review access supplied in the secure App Review fields. Reviewers can add a manual account, record a transaction, review a budget, and create a savings goal. Settings > Access > Review account deletion opens the deletion review. Use a separate expendable review account for a permanent deletion test.

Open Credit center from More on a phone or the sidebar on a tablet. Add fictional scores from two sources, switch histories by bureau and model beside the chart, then edit an entry. Under Free U.S. reports, open a bureau and confirm a historical review date. Edit it and confirm a clear. Signed-out Help also links to AnnualCreditReport.com, where consumers request and receive their reports directly.

Bank linking uses Plaid for read-only account and activity sync. Import accepts supported CSV, OFX, QFX and CAMT.053 files, plus QuickBooks Web Connect (.qbo) bank and credit card statements. Production savings goals track progress, and Credit center records scores supplied by the user. Restricted test configurations for fictional report pulls and transfers are outside the ordinary production experience.
```

The sample covers a representative walkthrough. Sign-in is required for saving
and syncing personal records. Provide a dedicated, already confirmed synthetic
review account in App Store Connect and keep the review backend available. If
using only a fully featured demo in lieu of access because of a legal or security
constraint, get prior App Review approval. Keep credentials and contact details
out of this draft. If the exact candidate includes optional paid SimpleFIN
access, update the review notes after confirming the release configuration and
platform payments treatment. The first version has no **What's New** field.
[App completeness, §2.1(a)](https://developer.apple.com/app-store/review/guidelines/#app-completeness)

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
