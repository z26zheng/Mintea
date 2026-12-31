import { serviceSearch } from './serviceSearch.js';

/** Public help is the same for every reader. No account, search history or server input. */
export type GuideKind = 'help' | 'privacy';
export type GuideTopic = {
  id: string;
  group: string;
  title: string;
  paragraphs: readonly string[];
  aliases?: string;
  exactAliases?: readonly string[];
  exactMatchOnly?: boolean;
  command?: string;
  relatedTopics?: readonly string[];
  billGuide?: 'cancel' | 'negotiate';
  creditReportLinkLabel?: string;
};

const statementPreview = 'Mintea reads statement files on your device. Preview sends the selected account details and currency to Mintea’s server to check for matches. For each included row, Mintea sends dates, amount and descriptions, including original statement text, plus any hidden, transfer or card payment flags. Apple Card includes both transaction and clearing dates. Only transactions you approve are added to Activity.';
const statementFollowUp = 'Import sends the included rows again with your choices, even if you skipped some rows after preview. If the result is uncertain, Check for imported rows sends those details again for matching, without approval to save. This check adds no transactions. To review the account without sending the rows again, open Activity instead.';
const statementSensitivity = 'A merchant name, note or category can reveal medical care, donations or other private details. Leave those rows out before Preview. On a shared account, other members can see saved transactions.';
const statementCardNumbers = 'Remove full payment card numbers before choosing a file. Mintea checks both descriptions on this device, but it can miss a number or flag a reference by mistake. If you see a warning, choose Skip rows with possible card numbers or remove the numbers from both descriptions in a copy and choose the corrected file. Rows you omit before preview stay out of Preview, Import and Check.';
const statementOmissions = 'For other references, choose Skip flagged rows when offered. Keep full text sends those references for matching. It cannot override the card warning. To leave out other entries, use a narrower export or remove the entry from a copy of your CSV. With Apple Card you can also deselect individual entries before previewing.';
const bankCoverageHelp = 'When Mintea’s support address is configured, Settings → Banks → Can’t find your bank? offers Prepare bank coverage email. Fill in the institution’s public name, country or market, and account type in your email app. Review the draft before sending and leave out personal financial details.';
const simplefinReceiptPrivacy = 'For each posting you import, Mintea keeps a private receipt with comparison references for the source, posting and reported details. It also records which Mintea account received the transaction and links to the saved entry while it exists. The receipt stays after you delete the transaction or forget the connection. Mintea removes the receipt when your membership in that household ends, including when you delete your Mintea account.';

const help: readonly GuideTopic[] = [
  {
    id: 'manual', group: 'Getting started', title: 'Can I start without a bank connection?',
    aliases: 'free cash first setup manual add account plaid',
    paragraphs: [
      'Yes. In Overview, choose Add manual account to enter a balance or Import statements to bring in your transactions. You can add a manual account while your file is open.',
      'You can also add a manual account in Accounts. Pick its type, enter a name and balance, then check who can see it. Open the account and choose Record activity, or use Add transaction in Activity. A manual balance is a separate reading. Update it in Accounts when your balance changes.',
      'New bank connections are paused. For status, open Settings → Banks → Bank linking availability. You can keep using manual accounts and free statement imports.',
    ], command: 'add-account',
  },
  {
    id: 'pricing', group: 'Getting started', title: 'How much does Mintea cost?', exactMatchOnly: true,
    paragraphs: [
      'You can use Mintea Free without a trial or recurring charge. New accounts are paused. You can explore the sample household without a payment card or sign in to an existing account. Manual accounts, statement imports, budgets, bills, savings goals, reports and data exports are included. In Settings, open Household plan to see Connect availability.',
      'You can record transactions, add memos and tags, create categories, split purchases and track net worth for free. Existing Family members can sign in separately and make their shared accounts private. New invitations and sharing additional accounts are paused.',
      'In Overview, choose Import statements or Add manual account. For a file, look for Download or Export transactions at your bank and choose CSV, OFX, QFX, QBO or CAMT.053. Pick the matching account or add a manual account, then review the entries before saving.',
      'To organize future entries, open a saved purchase or deposit in a private manual cash, bank or credit card account. Under Organize, choose Set up a rule. Rules fill missing details on matching manual entries and supported statement imports in that account.',
      'Bank connections are optional. SimpleFIN Bridge is a separate paid service. New setup and SimpleFIN imports are paused. Manage that subscription directly with SimpleFIN.',
      'Mintea Connect is a proposed U.S. paid plan for automatic bank updates. Public enrollment is closed. If it becomes available, checkout will show the price and renewal terms before you decide. See Connect terms for the proposed limits and how billing would work.',
    ], command: 'import', relatedTopics: ['split-purchase', 'organize-purchase', 'manual-rules'],
  },
  {
    id: 'manual-rules', group: 'Getting started', title: 'How do rules work without a bank connection?',
    exactMatchOnly: true, exactAliases: ['transaction rules'],
    paragraphs: [
      'In Activity, open a saved purchase or deposit in a private manual cash, bank or credit card account you own. Under Organize, choose Set up a rule. Use the saved category or merchant, add a tag or flag matching entries for review.',
      'Rules match future entries you record by hand or import from a supported statement file in that account. The description must match apart from capitalization and extra spaces. Your chosen category takes priority and existing transactions keep their saved details.',
      'Open Transaction rules to manage saved rules. Sharing the account pauses its manual rules.',
    ], command: 'transactions',
  },
  {
    id: 'import', group: 'Getting started', title: 'How do I bring in a statement?',
    aliases: 'upload csv ofx qfx qbo quickbooks quick books web connect camt camt053 iso 20022 xml excel monarch money rocket rocketmoney mint apple card wallet monthly statement file duplicates switch duplicate payment overlap',
    exactAliases: ['Mint CSV', 'import statements', 'transaction file', 'transactions file', 'duplicate refund', 'duplicate card payment', 'duplicate deposit', 'double counted refund', 'double counted deposit', 'check for imported rows', 'check an import', 'import result uncertain', 'bank posted twice',
      'possible full payment card numbers', 'skip rows with possible card numbers', 'choose corrected file'],
    paragraphs: [
      'File imports are free and work without bank linking. In Activity, choose Import or open Actions → Import transactions. You can also choose Import statements in Overview or from an account.',
      statementPreview,
      statementFollowUp,
      statementSensitivity,
      statementCardNumbers,
      statementOmissions,
      'Use a transaction CSV from your bank, Monarch Money or Rocket Money. For a file with several accounts, match and review one account at a time. Add a manual account while the file is open if you need one. You can keep matching categories after preview. Notes and tags stay in your file. Enter balances separately in Accounts.',
      'You can also use a single bank or card statement in OFX, QFX or QuickBooks Web Connect (.qbo) format. Mintea reads CAMT.053 XML for one bank account (camt.053.001.08 and camt.053.001.10).',
      'For Apple Card, open the card in Wallet on iPhone. Tap Card Balance, select a monthly statement, then choose Export Transactions and CSV. Choose a USD credit card you own in Mintea. If your bank still sends updates, refresh the card first and skip entries that may arrive later. Check transaction and clearing dates, purchases, refunds, payments and who can see the account. The Purchased By column stays out of Mintea. This is a file import. Repeat it for each month you want to add.',
      'Imported card payments count as transfers even if you have no checking account in Mintea. You can link each card payment to its bank withdrawal in Activity. Refunds and credits reduce spending. Choose the original purchase category in Activity to reduce spending in that category. The import does not update your balance.',
      'If a bank posts a second copy, choose Review overlaps in Import transactions. You can compare purchases, refunds and card payments, plus some deposits and refunds in linked checking and savings accounts. If no match appears, check Activity. Compare both entries with your statement before hiding an extra copy. The bank entry stays visible. You can undo a hide.',
      'Choose the original account in the statement’s currency. For CSV, match the columns and check the dates and amount signs. Review possible duplicates and charges that may still be pending before importing.',
      'When Plan next import appears after a completed statement import, choose one check-in or Monthly for 6 months. Review the dates and import the calendar file yourself. You still need to download and import each statement.',
    ], command: 'import',
  },
  {
    id: 'unsupported-bank', group: 'Getting started', title: 'What if I can’t find my bank?',
    aliases: 'bank not listed unavailable unsupported missing institution plaid alternative',
    exactAliases: ['can’t find my bank', 'cannot find my bank', 'bank not supported', 'unsupported bank', 'bank unavailable',
      'bank not listed', 'bank isn’t listed', 'bank isn’t supported'],
    paragraphs: [
      'Look for Download or Export transactions in your bank’s app or website. File imports are free with CSV, OFX, QFX, QBO or CAMT.053. In Import transactions, choose the existing account that matches the file, or add a manual account if it’s missing. If your bank only offers PDFs, record transactions by hand in Activity.',
      'Review the transactions and possible duplicates before importing. New connections and imports through the separate paid SimpleFIN Bridge service are paused.',
      bankCoverageHelp,
    ], command: 'import',
  },

  {
    id: 'simplefin', group: 'Getting started', title: 'Can I use another service if Plaid misses my bank?',
    aliases: 'simple fin simplefin bridge bank feed alternate bank connector other bank provider',
    exactAliases: ['simplefin', 'simplefin bridge', 'simplefin already imported', 'simplefin changed transaction',
      'simplefin duplicate transaction', 'simplefin import receipt', 'check import receipt', 'simplefin import interrupted'],
    paragraphs: [
      'New SimpleFIN setup, previews and imports are paused. Existing subscribers can still manage a saved connection. Statement files are free to import.',
      'For past imports, Mintea keeps a private import receipt for each posting. A posting could be skipped if it was previously saved, even if you edited, moved, split or deleted it or chose a different destination.',
      'If a posting changed, compare its date, amount, currency and description with Activity before making a correction manually. If you’re unsure whether an import finished, check Activity for the original posting before importing a statement.',
      'Open Import → Manage SimpleFIN connection. Choose Forget SimpleFIN connection to remove saved access from Mintea, then revoke access in SimpleFIN. Your imported transactions and private import receipts stay in Mintea.',
    ], command: 'import',
  },
  {
    id: 'budget', group: 'Getting started', title: 'How do I set my first spending limit?',
    aliases: 'category cap weekly rollover currency usd',
    paragraphs: [
      'Open Budget, choose a month and set a limit for one expense category, such as groceries. Budget uses US dollars. For other currencies, choose that currency in Reports.',
      'A fixed limit reserves money for a specific category. Flexible categories share the remaining room. Open a category to see which purchases and credits count.',
    ], command: 'budget',
  },
  {
    id: 'worth', group: 'Accounts and activity', title: 'What changed my net worth?',
    aliases: 'track assets liabilities debt chart missing history carried forward currency exchange rate fx',
    paragraphs: [
      'Choose a period on the Overview chart, then open What changed? to compare each account’s starting and ending balance. View values shows the dates. A carried balance uses the most recent earlier reading.',
      'Choose View accounts below the chart to see the current balances in that currency. If the chart covers fewer accounts, its last point can differ from the current totals.',
      'For accounts in different currencies, go to Accounts → Combined net worth. Check the exchange rate dates and any missing balances before comparing two totals.',
    ], command: 'overview',
  },
  {
    id: 'transfer', group: 'Accounts and activity', title: 'Is a credit card payment an expense?',
    aliases: 'transfer pair duplicates match double counting card purchase',
    paragraphs: [
      'A card purchase is spending. Paying the card from checking moves money between your accounts. Counting both as expenses would count the purchase twice.',
      'In Transactions, open the payment and check both sides of a suggested transfer before pairing them. Check the accounts, dates and amounts. If a fee is separate, keep it as an expense.',
    ], command: 'transactions',
  },
  {
    id: 'bank', group: 'Accounts and activity', title: 'Why is my bank missing new transactions?',
    aliases: 'stale disconnected plaid reconnect delayed refresh sync balance',
    paragraphs: [
      'Open Settings → Banks → Bank connections and check the latest update. A bank can send a balance before its transaction history. Reconnecting live banks is paused. If access has ended, import a statement into the matching account or disconnect the bank.',
      'For an eligible connection, choose Refresh banks to sync transactions and check the latest balances available from Plaid. On a phone, pulling down on Overview or Accounts reloads the data already saved in Mintea.',
      'Check your bank directly for current balances. Adding the same bank again can create duplicate accounts.',
    ], command: 'bank-settings',
  },
  {
    id: 'bank-return', group: 'Accounts and activity', title: 'What if bank sign-in was interrupted?',
    aliases: 'plaid timed out stuck stalled failed expired authorization connection lost duplicate connections returning',
    exactAliases: ['different bank', 'check bank connections', 'lost bank connection', 'retry this bank connection', 'waiting for plaid'],
    paragraphs: [
      'Open Settings → Banks → Bank connections. Choose Check bank connections if it appears. An earlier attempt can still finish after you check. Review your saved connections to avoid adding the same bank twice.',
      'New live connections and reconnecting are paused. If the bank is listed, you can check its status or disconnect it. A connection that needs a new sign-in may stop receiving updates.',
      'In a limited pilot, an unfinished sign-in can still count toward your bank limit. It can also delay leaving a Family or deleting your account. If the review stays open, contact support without sending bank details or codes.',
      'If your bank is unavailable, choose Import statements. Match the file to the existing account and review possible duplicates. Add a manual account only if you don’t have a matching account.',
    ], command: 'bank-settings',
  },
  {
    id: 'totals', group: 'Accounts and activity', title: 'Why do spending totals differ?',
    exactAliases: ['pending refund', 'refund pending'],
    aliases: 'reports budget net income credit refund pending split categories transfer balance savings rate uncategorized inflows',
    paragraphs: [
      'First match the dates, currency and accounts. Posted spending excludes pending charges and transfers. Splits count once, across their categories.',
      'A $50 purchase and a $10 refund in the same expense category leave $40 of spending. A view of money moving in and out shows $50 out and $10 in. Both leave you $40 lower.',
      'Your savings rate is net cash flow divided by positive net income. If net income is positive only because of uncategorized credits, choose Review inflows and savings rate to see the calculation and check those entries.',
      'Open a total to see its entries. Check the Budget exclusions and the reporting time zone under Settings → Profile if a purchase still looks out of place.',
    ], command: 'reports',
  },
  {
    id: 'find-purchase', group: 'Accounts and activity', title: 'How do I find a purchase by merchant?',
    aliases: 'global search transactions find activity description name words memo notes keyboard shortcuts',
    paragraphs: [
      'Open Search on Overview or in the sidebar. On a phone, you can also open More → Find pages or transactions. Type a merchant, a description or an amount, then choose Search transactions.',
      'Try coffee seattle. Mintea can find Coffee Shop #123 with Seattle in the note, even if you type the words in reverse order. For a reference with digits or punctuation, type it as it appears on the transaction.',
      'On a small screen, choose Show results when it appears to close the keyboard or filter controls and return to the list. Your search and filters stay in place.',
      'If you already have a search open, choose Start new search to replace it and clear the filters. Choose Keep current search to leave it as it was.',
    ], command: 'transactions',
  },
  {
    id: 'find-amount', group: 'Accounts and activity', title: 'How do I find a transaction by amount?',
    aliases: 'find exact amount search value price spent money in out',
    paragraphs: [
      'Type the amount in the Transactions search box. Choose Find exact amount to apply it as a filter. Until you choose it, the search still looks for text.',
      'Try -11.32 for money out or +11.32 for money in. The other filters stay in place. Include a currency code, such as CHF -12.34, to match only purchases in that currency.',
      'For a split purchase, a category, merchant or tag filter checks the amount of each matching part. Clear those filters to look for the total on your statement.',
      'A symbol such as $ can refer to several currencies. If you choose Across currencies, it clears the previous currency filter. Mintea matches the original amount without converting it.',
    ], command: 'transactions',
  },
  {
    id: 'category-update', group: 'Accounts and activity', title: 'How do I check or undo a category update?',
    aliases: 'bulk edit purchases categorize batch change several categories at once interrupted retry',
    paragraphs: [
      'In Transactions, choose Select and pick up to 100 entries. Choose Actions → Categorize. Check which entries qualify before choosing a category. Split purchases and matched transfers are skipped.',
      'If you lose the confirmation, choose Check update to see whether the change saved. This does not send the edit again. Keep the notice open until you have checked it.',
      'Choose Undo to restore the previous categories together. A later edit or a change in access can make Undo unavailable. Refresh Transactions to check the current categories before trying again.',
    ], command: 'transactions',
  },
  {
    id: 'wrong-charge', group: 'Accounts and activity', title: 'What if a charge is wrong or I don’t recognize it?',
    aliases: 'unrecognized charge unknown suspicious fraud unauthorized dispute duplicate card purchase transaction incorrect amount date merchant bank',
    exactAliases: ['dispute'],
    paragraphs: [
      'Check the charge in your bank or card issuer’s app. If it looks unauthorized, contact the issuer promptly through its official app or the number on your card. Editing or hiding a transaction in Mintea cannot reverse a charge or open a dispute.',
      'If the bank record is right, compare the account, posted date, amount and merchant with Details in Mintea. A pending authorization can change before posting. Check for a manual or imported copy before treating two entries as separate charges.',
      'If you edited the amount or date, you may be able to restore a verified value under Bank import. Keep account numbers, statements and receipts out of public bug reports.',
    ], command: 'transactions',
  },
  {
    id: 'bank-restore', group: 'Accounts and activity', title: 'How do I restore a bank amount or date?',
    aliases: 'review bank date amount posted purchase correction undo override resume sync',
    paragraphs: [
      'Your edits can stay in Mintea after a bank refresh. Open a posted purchase in your own private connected account. Save or reset any draft. Under Details → Bank import, choose Review bank amount or Review bank date.',
      'Compare the values and restore one field at a time. That field will follow future bank updates. Other edits stay in place. Restoring a value changes only your records in Mintea.',
      'Pending charges, transfers, splits and some purchases linked to bills are ineligible. Older purchases may have no verified bank value yet. Check your statement if there’s no comparison available.',
    ], command: 'transactions',
  },
  {
    id: 'split-purchase', group: 'Accounts and activity', title: 'How do I split a transaction?',
    paragraphs: [
      'In Activity, open a saved purchase. Choose Actions → Add split. Enter amounts or percentages for at least two parts, choose a category for each and select Save split. The parts must add up to the purchase total.',
      'To change the parts later, open the original transaction and choose Actions → Edit split. Transfers can’t be split.',
    ], command: 'transactions', relatedTopics: ['receipt-prices'],
  },
  {
    id: 'organize-purchase', group: 'Accounts and activity', title: 'How do I add a memo, tag or category?', exactMatchOnly: true,
    paragraphs: [
      'When recording a purchase by hand, open Add tags or memo to enter a note or choose tags. In the tag picker, type a name to find an existing tag or create a new one.',
      'For a saved purchase, open Details in Activity. Use Memo to add a note. Under Organize, choose tags or a category and save your changes.',
      'To make a custom category, open Categories, choose a group and select Add category. Then choose the new category on your transaction.',
    ], command: 'transactions',
  },
  {
    id: 'receipt-prices', group: 'Accounts and activity', title: 'How do I split a purchase using a receipt?',
    aliases: 'ocr scan cancel reading item prices photo camera image jpeg png attachment category split saved receipt',
    paragraphs: [
      'New receipt uploads and scanning are paused. You can still open a saved receipt and enter its prices by hand. You don’t need to upload a picture.',
      'Open an eligible posted purchase in your account. Choose Calculate from receipt, then enter the prices or choose Paste receipt text. Check the amounts and assign a category to each item.',
      'Review allocation shows how tax or any difference is shared across the items. If everything belongs in one category, set it under Details instead. Save split stores the category amounts.',
    ], command: 'transactions',
  },
  {
    id: 'restore', group: 'Accounts and activity', title: 'Where did my manual account go?',
    aliases: 'recently removed hidden private recover deleted missing',
    paragraphs: [
      'Check the hidden accounts in Accounts. You can restore an eligible manual account for up to 30 days. Open Recently removed, or choose Review removed accounts if your list is empty. Review the entries before choosing Restore privately.',
      'After 30 days the account leaves Recently removed. Its history and import records can remain in Mintea. To ask for erasure, use the Privacy contact on the Privacy policy page.',
      'Restoring keeps the account private. Check any transfer matches and sharing choices again. Some removals, including properties and investment accounts, have no recovery option.',
    ], command: 'accounts',
  },
  {
    id: 'credit-score', group: 'Accounts and activity', title: 'Where can I find my credit score?',
    aliases: 'get free check reporting export download track history fico vantagescore bureau equifax experian transunion reminder calendar plan check-in',
    exactAliases: ['credit score', 'credit scores', 'get credit score', 'free credit score', 'credit score reporting',
      'check credit score', 'where get credit score', 'export credit history', 'export credit scores'],
    paragraphs: [
      'Check your bank or credit card app, your statement, or a lender you already use. Some offer a score for free. Look for the score date, the bureau and the scoring model, such as FICO Score 8 or VantageScore 3.0.',
      'A credit report lists your credit history and may omit the score. Mintea does not pull your credit file or calculate a score. You can record a score you already have in Credit center. Compare entries from the same bureau and model.',
      'Sign in and open Credit center → Add a score. Choose the bureau, model and date shown with that score. If any are missing, ask the source before recording it. Your scores and report review dates stay private to you, even in a Family. Choose Export to download the scores and dates you entered. If you have only saved review dates, choose Export review dates. Keep the file private.',
      'To plan your next review, choose Plan a report check-in. Pick a future date, review the event and open the downloaded file in your calendar. The title is “Personal check-in”. Other people with calendar access may see it.',
    ], command: 'credit',
  },
  {
    id: 'card-check-ins', group: 'Accounts and activity', title: 'How do I set free card check-ins?',
    exactAliases: ['card check-ins', 'card reminders', 'card reminder calendar', 'plan free reminders', 'card activity reminders'],
    aliases: 'card credit calendar reminder reminders check-in activity planned purchase autopay download share organizer',
    paragraphs: [
      'Open Credit center → Card check-ins → Plan free reminders. Choose a first date and a frequency. Preview one year of dates before saving. Planning is free and Mintea makes no charges or payments.',
      'Choose Download reminders on the web or Save or share reminders on iOS and Android. Import the calendar file once. If your phone can’t import it, open the file on a computer. Mintea sends no notifications. Set alerts or change imported dates in your calendar.',
      'Each all-day event is named “Personal check-in”. Choose a private calendar if others can see your events. An online calendar may sync the dates and titles to its provider. Your calendar provider controls sharing, storage and alerts after import.',
    ], command: 'credit',
  },
  {
    id: 'free-credit-reports', group: 'Accounts and activity', title: 'Where can I get a free U.S. credit report?',
    aliases: 'get free credit reports request download find check access annualcreditreport bureau equifax experian transunion',
    paragraphs: [
      'AnnualCreditReport.com is the official site for free U.S. credit reports. You can request a report from Equifax, Experian, and TransUnion each week. A credit report shows your credit history. Credit scores are separate.',
      'You do not need a Mintea account. Request your report and enter any identity details directly on AnnualCreditReport.com.',
    ],
    creditReportLinkLabel: 'Open AnnualCreditReport.com',
  },
  {
    id: 'credit-protection', group: 'Accounts and activity', title: 'How do I dispute a credit report error or freeze my credit?',
    aliases: 'equifax experian transunion lift security unfreeze fraud alert identity theft bureau',
    paragraphs: [
      'You do not need a Mintea account. Choose Dispute an error for each bureau listing the mistake. Contact the company that supplied the information, too.',
      'Choose Freeze or unfreeze to manage a free security freeze separately at each bureau. For a Fraud alert, contact one bureau. It must tell the other two.',
      'Complete each step on the bureau’s own site. Mintea cannot file a dispute, freeze credit or place an alert. For an unfamiliar card charge, contact your card issuer promptly.',
    ], command: 'credit',
  },
  {
    id: 'subscriptions', group: 'Bills and planning', title: 'Can Mintea cancel a subscription for me?',
    aliases: 'subscriptions unsubscribe stop payment charge renewal recurring bill saving price',
    paragraphs: [
      'Use the provider or app store on your receipt to cancel. Ask when access ends, whether a final charge applies, and how to get written confirmation. You can use the guides and request template without tracking the subscription in Mintea.',
      'For a tracked subscription, open it under Active and choose Cancellation options to record the effective date once the provider confirms it. Recording the date updates your Mintea schedule.',
    ], command: 'bill-cancellation', billGuide: 'cancel',
  },
  {
    id: 'negotiate-bills', group: 'Bills and planning', title: 'How do I ask for a lower bill?',
    aliases: 'negotiate negotiation bills compare prices written quote offers retention lower price reduce provider billing support',
    exactAliases: ['compare bill', 'compare bills', 'negotiate bill', 'negotiate bills'],
    paragraphs: [
      'Use your provider’s official billing or retention channel. Request a written quote for the same service, including the billing frequency, dates, taxes, fees, and the price after any promotion. Confirm any change directly with your provider.',
      'For a tracked bill, open it in Manage and choose Compare prices to compare the first-year costs using the terms you enter.',
    ], command: 'bill-negotiation', billGuide: 'negotiate',
  },
  {
    id: 'bill-request-status', group: 'Bills and planning', title: 'How do I check a bill request?',
    aliases: 'private history cancellation negotiation status subscription review',
    paragraphs: [
      'Open Bills → Bill requests and choose the request to see its history. If you see Review bill requests, start there. Only you can see your requests in your household.',
      'A closed request alone does not confirm a change to your service. Check the date and any final charges or new price with your provider. Review your tracked schedule separately in Mintea.',
    ], command: 'bill-requests',
  },
  {
    id: 'forecast', group: 'Bills and planning', title: 'Will a purchase leave enough cash?',
    aliases: 'plan afford shortfall cushion paycheck payday scenario test future',
    paragraphs: [
      'In Plan, open Cash flow and choose Test a purchase. Check the opening cash, pay dates and bills. Enter a cost, purchase date and the minimum balance you want to keep.',
      'Compare the lowest projected balance with your minimum. Review excluded payments and estimates before acting. A projection cannot guarantee that a bank will approve a payment.',
    ], command: 'cash-outlook',
  },
  {
    id: 'goals', group: 'Bills and planning', title: 'How can I plan for a savings goal?',
    aliases: 'monthly contribution transfer target deadline vacation',
    paragraphs: [
      'Open Plan → Savings. Enter your goal, amount already saved and monthly contribution. Add a deadline to compare that pace with the amount needed each month.',
      'Recording a contribution tracks progress in Mintea. Make any transfer yourself through your bank. Confirm that the same deposit is counted only once.',
    ], command: 'goals',
  },
  {
    id: 'debt', group: 'Bills and planning', title: 'Which debt should I pay first?',
    aliases: 'loan interest rate credit card avalanche snowball payoff apr',
    paragraphs: [
      'Open Plan → Debt and enter your balances, annual rates and minimum payments. Avalanche prioritizes the highest rate. Snowball prioritizes the smallest balance.',
      'Use the same extra monthly payment to compare total interest and payoff dates. These estimates assume stable rates and payments. Check the terms on your statements.',
    ], command: 'debt-payoff',
  },
  {
    id: 'holdings', group: 'Bills and planning', title: 'How do I track investment returns?',
    aliases: 'portfolio stocks investments holdings price history deposits lots gain loss',
    paragraphs: [
      'In Investments, review the account’s recorded balances. Record deposits and withdrawals so changes in invested cash can be separated from gains and losses.',
      'Add holdings or import positions to see how your investments are allocated. Entered prices and comparison returns are manual. Check their dates and currency against your statements.',
    ], command: 'holdings',
  },
  {
    id: 'sign-in', group: 'Sign-in and access', title: 'How do I get back into my account?',
    aliases: 'login forgot password reset locked out signup confirmation email recovery link verify 2fa mfa two factor code apple relay forwarding hide my email',
    paragraphs: [
      'If you use a Mintea password, choose Forgot your password? on the sign-in screen. To change your Mintea password while signed in, open Settings → Access → Password and sign-in and choose Email me a reset link. Stay signed in and open the newest link in the browser or on the device that requested it.',
      'If you used Google or Apple, choose Continue with Google or Sign in with Apple when available, then select the same account you used before. If sign-in fails while opening the iOS or Android app, choose Home when it appears to return to Welcome.',
      'If Continue with Google is unavailable, choose Previously used Google? on the web or Used Google on the web? in the iOS or Android app. Enter the verified email address you used with Google and choose Send reset link. Open the newest link in the browser or on the device that requested it to set a Mintea password for your existing account.',
      'If Sign in with Apple is unavailable, choose Forgot your password? and enter the exact email on your Mintea account. If you used Hide My Email, look for Mintea under Sign in with Apple in your Apple Account settings and use the relay address shown there. Open the newest link in the browser or Mintea app where you requested it. If the link doesn’t arrive, check spam or use Account support on this page without signing in.',
      'If your confirmation email never arrived, check spam or choose Resend confirmation on the sign-in screen. If a link expired, was already used, or failed after opening inside your mail app, request a fresh confirmation or password reset. Open the newest link in the browser or Mintea app where you made the request.',
      'If Mintea can’t send account email, try the sign-in method you used before. If you still need help, use Account support on this page. You can email without signing in. Never share passwords, verification codes or sign-in links.',
      'If you enabled two-factor sign-in, use an enrolled authenticator. A password reset still requires that second step.',
    ],
  },
  {
    id: 'restore-sign-in', group: 'Sign-in and access', title: 'Why can’t Mintea restore my sign-in?',
    aliases: 'saved sign-in sign-in storage unavailable offline restore forget session browser device unlock site data',
    paragraphs: [
      'On a phone or tablet, unlock the device. On the web, check that your browser allows Mintea to use site data. Return to Mintea and choose Try again. Restoring a sign-in may need an internet connection.',
      'When Forget this sign-in is available, you can remove the saved sign-in from this device even while offline. You’ll need to sign in again when you’re online. Your Mintea account and data stay intact.',
    ],
  },
  {
    id: 'alert-email', group: 'Sign-in and access', title: 'How do I manage alert emails and Quiet hours?',
    aliases: 'unsubscribe opt out stop notifications quiet optional reminders inbox preferences',
    paragraphs: [
      'Open Alerts → Preferences to review Connection health, Budget updates, Family membership and Weekly review reminder. New optional email signups and delivery are paused. All four start off. You can turn off one topic or choose Turn off optional alert emails. Your in-app choices stay the same.',
      'Use Quiet hours to pause delivery of those four optional emails and matching phone notifications before Mintea sends them. Messages already on their way can still arrive. Saving records your household’s current time zone and uses it for your personal schedule when you travel. Your topic choices still apply, and you can check your Alerts inbox anytime. Requested messages and account security emails can still arrive during Quiet hours. Family access notices in Alerts are always available.',
      'When available, Mintea starts sending at most one new optional email in any 24 hours and three in any seven days across all four topics. Emails can reach your inbox later. Weekly review reminders can start on Monday at 9 AM in your household’s time zone. Importing purchases won’t email you about each transaction.',
      'Use the link in a past optional alert email or choose Unsubscribe in your inbox. Eligible links work without signing in for at least 60 days after the email was sent to your current address. This stops topics that have stayed on since the email. Some older links were already removed. If the link is unavailable or you want to change a later choice, open Alerts → Preferences. If you can’t sign in, use Account support on this page.',
      'Alerts shows when your Family role changes or a new member gains access to accounts you share. Where available, Family access emails are separate from optional alerts and Quiet hours. If you don’t recognize a change, review Family → People and contact support.',
    ], command: 'alert-preferences',
  },
  {
    id: 'sign-in-email', group: 'Sign-in and access', title: 'How do I change my sign-in email?',
    aliases: 'update email address new login pending verification old inbox',
    paragraphs: [
      'Open Settings → Access → Sign-in email. When available, Change sign-in email requires a Mintea account that signs in only with email. Enter the new address and choose Send confirmation emails. Confirm the request in both inboxes. Until both are confirmed, continue signing in with the current address.',
      'Choose Check email status to see whether a change is pending. Sending another request replaces the previous one. Manage the address for your Google or Apple account in that provider’s settings.',
      'Once your address changes, all four optional alert email topics turn off. They stay off if you change back. Review them in Alerts → Preferences.',
      'Your Family can see your confirmed email in People. New Family invitations and joining are paused, including with older links. If you only want to use a different Mintea account, choose Switch account in Profile.',
    ], command: 'email',
  },
  {
    id: 'authenticator', group: 'Sign-in and access', title: 'What if I lost my authenticator?',
    aliases: 'lost phone new device second backup verification code authenticator app two factor broken missing cannot verify',
    paragraphs: [
      'If you added another authenticator, choose it on the verification screen and use its current code. Check that the device clock is set automatically if a fresh code fails.',
      'Still signed in on a verified device? Keep that session open. Choose Settings → Access → Two-factor sign-in → Add authenticator. Verify the new one before removing a lost device. Keep a second authenticator on a separate device for backup.',
      'A password reset cannot replace this second step. If you have no enrolled device or verified session, check your authenticator provider’s recovery options. If an Account support address appears here, use it for private guidance. Never share passwords, setup keys, QR codes or verification codes.',
    ],
  },
  {
    id: 'session', group: 'Sign-in and access', title: 'How do I sign out or switch accounts?',
    aliases: 'logout log off signout logoff switch user users change account profile session this device phone uninstall reinstall',
    exactAliases: ['sign out', 'log out', 'logout', 'log off', 'switch user', 'switch users',
      'switch account', 'switch accounts', 'switch to another account', 'switch to a different account', 'sign in as a different user', 'sign in with another account',
      'sign out all tabs', 'log out all tabs', 'logout all tabs', 'log off all tabs',
      'sign out all browser tabs', 'log out all browser tabs', 'logout all browser tabs',
      'sign out all tabs in this browser', 'log out all tabs in this browser', 'logout all tabs in this browser',
      'sign out every tab', 'log out every tab', 'logout every tab',
      'sign out only this browser', 'log out only this browser', 'sign out of this browser', 'sign out at this web address',
      'sign out here too', 'log out here too', 'switch user without signing out'],
    paragraphs: [
      'Open Profile in the sidebar or More → Profile on a phone. Choose Sign out or Switch account next to your name. Check the email and confirm. You can also find both actions in Settings → Access.',
      'If Mintea is locked on your phone, choose Switch account or Sign out on the lock screen. You can leave without unlocking the previous account.',
      'If Mintea takes a while to check account access, you can choose Switch account or Sign out on that screen. You can sign out offline. Sign in again when you have a connection.',
      'Before you uninstall Mintea or give someone else your phone or tablet, sign out and wait for the sign-in screen. If you no longer have the device, use Sign out other devices from a device you trust.',
      'Signing out or switching accounts clears savings goals and scenarios kept only for this session. You keep synced goals. In the iOS or Android app, use Save on this device in Plan before signing out to keep local goals and scenarios for your next sign-in.',
      'On a shared computer, sign out before you leave. This signs you out in all tabs at the same Mintea web address. If you signed in at another Mintea web address, sign out there too. If you no longer have access to that computer, use Sign out other devices from a device you trust.',
      'Switch account signs you out here and opens sign-in. Enter the other account’s email and password or use a sign-in provider shown on that screen. When you see Choose a Google account, use it to select the other account. Other devices stay signed in and your bank connections stay in place.',
    ], command: 'session',
  },
  {
    id: 'other-sessions', group: 'Sign-in and access', title: 'Can I sign out other devices?',
    aliases: 'remote signout logout everywhere shared computer stolen phone forgot left',
    exactAliases: ['sign out another device', 'log out another device', 'logout another device',
      'sign out another phone', 'log out another phone', 'logout another phone',
      'sign out another computer', 'log out another computer', 'logout another computer',
      'sign out all devices', 'log out all devices', 'logout all devices',
      'sign out other devices', 'log out other devices', 'logout other devices',
      'sign out every device', 'log out every device', 'logout every device',
      'sign out all sessions', 'log out all sessions', 'logout all sessions',
      'sign out everywhere', 'log out everywhere', 'logout everywhere', 'log off everywhere',
      'sign out everywhere except here', 'log out everywhere except here', 'logout everywhere except here',
      'sign out everywhere except this device', 'log out everywhere except this device', 'logout everywhere except this device',
      'sign out all tabs on another device', 'log out all tabs on another device', 'logout all tabs on another device'],
    paragraphs: [
      'From a device you trust, open Settings → Access → Sign out other devices. Review your email and choose Confirm sign-out. This browser or app and tabs sharing this login stay signed in.',
      'To sign out everywhere, choose Sign out here too after Mintea confirms the other-device sign-out. This opens the usual sign-out review for this device. Check your email and confirm when you’re ready.',
      'Other sessions cannot renew. They may still work until their current access expires. This does not erase files saved on another device or sign you out of Google or Apple.',
      'If someone else might know your password, change it as well. Use Password and sign-in for a Mintea password, or secure your account with the provider you use to sign in.',
    ], command: 'other-sessions',
  },

  {
    id: 'invitation', group: 'Sign-in and access', title: 'Why can’t I join a Family?',
    aliases: 'invite partner household member invitation shared link merge',
    paragraphs: [
      'New Family invitations and joining are paused, including with an older link. Switching accounts never joins a Family automatically. Keep your records. Removing an account will not make an invitation work.',
      'Already a member? Sign in with the email you used to join and open Family → People. Use Switch account in Profile if someone else is signed in. Other members can see your sign-in email and any display name.',
      'The owner can still revoke a pending invitation. If you received an invitation in error, ask the Privacy contact for help without forwarding the private link.',
    ], command: 'family',
  },
  {
    id: 'leave-family', group: 'Sign-in and access', title: 'How do I leave a Family and keep my account?',
    aliases: 'partner move separate household separation exit stop sharing split divorce',
    paragraphs: [
      'If you only want to switch users on this device, use Switch account in Profile. Signing out keeps your Family membership.',
      'To review leaving a Family with other members, choose Family → People → Separation review. Review any records or ownership that need attention. You can make a shared account private without leaving.',
      'When eligible, choose Review leaving Family. You keep your sign-in and start a personal workspace. The Family keeps its shared records and you lose access to them. People may still have copies they saved. Stay in Family cancels the change.',
    ], command: 'family',
  },
];

const privacy: readonly GuideTopic[] = [

  {
    id: 'policy-changes', group: 'About this policy', title: 'How will I know if this policy changes?',
    aliases: 'privacy policy version date effective prior previous update notice material changes',
    exactAliases: ['privacy policy changes', 'material change', 'previous policy'],
    paragraphs: [
      'The revision date at the top identifies the text you’re reading. You can print or save this page for your records. Ask the Privacy contact about an earlier version and include the date if you know it.',
      'Before a material change to how Mintea collects, uses or shares personal information takes effect, we’ll update this page with what is changing, why and when it starts. We’ll also notify affected account holders in Mintea or at their account email. If a change requires your consent, we’ll ask before applying it to your information.',
    ],
  },
  {
    id: 'family', group: 'What others can see', title: 'Who can see my balances and purchases?',
    aliases: 'privacy visibility private partner spouse shared family members hide invitation',
    exactAliases: ['invitation email', 'Family invitation retention'],
    paragraphs: [
      'Family → People shows your sign-in email, your role and any display name to other members. Setting or removing a display name does not hide your email.',
      'New invitations are paused. For past invitations, Mintea saves the invited email address even if that person has no account. The Family’s invitation record can remain after the link expires, the owner revokes it or the invited person deletes their account.',
      'Private accounts and their transactions are visible only to their owner in the household. Members with Family access can see the shared account’s balance and its past and future transactions. Adding members is paused. A future member could also see the account’s history if joining reopens.',
      'New manual accounts and properties stay private while new sharing is paused. A previously shared property can show its address, value and history. Open Family → Account sharing to review your choices. Hiding an account from a list does not change who can see it.',
    ], command: 'family',
  },
  {
    id: 'sharing', group: 'What others can see', title: 'Are budgets, bills and receipts shared?',
    aliases: 'family private photos scan goals report limits',
    paragraphs: [
      'Monthly category limits are shared. Members can see different spending totals because each person sees the activity they can access. A saved personal report or private bill stays with you unless you choose to share a view.',
      'Family goals, reports and eligible bill schedules have separate sharing choices. Receipt files belong to the person who attached them, even on a shared transaction. Someone who already saved a copy of a file can keep it after access changes.',
    ],
  },
  {
    id: 'device-session', group: 'What others can see', title: 'How do I end my Mintea session?',
    exactAliases: ['sign out', 'log out', 'logout', 'log off', 'switch account', 'switch accounts', 'switch user',
      'sign out of this browser', 'log out of this browser', 'sign out at this web address', 'log out on my phone'],
    aliases: 'log off logout logoff signout switch accounts user users change different here phone computer browser web address',
    paragraphs: [
      'On a shared device, open Profile or Settings → Access. Choose Sign out or Switch account, check the current email address, and confirm. Switch account opens sign-in so you can use another Mintea account.',
      'On the web, this signs you out in all tabs at the same Mintea web address. In the mobile app, it signs you out on this device. Mintea stays signed in elsewhere. Banks stay connected. You’ll lose unsaved drafts and any savings goals or scenarios kept only for this session. You keep synced goals and plans saved on this device. Files you downloaded remain where you saved them.',
    ], command: 'session',
  },
  {
    id: 'screen', group: 'What others can see', title: 'How do I hide details on a shared screen?',
    aliases: 'hide show balances mask amounts figures overview presentation password biometric lock screenshot security device',
    exactAliases: ['hide balance', 'hide balances', 'show balance', 'show balances', 'hide overview details', 'show overview details',
      'mask balances', 'screen privacy', 'privacy mode'],
    paragraphs: [
      'On Overview, select the eye button to hide balances, names and charts. Select it again to show those details. Other pages still show your records. Sign out before leaving a shared device.',
      'In the mobile app, Settings → Access → Device app lock can require a passcode or biometrics when you return. Two-factor sign-in is a separate setting for your Mintea account.',
    ], command: 'overview-privacy',
  },
  {
    id: 'storage', group: 'Data and services', title: 'Where does Mintea keep my information?',
    aliases: 'sensitive purchases medical care donations privacy data security hosting server supabase vercel browser cloud apple google session sign in smtp email delivery',
    exactAliases: ['account email', 'password reset email', 'email delivery', 'security email',
      'support email privacy', 'email logs', 'support replies',
      'statement data', 'how is my statement processed', 'statement privacy', 'what does preview send'],
    paragraphs: [
      'Vercel hosts the website. Mintea uses Supabase for sign-in and to store your profile, accounts, transactions, synced goals and other records you save online. We use these records to provide the features you choose, protect access to your account and answer support requests.',
      statementPreview,
      statementFollowUp,
      'A description can include an account or reference number. Skipping a row after preview does not undo sending it for matching.',
      statementSensitivity,
      statementCardNumbers,
      statementOmissions,
      'Don’t put full card numbers in names, notes, searches or support messages. Older versions may send the text before the server refuses a new entry. These checks don’t remove earlier records. Use Privacy contact to ask about a correction without sending the number.',
      'If you choose Google or Apple sign-in where available, that provider handles sign-in and gives Supabase your account identifier, email and available profile details. Apple may provide a relay email address. Family members can see your sign-in email and any display name.',
      'Supabase handles account email for sign-up, password resets, address changes and security alerts. When Mintea uses Resend for delivery, Resend processes the recipient address, message and delivery status. Turning off reminders does not stop account email.',
      'Email to Mintea support is forwarded through ImprovMX to a Gmail inbox. These services handle your address, message and anything you attach. Keep financial details, passwords and verification links out of support email.',
      'ImprovMX keeps delivery logs for seven days. These logs include the subject line, message ID, sender, recipient and forwarding address. The seven days apply only to these logs. Messages can stay in mailboxes longer.',
      'When Mintea uses Resend for a support reply, Resend handles your email address, the reply, any quoted messages and delivery information.',
      'For an email change, Supabase sends a confirmation to your current inbox and your proposed address. Both must confirm before the new address becomes your sign-in email.',
    ], command: 'session',
  },

  {
    id: 'foreign-providers', group: 'Data and services', title: 'Can service providers handle my information outside Canada?',
    aliases: 'foreign providers international transfers processing abroad cross border locations data residency privacy officer',
    exactAliases: ['outside Canada', 'foreign service providers', 'cross-border processing', 'privacy officer', 'privacy and security lead'],
    paragraphs: [
      'Yes. Providers that host the website, handle sign-in, store financial records or deliver email may process information outside Canada. Laws in those countries may let courts or government agencies obtain access to your information.',
      'Use Privacy policy → Privacy contact to email the Privacy and Security Lead to get a written copy of Mintea’s policies and practices for service providers outside Canada. You can ask which countries are involved and how providers collect, use, share or store your information. You don’t need an account or any financial details to ask.',
      'You can also ask how to withdraw permission and what that would mean for your account. Sign-in and online storage are necessary to offer a Mintea account. You can use the sample household without creating one.',
    ],
  },

  {
    id: 'site-storage', group: 'Data and services', title: 'What does Mintea use site storage and service data for?',
    aliases: 'cookie cookies tracking advertising pixels analytics diagnostics ip address local storage secure storage site data',
    exactAliases: ['cookies', 'tracking', 'advertising', 'site storage', 'session storage', 'do not track', 'cross-site tracking',
      'request logs', 'search privacy'],
    paragraphs: [
      'Mintea uses browser storage to remember your appearance preferences and keep you signed in. You can sign out under Settings → Access. Clearing Mintea’s site data in your browser can remove your saved sign-in and preferences there. The mobile apps keep your sign-in session in device secure storage.',
      'An iPhone or iPad can keep saved sign-in information after you uninstall an app. Mintea also checks data stored in the app before restoring a saved sign-in on iOS. If that data is missing, you may need to sign in again. Sign out before removing the app.',
      'Hosting, sign-in and delivery services can process network, device and delivery information such as an IP address or whether a message bounced. These records help load the service, protect access and troubleshoot delivery. Mintea does not sell your financial records or use them for targeted advertising.',
      'When you edit a tag or category group, Supabase checks the previous label before saving your changes. When you search by amount, it uses your filters to find matching transactions.',
      'Service logs can include the URL used for a request. Earlier versions could put a tag name, group name or amount in that URL. Keep private URLs and screenshots of private information out of support messages.',
      'Mintea does not add advertising trackers to follow you across other websites. The website uses the same sign-in and preference storage whether or not your browser sends a Do Not Track signal. External sites you open, such as a sign-in provider or your bank, have their own policies.',
    ],
  },
  {
    id: 'providers', group: 'Data and services', title: 'How does Mintea use Plaid and bank data?',
    aliases: 'credentials access token disconnect consent bank connection plaid phone number returning profile',
    paragraphs: [
      'New live connections and reconnecting are paused. When bank linking is available and you connect or reconnect a bank, Mintea sends your Mintea user ID to Plaid. Enter any bank username, password or verification code only in the Plaid or bank sign-in flow. Mintea does not receive those details. Mintea uses the connection to receive account details, balances and transaction history. Review the accounts you authorize in the bank flow.',
      'If you choose to enter a phone number for a returning Plaid profile, Mintea sends it to Plaid for that session. When the connection is saved, Mintea keeps the number as a private label visible only to the connection owner.',
      'On an existing connection, you can add, change or remove your phone label in Settings → Banks → Edit phone. The change is saved in Mintea and doesn’t update your number with Plaid or your bank.',
      'Plaid can send spending categories along with transaction descriptions. Mintea uses them to assign a spending category. Check it in Activity and correct it if needed. Older records can still contain the bank’s original category.',
      'For posted transactions, Mintea keeps the latest date, amount and currency it receives from the bank separately from your edits. This lets you compare an eligible purchase with your saved version before restoring a value.',
      'Mintea keeps an access token on its server to sync the connection. A completed disconnection removes the token and the phone label from your active Mintea records. Use Settings → Banks to review what happens to saved history. Plaid and your bank handle their own records under their own policies.',
      'To stop future access, disconnect in Settings → Banks. Follow any steps to revoke access with Plaid or your bank. Withdrawal does not by itself erase data already received. Ask the Privacy contact for help if you cannot access Mintea or need to review saved records.',
    ], command: 'bank-settings',
  },
  {
    id: 'connect-billing-data', group: 'Data and services', title: 'What information would Mintea use for Connect billing?',
    aliases: 'connect Stripe RevenueCat privacy payment purchase billing subscription apple google store checkout pseudonymous',
    paragraphs: [
      'Public enrollment for Mintea Connect is closed. If Connect is offered and you choose to subscribe on the web, Stripe’s hosted checkout asks for your contact and payment details, billing address and a U.S. shipping address to check eligibility and tax. Connect is a digital subscription. Nothing will be shipped. Mintea sends Stripe a billing identifier, checkout reference and plan. Mintea uses verified purchase and subscription information to manage access, reconcile payments and respond to billing requests.',
      'If you subscribe in the app, the App Store or Google Play handles your payment. RevenueCat uses a pseudonymous billing identifier and store purchase data to help Mintea verify the plan, renewals, expiration and refunds.',
      'Mintea keeps bank linking separate from billing. It does not send bank sign-in credentials, access tokens, balances or financial transaction history to Stripe, RevenueCat, Apple or Google for Connect billing. Billing providers handle their own records under their own policies.',
    ],
  },
  {
    id: 'simplefin-data', group: 'Data and services', title: 'How does Mintea use SimpleFIN Bridge data?',
    aliases: 'simple fin setup token encrypted credential import disconnect revoke',
    paragraphs: [
      'New SimpleFIN setup, previews and imports are paused. For earlier connections, Mintea exchanged a one-time setup token for read-only access and keeps the resulting credential encrypted on its server. The connection belongs to you in your current household.',
      'Past previews included account names, currencies, balances and posted transactions. The server turned connection, account and transaction identifiers into comparison references. The raw identifiers stay out of the app preview and Mintea’s import receipts.',
      'Older previews cannot authorize new imports during this pause. Preview references can remain on the server until you remove the connection. Transactions already saved to the selected Mintea account stay there. People with access to a shared account can see them.',
      simplefinReceiptPrivacy,
      'Forget the connection in Import to remove the saved credential and preview references from Mintea. Leaving your current household or deleting your account also removes them. Revoke access separately in SimpleFIN. Imported transactions stay in Activity when you forget the connection.',
    ],
  },
  {
    id: 'property-services', group: 'Data and services', title: 'What do address lookup and property estimates share?',
    aliases: 'photon komoot census geocoder rentcast valuation property type bedrooms bathrooms square footage canadian property cad other asset',
    paragraphs: [
      'External address searches and property estimates are paused. You can enter an address and value manually. Open the property to turn off monthly estimates or save a manual value. Stopping estimates doesn’t erase earlier valuations or recall a request already sent.',
      'Add property accepts U.S. addresses and USD values. For a Canadian property, choose Accounts → Add manual account → Other asset and set the currency to CAD. This records a balance without an address or estimates.',
      'Earlier address searches could send the text you typed to Photon by Komoot and, if it returned no usable match or was disabled, to the U.S. Census Geocoder. Older property records can include coordinates.',
      'An earlier RentCast estimate could share the address and any property type, bedroom count, bathroom count and square footage you provided. Monthly estimates could repeat that request.',
    ],
  },
  {
    id: 'device', group: 'Data and services', title: 'What stays on my device?',
    aliases: 'ask mintea ai local private search scenarios plan savings goals',
    paragraphs: [
      'Ask Mintea works with the activity the app loads for you. Its supported questions are answered on this device. Help searches also run here.',
      'When you search Activity or Account activity while signed in, Mintea sends your search text to Supabase to find matching transactions. Saving an Activity search stores its filters and search text in your account.',
      'Appearance and Overview preferences stay on this device. Device-only planning uses a temporary workspace, with an option to remember it in secure storage in the mobile apps. Synced goals are stored online. A goal is visible to Family only if you share it.',
    ], command: 'reports',
  },
  {
    id: 'receipt-storage', group: 'Data and services', title: 'How are receipts scanned and stored?',
    aliases: 'ocr image jpeg png file camera photo attachment split',
    paragraphs: [
      'New uploads and receipt scanning are paused on iOS and Android. New uploads are also paused on the web. Existing attachments remain available to open, download or remove. Opening a saved receipt downloads a copy after an access check.',
      'Earlier on-device scans processed images and recognized text on your device. Saving an attachment separately uploaded the file to private Supabase storage. Your device or file provider can keep the original and any copies you download or share.',
      'When you remove a receipt, Mintea can keep your account ID and the upload request ID to prevent a delayed retry from restoring it. This record no longer contains the receipt ID or the file fingerprint.',
      'You can still type prices or paste receipt text into the calculator. Saving a split stores the reviewed category amounts with the transaction.',
    ],
  },
  {
    id: 'credit', group: 'Data and services', title: 'Who can see my credit scores?',
    aliases: 'credit center bureau journal vantagescore fico spinwheel consent test pdf',
    paragraphs: [
      'Scores you enter and report review dates are synced in your private Credit center. Family members cannot see them. They’re excluded from shared reports, regular CSV and portable archives. You can remove entries or download a separate credit history from Credit center.',
      'Mintea does not pull live credit reports. New Spinwheel Sandbox requests are paused. A simulator uses fictional reports for testing. Mintea does not save the report or automatically add its score to your journal. A PDF you download remains wherever you save it.',
      'Resolved test consent records become eligible for removal in a cleanup run 30 days after provider cleanup. For unresolved cases, a cleanup run removes details it no longer needs once the authorization is more than 30 days old.',
    ],
  },
  {
    id: 'bill-requests', group: 'Data and services', title: 'What can a bill concierge see?',
    aliases: 'advisory support private request cancellation negotiation contact handoff',
    paragraphs: [
      'New requests for staff assistance are paused. For a previously authorized request, assigned Mintea staff can see the provider, request type, currency, a handoff reference and limited request details. Staff access is time-limited. Mintea keeps private request history, and you can withdraw permission.',
      'A handoff or quote helps you speak with your provider. You confirm cancellation or accept a quote yourself. Mintea collects no provider passwords, payment details or customer numbers in this flow.',
    ],
  },
  {
    id: 'test-transfers', group: 'Data and services', title: 'What is stored for test savings transfers?',
    aliases: 'sandbox dwolla simulated schedule automated savings funding accounts',
    paragraphs: [
      'New Dwolla Sandbox transfers are paused. Test schedules use synthetic accounts. The simulator and past Dwolla Sandbox tests use test references, schedule authorization and transfer activity. No real funds move.',
      'Pause or revoke a schedule to stop future authorization. A test transfer already authorized can take longer to resolve, and account deletion waits for a pending outcome.',
    ],
  },
  {
    id: 'alerts', group: 'Data and services', title: 'How do alerts reach me?',
    aliases: 'push opt out email notification unsubscribe resend optional alert preferences',
    exactAliases: ['email alerts', 'alert emails', 'unsubscribe', 'delivery preferences', 'Family access notices'],
    paragraphs: [
      'Open Alerts → Preferences to manage in-app alerts and turn off optional emails. New optional email signups, optional delivery and phone notifications are paused. Previously enabled phone notifications used a device token with Expo and your platform’s notification service.',
      'Mintea saves which alerts you read, snooze or dismiss so your inbox stays in sync across devices. This works even with email and phone notifications off. Opening a weekly review from a phone notification can also save when you opened it and stop a pending reminder.',
      'Where available, Resend processes your verified email address, the message and a delivery reference for optional alerts and Family access notices. The reference helps Mintea match a failed delivery or complaint, even if your address changes. A permanent bounce or spam complaint can stop these messages to that address.',
      'To honor signed-out unsubscribe requests, Mintea keeps a record of the covered choices and a link to the receiving address. Unused links are eligible for cleanup 75 days after the last send attempt or a later verified report of sending, delay or delivery. A report that a message was sent does not confirm it reached your inbox. A used link retires immediately. Mintea keeps proof of your choice while it’s active and schedules it for cleanup 90 days after it ends, once no delivery still needs it. An accepted delivery can stay on file for 90 days or longer while its sent alert remains. Blocked addresses are tracked separately to prevent more sends.',
      'Turning off optional emails leaves requested messages, account security emails and Family access notices separate. A role change or a new member gaining access to your shared accounts always appears in Alerts. When Family access email is available, Mintea may also notify your verified inbox.',
    ], command: 'alert-preferences',
  },
  {
    id: 'export', group: 'Your records', title: 'How can I take a copy with me?',
    aliases: 'export backup download csv archive json portability data receipts',
    paragraphs: [
      'Open Settings → Tools → Export data. Use CSV for selected account or transaction data. Review the portable JSON archive for a broader copy of the records you can access.',
      'The archive includes receipt details. Download the files separately from each transaction and any credit entries separately from Credit center. Exports can contain names, notes and amounts in plain text. Choose a private destination before saving or sharing.',
      'If you can’t sign in or need information outside these exports, ask the Privacy contact for access to the records you need.',
    ], command: 'export',
  },

  {
    id: 'privacy-request', group: 'Your records', title: 'How do I correct data, withdraw permission or make a privacy request?',
    aliases: 'rights access request correct rectify amend wrong personal information withdraw consent restriction appeal complaint regulator agent non-user',
    exactAliases: ['privacy request', 'privacy rights', 'personal data request', 'withdraw consent', 'correct my data', 'privacy complaint'],
    paragraphs: [
      'Use Settings → Profile to edit your display name or Settings → Access to change your sign-in email. You can correct saved entries in Activity. If an entry came from a bank, Mintea may also keep the original details the bank reported. Contact your bank to correct its records.',
      'If you move or need to correct your region, open Settings → Access → Signup declaration. You can withdraw the statement without giving Mintea your new address. Mintea keeps the original declaration and withdrawal date with your account. Contact us for a correction. Your bank and email choices stay separate.',
      'Turn off optional processing from the feature that asked for permission. For example, disconnect a bank in Settings → Banks, turn off monthly estimates from the property or change optional delivery in Alerts → Preferences. You can also ask the Privacy contact to help withdraw a specific permission. You can keep using other available features.',
      'Use the Privacy contact on this page to ask for access, a correction, withdrawal or deletion. You can ask about a Family invitation even if you never joined Mintea. Describe which records or permission you want reviewed. If you’re writing for someone else, say so in the first message.',
      'For a concern about how a request was handled, reply with the case reference if you have one and ask for a privacy review. You can also contact the privacy or consumer protection authority for your location.',
    ],
  },
  {
    id: 'retention', group: 'Your records', title: 'How long does Mintea keep my records?',
    aliases: 'retention retained logs backups backup storage copies after deletion restore erasure statement import records',
    exactAliases: ['removed manual account', 'removed transactions', 'import records', 'restore window'],
    paragraphs: [
      'Mintea keeps records you save for ongoing use, such as transactions and receipt files, in your account. How removal works depends on the record. The account deletion review tells you what Mintea will remove from its active systems and what the Family will keep.',
      'Removing a transaction or manual account takes it out of lists and reports. The 30-day window for eligible manual accounts only limits how long you can restore them. Transaction details, including descriptions and notes, can remain after removal or after an undo or restore deadline passes.',
      'When you save an OFX, QFX, QBO, CAMT.053 or Apple Card statement, Mintea keeps an import record to prevent duplicate saves on retry. It links your profile and the destination account to the saved line numbers and a digital fingerprint of the rows sent for review. The fingerprint also covers rows you skipped after preview. The import record can remain after you remove the transaction or manual account.',
      'After you delete your Mintea account, a Family invitation can still contain your email address. If you purchased Connect, Mintea may keep a billing reference while confirming cancellation.',
      'If your household joins a bank connection pilot, Mintea keeps limited records of connection attempts and removals to track provider charges, even after account deletion. These can include a household ID, a reference to the connection, counts, dates and confirmation status. They contain no bank passwords, balances or transactions. In some pilots, Mintea keeps temporary references to you, your sign-in and the bank request, its expiry and any confirmation of cleanup. It uses these to verify the bank’s reply and removes them after resolving open requests and reviewing the billing period.',
      'New live bank connections and repairs are paused. When setup is available and Plaid is slow to confirm, Mintea can hold a temporary bank authorization and any phone label in memory for up to two minutes. It does not save this retry information to device storage.',
      'When signup is open, we check your region and whether you are at least 18 and a legal adult where you live. An unfinished eligibility check expires in 15 minutes. Its record can remain until cleanup. If you create an account, Supabase can keep the used signup reference in your sign-in records, even before you confirm your email. The reference can’t open another account.',
      'Service logs and backups may retain information after it is removed from your account. Copies you downloaded or shared can remain where you saved or sent them. Outside services handle their own records under their policies. Your email to support can be kept for follow-up to your request. Use the Privacy contact to ask what is still held, why and for how long.',
    ],
  },
  {
    id: 'delete', group: 'Your records', title: 'How do I delete my Mintea account?',
    aliases: 'deletion erase remove sign in close permanently data recovery locked out',
    paragraphs: [
      'Sign in and open Settings → Access → Review account deletion. Save any exports and receipt files you want to keep first. The review shows account and bank connection totals. Open Accounts or Bank connections to see current records, then return to the review. The total can include removed or merged accounts that no longer appear in Accounts. You can cancel before confirming.',
      'In a solo household, deletion removes your sign-in and household records from Mintea’s active systems. If others remain, the Family keeps its shared history and other members’ data. Mintea removes your sign-in and private records from its active systems, including private credit history, bill requests and uploaded receipts.',
      'Mintea disconnects Plaid and deletes any saved SimpleFIN credential. If you used SimpleFIN, revoke access there separately.',
      'If others remain in the household, the review may ask you to resolve shared accounts or make another member an owner first. It also shows any provider cleanup that must finish before deletion can continue.',
      'To proceed, type DELETE and choose Delete permanently. This cannot be undone. If the reply is interrupted, open Delete account → Check a recent deletion in the same browser tab or app. Choose Check deletion status. If a receipt was saved, you can check for up to seven days, even after your sign-in is removed.',
      'Check before signing in again. A new sign-in can remove the receipt. On iOS and Android, a confirmed check also tries to clear your saved plans on that device. If removal is uncertain, unlock the device and choose Retry device cleanup. This does not request another account deletion.',
      'If you’re still signed in, reopen the deletion review. If your workspace won’t open, choose Check account deletion status when shown. Resume deletion requires you to review the details and type DELETE again.',
      'You can start from the public Delete account page in a browser, even if you removed the app. If you can’t sign in or finish the review, you can request account deletion by email using the address on that page when shown. Deleting the app alone leaves your account in place.',
      'If you purchase a Connect subscription when it is offered, manage cancellation with your original billing provider. Uninstalling the app or deleting your Mintea account does not cancel an App Store or Google Play subscription.',
    ], command: 'access-settings',
  },
];

export const guides = { help, privacy };
const connectionManagementGuides = {
  help: help.map((entry) => {
    if (entry.id === 'unsupported-bank') return { ...entry, paragraphs: [
      entry.paragraphs[0]!, 'Review the transactions and possible duplicates before importing.', bankCoverageHelp,
    ] };
    if (entry.id === 'simplefin') return { ...entry, title: 'How do I manage existing SimpleFIN access?', paragraphs: [
      'New SimpleFIN setup, previews and imports are paused. Statement files are free to import. To check saved SimpleFIN access, open Import and choose Manage SimpleFIN connection.',
      'Choose Forget SimpleFIN connection to remove access from Mintea, then revoke access separately in SimpleFIN. Your imported transactions and private import receipts stay in Mintea.',
    ] };
    return entry;
  }),
  privacy: privacy.map((entry) => entry.id === 'simplefin-data' ? { ...entry, paragraphs: [
    'New SimpleFIN activity is paused. Any saved SimpleFIN connection belongs to you in your current household. Mintea stores its read-only credential encrypted on the server.',
    'Previously imported transactions stay in the selected Mintea account. People with access to a shared account can see transactions saved there.',
    simplefinReceiptPrivacy,
    'Open Manage SimpleFIN connection in Import to check or forget access. Forget removes the saved credential and any server preview references. Leaving your current household or deleting your account also removes them. Revoke access separately in SimpleFIN.',
  ] } : entry),
};
const normalize = (value: string) => value.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
  .replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const filler = new Set(['a', 'an', 'and', 'can', 'do', 'does', 'for', 'how', 'i', 'is', 'mintea', 'my', 'the', 'to', 'what', 'why']);
const aliasFiller = new Set([...filler, 'as', 'from', 'me', 'of', 'on', 'please', 'with']);
const aliasPhrase = (text: string) => text.split(' ').filter((word) => !aliasFiller.has(word)).join(' ');
const index = new Map([...help, ...privacy, ...connectionManagementGuides.help, ...connectionManagementGuides.privacy].map((entry) => [entry, {
  title: normalize(entry.title).split(' '),
  terms: normalize([entry.group, entry.aliases, ...entry.paragraphs].join(' ')).split(' '),
  exactAliases: entry.exactAliases?.map((alias) => aliasPhrase(normalize(alias))),
}]));

export function guideResults(kind: GuideKind, value: string, simplefinActivityAllowed = true) {
  const available = simplefinActivityAllowed ? guides : connectionManagementGuides;
  const query = normalize(value);
  if (!query) return value.trim() ? [] : available[kind];
  const words = query.split(' ').filter((word) => !filler.has(word));
  if (!words.length) return available[kind];
  const topics = kind === 'help' ? [...available.help, ...available.privacy] : available.privacy;
  const phrase = aliasPhrase(query);
  const preferred = kind === 'help' ? serviceSearch(query)?.topic : undefined;
  return topics.flatMap((entry) => {
    const { title, terms, exactAliases } = index.get(entry)!;
    if (entry.id === preferred || exactAliases?.includes(phrase)) return [{ entry, score: Number.MAX_SAFE_INTEGER }];
    if (entry.exactMatchOnly) return [];
    let score = 0;
    for (const word of words) {
      if (title.includes(word)) score += 4;
      else if (title.some((part) => part.startsWith(word))) score += 2;
      else if (terms.includes(word)) score++;
      else if (!terms.some((part) => part.startsWith(word))) return [];
    }
    return [{ entry, score }];
  }).sort((a, b) => b.score - a.score).map(({ entry }) => entry);
}

export function guideTopic(kind: GuideKind, value: string | string[] | undefined, simplefinActivityAllowed = true) {
  const available = simplefinActivityAllowed ? guides : connectionManagementGuides;
  return typeof value === 'string' ? available[kind].find((entry) => entry.id === value) : undefined;
}
