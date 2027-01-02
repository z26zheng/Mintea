import type { SampleStory } from '../../lib/sample';
import { serviceSearch } from '../../lib/serviceSearch.js';
import { sessionSearch } from '../../lib/sessionSearch.js';

export type FeatureKey = SampleStory | 'investing' | 'credit' | 'privacy';
type Tool = readonly [name: string, description: string, aliases?: string];
type Group = { key: FeatureKey; name: string; tools: readonly Tool[] };

// Each description should stand on its own in a filtered result. If a tool
// has no public guide, name its starting screen and the control to look for.
// A paused service should still explain what is available.
export const featureGuide: readonly Group[] = [
  {
    key: 'accounts', name: 'Accounts & net worth', tools: [
      ['Manual accounts', 'Track checking, cash, savings, retirement accounts, credit cards and loans without a bank login. To rename a manual account, open it in Accounts, edit Name and choose Save.', 'add manual balance mortgage banking'],
      ['Balance history', 'On Overview, choose View accounts to see saved balances or What changed? to compare net worth on two dates. Review or correct eligible historical balances. Check your bank for current figures.', 'assets liabilities chart networth view change'],
      ['Multiple currencies', 'Review balances by currency or check exchange rates and dates before combining them.', 'foreign usd cad fx'],
      ['Real estate', 'Enter a US property and its value by hand. Automatic address lookup and estimates are paused.', 'home house rentcast valuation'],
      ['Reconciliation', 'In Accounts, open your manual cash or card account and choose Reconcile. Check posted entries against your statement.', 'reconcile'],
      ['Duplicate accounts', 'In Accounts, choose Review duplicates to compare possible matches between linked accounts or see past merges.', 'merge history'],
      ['Account recovery', 'In Accounts, check Hidden first. If you removed an eligible manual account, open Recently removed to restore it privately within 30 days. Review changes before choosing Remove account.', 'recently removed deleted hidden recover'],
      ['Bank connections', 'Check the last update, refresh eligible accounts or disconnect a bank. New links and repairs are paused.', 'add connect plaid sync syncing linking institutions feeds integrations'],
      ['Bank coverage', 'If your bank is missing, check file options or draft a coverage request by email where available. Leave out account details. New bank links are paused.', 'mintea work supported unsupported institution alternative help support cant cannot not listed mx finicity'],
      ['SimpleFIN Bridge', 'Review or forget a saved connection to this separate paid service. Past entries stay in Mintea. New connections and imports are paused.', 'simple fin manage access disconnect remove import receipt'],
    ],
  },
  {
    key: 'activity', name: 'Transactions & imports', tools: [
      ['Manual entries', 'Choose Add transaction in Transactions (Activity on phones) to record income, purchases, refunds or transfers. This only updates your records.', 'entry expenses manually deposit'],
      ['Save confirmation', 'Unsure whether an entry saved? Look for Check recording in Activity in the original app session or browser tab before trying again.', 'manual transaction saved twice interrupted retry'],
      ['Move a transaction', 'Open an eligible entry in Activity and choose Actions → Move to another account. Both accounts must be private, manual and in the same currency.', 'correct wrong account purchase'],
      ['Transaction recovery', 'In Activity, open Recently removed within ten minutes to restore your last eligible manual entry.', 'undo removal recover deleted transaction'],
      ['Statement imports', 'Preview CSV, OFX, QFX, QBO and CAMT.053 files, including transaction CSVs from Monarch Money and Rocket Money. Check pending entries and duplicates one account at a time before saving. PDF and QIF files won’t import. Choose another format or record entries by hand.', 'apple card quickbooks rocketmoney migrate migration mint csv old app upload bank manual'],
      ['Import reminders', 'After importing a statement, save one check-in or six monthly dates to your calendar. You still import each file yourself.', 'schedule'],
      ['Duplicate transactions', 'Compare overlapping imports and bank entries. Hide an extra copy or undo a hide.', 'overlaps double charge purchases'],
      ['Unfamiliar charges', 'Check the merchant, date and amount against your statement. Contact your bank promptly about unauthorized charges. Mintea cannot open a dispute.', 'wrong unknown unrecognized suspicious fraudulent card transaction purchase'],
      ['Activity search', 'Combine words, exact amounts and filters to find a purchase or refund. Save a search to use again.', 'transactions merchant text history'],
      ['Split purchases', 'Divide a purchase across categories by amount or percentage. Edit the split later.', 'splits'],
      ['Receipt calculator', 'Type prices or paste text to allocate tax and split a receipt. Existing attachments remain available. New uploads and scanning are paused.', 'ocr scan scanner photo photograph link attach'],
      ['Categories & tags', 'Organize categories into groups, add memos and tag purchases across accounts.', 'notes labels rename'],
      ['Bulk edits', 'Select up to 100 entries, review which ones qualify and change their category together. Undo a mistaken change.', 'categorize batch multiple categories'],
      ['Bank corrections', 'Check the original date and amount on an eligible bank entry and restore either value.', 'bank restore override'],
      ['Transaction rules', 'Match a merchant or description to a category, tag or cleaner merchant name.', 'automatic categorization'],
      ['Review queue', 'Open Needs review in Transactions (Activity on phones) to check suggested categories and unusually large purchases.'],
      ['Transfer matching', 'Mintea cannot send money. After a transfer between your accounts, match the two entries so a card payment doesn’t count as spending twice.', 'credit pair funds'],
    ],
  },
  {
    key: 'budget', name: 'Budgeting', tools: [
      ['Monthly limits', 'Start with one spending cap or set individual USD limits for groceries, dining and other categories.', 'budget categories planner create set up new'],
      ['Tag plans', 'In Budget, open Tag plans to set a private monthly USD limit for a trip or project. Purchases still count once in the main budget.', 'cap'],
      ['Flexible spending', 'Reserve money for fixed costs and see how much is left to share across flexible categories.'],
      ['Weekly pace', 'Open Weekly pace in Budget to compare spending with a seven-day target and see what it means for the month.'],
      ['Daily spending room', 'In this month’s Budget, check Daily room through month end to see how much flexible spending you have left per day.', 'spend today available'],
      ['Irregular expenses', 'In Budget, open Irregular targets (Targets on smaller screens) and choose New target to plan for tuition or an annual renewal.'],
      ['Rollovers', 'In Budget, open a category limit and choose Review carry-forward. Preview the effect of unused room or overspending under Options → Review last month’s limits.', 'roll over'],
      ['Copy & reset limits', 'Open Options in Budget to copy missing limits from last month or preview a reset based on three months of spending.', 'history'],
      ['Purchase preview', 'Choose Test a purchase in this month’s Budget. See how much would be left in a category and per day without recording a purchase.', 'what if compare budget'],
      ['Savings preview', 'In Budget, choose Preview savings goals to see how planned contributions fit your flexible spending room. Your budget and balances stay the same.', 'private goals'],
      ['Purchase review', 'Find spending outside your plan and check exactly which purchases and credits count toward a limit.', 'unplanned refunds budget progress'],
    ],
  },
  {
    key: 'bills', name: 'Bills & subscriptions', tools: [
      ['Bill calendar', 'Choose Add bill in Bills. Open Calendar to check overdue bills, move a due date or skip a payment. Marking a bill paid never sends money.', 'track pay recurring reminders schedule upcoming'],
      ['Calendar export', 'In Bills, open Calendar → Calendar reminders. Add the file to your calendar for a reminder one day before each bill. The file includes bill names and dates.', 'ics save'],
      ['Subscription schedules', 'Open Bills → Subscriptions → Add subscription. Enter the price and how often it repeats to preview the first year of charges before saving.', 'track tracker subscription renewals annual cost'],
      ['Recurring charges', 'Open Bills → Manage → Estimates to review repeating payments from posted purchases before tracking a subscription.', 'detection renewal expenses transactions'],
      ['Renewal history', 'In Bills → Subscriptions, open Posted subscription spending to compare charges by month. Check Review for price changes or charges after cancellation.', 'payment history annual renewals'],
      ['Duplicate subscriptions', 'In Bills → Subscriptions → Review, check whether you’re paying for the same service on two accounts.', 'double charges'],
      ['Subscription savings', 'In Bills → Subscriptions, choose Compare potential savings. Estimate what you could save over the next year without changing or cancelling a service.', 'cost cut subscriptions'],
      ['Confirmed rates', 'In Bills → Subscriptions → Active, choose Track a confirmed rate on an eligible private subscription. Compare the first charge with the agreed price.', 'bill discount negotiated rate verify'],
      ['Subscription cancellation', 'Find provider instructions, draft a request and set a personal calendar follow-up. New staffed requests are paused.', 'cancel guides concierge template gym membership'],
      ['Bill negotiation', 'Compare the first-year cost of two offers and prepare your own request. New staffed requests are paused.', 'negotiate'],
      ['Bill request history', 'Check the status of an existing request privately. Confirm any service changes with the provider. New requests are paused.', 'concierge'],
    ],
  },
  {
    key: 'goal', name: 'Saving & planning', tools: [
      ['Savings goals', 'Set a target and a deadline. Compare how much you need each month with your current pace.', 'new create add tracker save trip vacation'],
      ['Contributions', 'Set reminders for deposits and record money you set aside. Undo a mistaken entry. Automated transfers are unavailable.', 'recurring savings automatic'],
      ['Cash forecast', 'Adjust expected paychecks and bills to find the lowest projected balance before payday.', 'outlook cash flow income'],
      ['Scenario comparison', 'In Plan → Cash flow, open Monthly scenarios. Edit Usual monthly income and compare two saved plans to see how a change affects future cash.', 'what if spend earn save more less'],
      ['Purchase planner', 'Try a price, timeline and monthly costs to see how much cash would remain.', 'afford buy what if house home'],
      ['Debt payoff', 'Compare interest and payoff dates with the snowball and avalanche methods.', 'pay off loan apr credit card planner'],
    ],
  },
  {
    key: 'report', name: 'Reports & insights', tools: [
      ['Cash flow', 'In Reports, open Cash flow to follow income into spending and savings. Open a total to inspect its entries.', 'sankey money going cashflow chart breakdown monthly'],
      ['Savings rate', 'See the percentage of net income left after spending, and review the credits counted as income.', 'inflows'],
      ['Spending trends', 'Open Trends in Reports to compare categories and merchants over time. Refunds reduce spending.', 'track tracker tracking money going spent expenses breakdown by category'],
      ['Spending calendar', 'In Reports, open Calendar and choose a date to see its purchases.'],
      ['Weekly review', 'Open Weekly review from Overview or the More menu. Compare the last seven days with the week before and look ahead to upcoming bills.', 'recap summary spending spent'],
      ['Business & rental', 'In Reports → Business, select tags for a side business or property. Review income, expenses and refunds, then export the statement as a CSV.', 'profit loss'],
      ['Saved reports', 'Open Saved reports in Reports, under Tools on small screens. Reopen a named personal report with the same settings and current figures.'],
      ['Ask Mintea', 'In Reports → Cash flow, choose Ask Mintea (Ask on small screens). Your device answers supported questions in English and shows the transactions behind each answer.'],
      ['Share a report', 'In Reports, choose Share image in your personal Cash flow or Trends view. Preview it with amounts hidden before deciding whether to reveal them.', 'export png'],
    ],
  },
  {
    key: 'investing', name: 'Investments', tools: [
      ['Portfolio allocation', 'See how much of a portfolio sits in each holding.', 'track tracker tracking investments investing stocks assets shares'],
      ['Position imports', 'Add holdings by hand or choose Import CSV in Investments. Choose Get CSV template for the column names, quantities and prices.', 'track stocks upload'],
      ['Portfolio overlap', 'Open Overlap under Portfolio exposure in Investments to spot repeated holdings across accounts. Funds appear as individual investments.', 'concentration diversification ticker'],
      ['Allocation targets', 'In Investments → Overview, choose Compare allocation targets to try a different mix of asset classes or a hypothetical cash deposit. No trades are placed.', 'rebalance weights portfolio'],
      ['Price history', 'In Investments → Positions, open a holding and choose Price history. Record a dated unit price and the quantity you held if known.', 'stock historical prices'],
      ['Cost basis', 'In Investments → Positions, choose Open purchase lots on your holding. Record costs and fees privately. Unrealized gains use the basis entered on the holding.', 'tax losses'],
      ['Recorded sales', 'In Investments, open Recorded sales under Investing tools when shown. Record a sale from your statement and reconcile purchase lots. Mintea never places a trade.', 'broker sold sell stock realized capital gains losses'],
      ['Annual sales statement', 'From Recorded sales in Investments, choose Review annual statement. Pick a year and export a CSV of your recorded sales for personal use.', 'yearly investment sales tax proceeds'],
      ['Performance', 'Separate deposits and withdrawals from the change in an investment’s value.', 'dietz returns portfolio investment view'],
      ['Position movers', 'In Investments, choose Movers and two recorded dates. See how unit prices and quantities affected each holding’s value.'],
      ['Return comparisons', 'In Investments, choose Compare account returns for two eligible accounts in the same currency. Compare time-weighted returns over the same dates.'],
      ['Benchmark comparison', 'In Investments → Account return, choose Compare a benchmark when a time-weighted return is available. Enter a total return for the same dates and currency.', 'index performance'],
    ],
  },
  {
    key: 'credit', name: 'Credit & protection', tools: [
      ['Score history', 'Record a credit score you already have. Compare and export scores from the same source and model. Mintea does not pull your credit file.', 'check track bureau manual fico vantagescore reporting rating'],
      ['Credit limits', 'In Accounts, open a manual card you own. Set or update Credit limit, or clear the field to remove the limit from Mintea.', 'credit card edit'],
      ['Card utilization', 'In Credit center, choose Estimate a card payment to see what it would take to reach your target usage. No payment is sent.', 'calculator credit limit balance'],
      ['Card statements', 'In Accounts, open a credit card and choose Statements → Plan a statement. See the payment in Bills and your cash forecast. Make the payment through your bank.', 'minimum due date reminder'],
      ['Card reminders', 'Pick a schedule and review a year of card check-ins before saving the dates to your calendar.', 'reminder'],
      ['Report check-ins', 'Record private credit report review dates, export them or make a calendar reminder for your next review.'],
      ['Free credit reports', 'Find the official US site to request your report directly. Mintea does not pull your credit file.', 'annualcreditreport equifax experian transunion'],
      ['Credit protection', 'Find official US links to dispute an error, freeze a credit file or set a fraud alert.', 'equifax experian transunion identity theft report'],
    ],
  },
  {
    key: 'privacy', name: 'Privacy & settings', tools: [
      ['Home layout', 'Reorder cards or hide balances, names and charts on Overview. Choose a light, dark or system appearance.', 'dashboard customize change theme mode screen privacy mask'],
      ['App search', 'Find a page, a task or a transaction from Overview. On the web, open search with Command K or Ctrl K.', 'shortcuts keyboard global'],
      ['Reporting time zone', 'In Settings → Profile, set the time zone your household uses to decide when one reporting day ends and the next begins.', 'timezone calendar'],
      ['Mobile widgets', 'Add Mintea shortcuts to your home screen for quick access to new entries, Activity and Bills. No balances or purchases appear on the widget.', 'android ios iphone'],
      ['Family access', 'Existing Family members can share a budget. In Family → People, review who can see accounts. Make a shared account private or leave a household. New sharing is paused.', 'invite joint partner spouse wife husband permissions'],
      ['Profile & region', 'Change your display name in Settings → Profile. Family members still see your email. Review your signup region or withdraw your declaration in Settings → Access.', 'personal information correction location residence address'],
      ['Household plan', 'Use Mintea Free without a trial or payment card. Try the demo without signing up. New accounts and enrollment in the proposed paid Connect plan are paused.', 'pricing price billing cost registration'],
      ['Alerts', 'Snooze or dismiss in-app notices, review quiet hours and turn off optional emails. Optional email delivery and push alerts are paused.', 'notifications unsubscribe preferences stop manage change setup set up phone'],
      ['Sign-in protection', 'Choose two-factor sign-in with an authenticator. Add a backup authenticator before removing the old one.', 'protect account security mfa 2fa authentication 2 step verification lost'],
      ['Device app lock', 'On a supported phone or tablet, open Settings → Access → Device app lock. Mintea uses that device’s passcode or biometrics when you return. To update your PIN, use the device’s system settings.', 'face id faceid touch fingerprint security'],
      ['Sign-in & recovery', 'Use the same sign-in method as before. To reset your Mintea password, open the newest link on the device or in the browser that requested it. Complete two-factor sign-in if you enabled it.', 'forgot forgotten change password login'],
      ['Sign-in email', 'Check your address in Settings → Access → Sign-in email. For eligible email-only accounts, confirm a change through both your current and new inboxes.'],
      ['Session controls', 'In Profile, choose Sign out or Switch account. On a phone, look under More → Profile. On the web, this signs you out of other tabs at the same Mintea address.', 'log out logout switch users profiles signout here'],
      ['Sign out other devices', 'In Settings → Access, choose Sign out other devices. All other Mintea sessions stop renewing but may still work until their current access expires. You stay signed in here unless you also sign out.', 'everywhere lost stolen phone remote remotely signout log out logout log off logoff'],
      ['Data exports', 'Download filtered transactions as CSV or request a JSON archive of your data.', 'activity backup'],
      ['Account deletion', 'Review what deleting your entire Mintea account removes and how to request deletion if you’ve lost access.', 'close delete deleting personal data erase rights'],
    ],
  },
];

export const featureCount = featureGuide.reduce((total, group) => total + group.tools.length, 0);

// Only link a tool when a public guide explains it directly. Neither a search
// term nor any data entered into a sample can become part of the destination.
export const featureTopics: Readonly<Partial<Record<string, `/${'help' | 'privacy'}?topic=${string}`>>> = {
  'Manual accounts': '/help?topic=manual',
  'Balance history': '/help?topic=worth',
  'Multiple currencies': '/help?topic=worth',
  'Real estate': '/privacy?topic=property-services',
  'Account recovery': '/help?topic=restore',
  'Bank connections': '/help?topic=bank',
  'Bank coverage': '/help?topic=unsupported-bank',
  'SimpleFIN Bridge': '/help?topic=simplefin',
  'Statement imports': '/help?topic=import',
  'Import reminders': '/help?topic=import',
  'Duplicate transactions': '/help?topic=import',
  'Unfamiliar charges': '/help?topic=wrong-charge',
  'Activity search': '/help?topic=find-purchase',
  'Split purchases': '/help?topic=split-purchase',
  'Receipt calculator': '/help?topic=receipt-prices',
  'Categories & tags': '/help?topic=organize-purchase',
  'Bulk edits': '/help?topic=category-update',
  'Bank corrections': '/help?topic=bank-restore',
  'Transaction rules': '/help?topic=manual-rules',
  'Transfer matching': '/help?topic=transfer',
  'Monthly limits': '/help?topic=budget',
  'Flexible spending': '/help?topic=budget',
  'Purchase review': '/help?topic=totals',
  'Subscription cancellation': '/help?topic=subscriptions',
  'Bill negotiation': '/help?topic=negotiate-bills',
  'Bill request history': '/help?topic=bill-request-status',
  'Savings goals': '/help?topic=goals',
  'Contributions': '/help?topic=goals',
  'Cash forecast': '/help?topic=forecast',
  'Purchase planner': '/help?topic=forecast',
  'Debt payoff': '/help?topic=debt',
  'Savings rate': '/help?topic=totals',
  'Portfolio allocation': '/help?topic=holdings',
  'Position imports': '/help?topic=holdings',
  'Performance': '/help?topic=holdings',
  'Score history': '/help?topic=credit-score',
  'Card reminders': '/help?topic=card-check-ins',
  'Report check-ins': '/help?topic=credit-score',
  'Free credit reports': '/help?topic=free-credit-reports',
  'Credit protection': '/help?topic=credit-protection',
  'Home layout': '/privacy?topic=screen',
  'App search': '/help?topic=find-purchase',
  'Family access': '/privacy?topic=family',
  'Profile & region': '/privacy?topic=privacy-request',
  'Household plan': '/help?topic=pricing',
  'Alerts': '/help?topic=alert-email',
  'Sign-in protection': '/help?topic=authenticator',
  'Device app lock': '/privacy?topic=screen',
  'Sign-in & recovery': '/help?topic=sign-in',
  'Sign-in email': '/help?topic=sign-in-email',
  'Session controls': '/help?topic=session',
  'Sign out other devices': '/help?topic=other-sessions',
  'Data exports': '/privacy?topic=export',
  'Account deletion': '/privacy?topic=delete',
};

function tokens(value: string): string[] {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[’']/g, '').match(/[a-z0-9]+/g) ?? [];
}

// Keep the action intact when the keyword search drops prepositions.
// Even an unfamiliar qualifier must not turn “log in” into “log out”.
const signInAction = /\b(?:log(?:ging)?|sign(?:ing)?)(?: me)?(?: back)? ?in(?:to)?\b/;

function words(value: string) {
  // Match the phrase “what if” as a unit. The separate words also occur
  // in unrelated descriptions such as “what gets removed … if you’ve lost access”.
  const phrase = tokens(value.replace(/\bwhat[\s-]+if\b/gi, 'whatif')).join(' ').replace(signInAction, 'login');
  if (!phrase) return [];
  return phrase.split(' ').map(term => term.length > 4 && term.endsWith('s') ? term.slice(0, -1) : term);
}

const conversational = new Set(['a', 'an', 'the', 'my', 'to', 'can', 'how', 'do', 'i', 'me', 'please', 'of', 'with']);
const filler = new Set([...conversational, 'does', 'and', 'get', 'where',
  'for', 'from', 'is', 'on', 'what', 'find', 'show', 'you', 'support', 'in',
  'all', 'see', 'it', 'much', 'which', 'about', 'are', 'button', 'will', 'should', 'this']);
const tools = featureGuide.flatMap(group => group.tools);
const indexedTools = new Map(tools.map(tool => [tool, words(tool.join(' '))] as const));
const namedTools = new Map(tools.map(([name]) => [name.toLowerCase(), name]));

// Only remove a leading request to open a tool. A trailing qualifier
// such as “to support” or “and password” is part of the question.
function namedTool(title: string) {
  const name = title.replace(/^(?:please )?(?:show (?:me )?(?:how to use )?|(?:can i )?see |(?:where can i )?find |open )(?:my |the )?/, '');
  return namedTools.get(name.replace(/[.?!]+$/, ''));
}

function requestPhrase(raw: string[]) {
  // Keep “in” for “get in touch” and “all” and “this” for sign-out scope.
  return raw.filter(word => !conversational.has(word)).join(' ')
    .replace(/^(?:where (?:is )?|(?:(?:could|would) )?you |want |need |(?:id|would) like )/, '')
    .replace(/^help /, '').replace(/ button$/, '');
}

// “Do you charge for Mintea?” asks about the plan. “What is this charge?”
// asks about a transaction. Don't turn a single word like “fee” into pricing.
const planQuestions = new Set([
  'signup', 'sign up', 'register', 'does mintea make money',
  'much is it', 'much is this', 'does it cost money', 'does mintea cost money', 'is mintea free app',
  'what features are free', 'which features are free', 'what is included in mintea free',
  'free trial', 'is there free trial', 'offer free trial', 'does mintea offer free trial',
  'charge for mintea', 'charge fee', 'does mintea charge fee', 'what you charge', 'much you charge',
  'much does mintea charge', 'what does mintea charge', 'is there monthly fee', 'is there annual fee',
]);

// Device and product names can appear on either side of the action.
// A phone alone doesn't mean the reader wants to end another login.
const appContext = new Set([
  ...filler, 'mintea', 'account', 'app', 'application', 'website', 'web', 'browser', 'site',
  'phone', 'mobile', 'iphone', 'ipad', 'android', 'ios', 'device', 'tablet', 'computer', 'desktop', 'laptop',
  'work', 'personal', 'shared', 'new', 'same', 'current', 'again', 'screen', 'page', 'here', 'using', 'via',
  'help', 'want', 'need', 'trouble', 'cant', 'cannot', 'unable', 'why', 'if',
]);
const signInContext = new Set([
  ...appContext, 'existing', 'own', 'usual', 'forgot', 'another', 'different', 'other', 'second', 'old', 'password', 'use',
]);
const otherIdentity = /\b(?:as someone else|(?:as )?(?:another|different|other|second) (?:mintea )?(?:account|user|profile))\b/;
const secondFactor = /\b(?:(?:two|2) (?:factor|step)|2fa|mfa|authenticator)(?: authentication| verification| app)?(?: code)?\b/;
const signOutContext = new Set([...appContext, 'too', 'only', 'just', 'while', 'offline', 'profile', 'session', 'tab', 'one', 'except', 'but', 'any', 'option']);
// Match the platform even with a device name between it and “account”.
const systemAccount = /\b(?:windows|macos|mac|macbook|pc|android|ios|iphone|ipad|browser|computer|desktop|laptop|phone|tablet|device)(?: (?:device|phone|tablet|mobile|laptop|computer|desktop|user|work|personal|local))* (?:accounts?|profiles?)\b/;
const signOutAction = /\b(?:sign(?:ing)? ?out|log(?:ging)? ?(?:out|off))\b/;
const browserView = /\b(?:(?:all|every|other|another|different) )?(?:open )?(?:web )?(?:browser )?(?:tabs?|windows?)\b/g;
const remoteDevice = /\b(?:another|different|other|old|all|every|lost|stolen) (?:(?:mintea|active|current|android|desktop|work|mobile|personal|web) )?(?:device|session|phone|iphone|ipad|browser|computer|desktop|laptop|tablet|android|mobile)s?\b/g;
const locationSeparator = / (?:on|in|from|via|using) /;
// Remove a vendor name only when it is part of a known browser. Otherwise
// “using Google Chrome” can be mistaken for choosing Google to sign in.
const browserVendor = /\b(?:google (?=chrome\b)|apple (?=safari\b)|microsoft (?=edge\b)|mozilla (?=firefox\b))/g;
const namedBrowser = /^(?:chrome|safari|edge|firefox)(?: browser)?$/;
const platformPrefix = /\b(?:windows|ios|macos|android) (?=(?:mobile )?(?:computer|desktop|laptop|tablet|phone|device|pc)s?\b)/g;
const removeLogin = /^(?:remove|disconnect|unlink|delete) (?:mintea )?account from (.+)$/;
const removeAccess = /^(?:remove|revoke) access(?: from| on| in| for)? /;
const elsewhere = /\b(?:another|different|other|old|lost|stolen)\b/;
// requestPhrase has already dropped “I” and “to” from “a phone I no longer have access to”.
const missingDevice = /\b(device|phone|iphone|ipad|android|mobile|tablet|computer|laptop|macbook|mac|pc)(?: that)? (?:(?:(?:is|was) )?(?:lost|stolen)|no longer have(?: access)?|dont have(?: access)? anymore)$/;
const switchAction = /\b(?:switch(?:ing)? (?:between )?(?:(?:another|different|other|second) )?(?:mintea )?(?:accounts?|users?|profiles?)|change (?:accounts?|users?))\b/;

// Keep browser and computer names only as locations. “In Chrome”
// describes where to use Mintea. “Sign in to Chrome” is a separate login.
function accessLocation(phrase: string) {
  return phrase
    .replace(platformPrefix, '')
    .replace(/\b((?:on|from|using) (?:[a-z]+ ){0,2})(?:pc|mac|macbook)(s?)\b(?! (?:account|profile|login))/g, '$1computer$2')
    .replace(/\b(in|on|using|via) (?:chrome|safari|firefox|edge)\b(?! (?:account|profile|login))/g, '$1 browser');
}

// “Sign out of this PC” names a device even without “on”. A browser
// name needs a noun here. “Sign out of Chrome” is a different service.
function sessionTarget(value: string) {
  return accessLocation(value
    .replace(/\b(?:all|every) other /g, 'other ')
    .replace(/\b(?:pc|mac|macbook)(s?)\b(?! (?:account|profile|login))/g, 'computer$1')
    .replace(/\b(?:chrome|safari|firefox|edge) (?=(?:browser|tab|window|session)s?\b)/g, ''));
}

// A request can qualify a browser with its device or vice versa. All
// parts must name a Mintea location so “my bank on this PC” stays out.
function removalLocation(value: string, browserContext: boolean) {
  // Read a profile literally before treating a list of open windows as
  // a browser. Otherwise “Windows profile” becomes “browser profile”.
  const literalLocation = isTaskLocation(value, browserContext);
  const target = sessionTarget(value).replace(browserView, 'browser');
  const device = target.replace(missingDevice, '$1');
  if (literalLocation || isTaskLocation(device) || (device.endsWith(' browser') && isTaskLocation(device.replace(/ browser$/, '')))) {
    return device !== target || elsewhere.test(device) ? 'other' : 'here';
  }
  if (target && !target.replace(remoteDevice, '').trim()) return 'other';
}

function sessionTool({ scoped, phrase }: FeatureRequest) {
  const scope = sessionSearch(scoped);
  if (scope === 'other-sessions') return 'Sign out other devices';
  if (scope === 'session') return 'Session controls';
  // Keep the scope of a recognized trailing location. In “all browser
  // tabs on my old Android”, the phone decides where to sign out.
  const location = scoped.startsWith(phrase + ' ') ? scoped.slice(phrase.length + 1) : '';
  // Removing a login from a device should never suggest permanent deletion.
  const loginLocation = removeLogin.exec(scoped)?.[1];
  const devices = loginLocation ?? scoped.replace(removeAccess, '');
  if (devices !== scoped) {
    const locations = devices.replace(/ (?:on|in) (?:mintea )?app$/, '')
      // A profile can hold a Mintea login. Revoking access to the
      // profile itself is a browser setting, even on a named device.
      .split(locationSeparator).map((part, index) => removalLocation(part, Boolean(loginLocation) || index > 0));
    if (locations.every(Boolean)) return locations.includes('other') ? 'Sign out other devices' : 'Session controls';
  }
  if (signOutAction.test(scoped)) {
    // Tabs and windows in one browser profile share a login. Check the
    // task separately so the Windows platform never counts as open windows.
    const task = phrase.replace(missingDevice, '$1');
    const target = sessionTarget(task).replace(signOutAction, ' ')
      .replace(browserView, 'tab')
      .replace(/\b(?:account|user|current|browser) (?=sessions?\b)/g, '');
    const context = target.replace(remoteDevice, ' ').replace(/\b(?:lost|stolen|remote(?:ly)?|everywhere)\b/g, ' ');
    // Even “everywhere” must not suggest ending a different service's sessions.
    if (!tokens(context).every(term => signOutContext.has(term))) return;
    // Another tab shares this login. A different phone in the same
    // question still needs remote sign-out.
    const remote = location.split(locationSeparator).some(part => elsewhere.test(part) && !/ (?:tab|window)$/.test(part));
    return task !== phrase || remote || context !== target ? 'Sign out other devices' : 'Session controls';
  }
  if (switchAction.test(phrase) && tokens(accessLocation(phrase.replace(switchAction, ' '))).every(term => appContext.has(term))) {
    return 'Session controls';
  }
}

// An explicit change of identity should open the account picker instructions.
// Only consume a provider in the method, never in “sign in to Google”.
const emailAndPassword = /\b(?:e ?mail(?: address)? and (?:my )?password|password and (?:my )?e ?mail(?: address)?)\b/g;
const signInMethod = /\b(?:with|using|use|via|through|by|as) (?:(?:my|your|an?|the) )?(?:(another|other|different|second) )?(?:(?:existing|new|current|same|own|usual|work|personal) )?(?:google(?: account| authenticator)?|apple(?: account| id)?|(?:mintea )?e ?mail(?: address)?)\b/g;

const googlePrompt = /^(?:i )?(?:previously used google|used google on the web)$/;

function signInRequest(original: string) {
  const action = original.replace(/\bcontinue with google\b/, 'sign in with google');
  if (!signInAction.test(action)) return;
  return action
    .replace(/^(?:im|i am) having trouble /, '')
    .replace(/ (?:(?:is )?(?:unavailable|not available|not working)|isnt (?:available|working)|doesnt work)$/, '')
    .replace(/\b(?:google|apple|email) or (?=(?:google|apple|email)\b)/g, '');
}

function signInTool(original: string) {
  // These are the labels in Mintea's account picker and recovery screens.
  if (/^(?:how (?:do|can) i |can i )?choose (?:a|my|another|a different) google account$/.test(original)) return 'Session controls';
  if (googlePrompt.test(original)) return 'Sign-in & recovery';
  const action = signInRequest(original);
  if (!action) return;
  // Read the method before dropping “with” and “to”. In “sign in to
  // Google with email”, Google is the destination and must stay in the
  // context. “Google sign-in” and “sign in with Google” name a method.
  const target = action
    .replace(signInMethod, (method, alternate: string | undefined) => {
      if (method.endsWith(' authenticator')) return 'authenticator';
      return alternate ? 'another account' : ' ';
    })
    .replace(emailAndPassword, 'password')
    .replace(/\b(?:google|apple|e ?mail(?: address)?) (?=(?:log|sign) ?in\b)/g, '');
  const phrase = requestPhrase(tokens(target));
  // Check the remaining words before choosing a Mintea sign-in guide.
  // A bank or another service can also ask for a different account or 2FA.
  const context = accessLocation(phrase.replace(signInAction, ' '))
    .replace(otherIdentity, ' ').replace(secondFactor, ' ');
  if (!tokens(context).every(term => signInContext.has(term))) return;
  if (otherIdentity.test(phrase)) return 'Session controls';
  if (secondFactor.test(phrase)) return 'Sign-in protection';
  return 'Sign-in & recovery';
}

// Only trim a location at the end of the question. “Reset my password on
// my phone” is about Mintea. “Reset my phone password” refers to the device.
const taskLocations = new Set([
  'phone', 'iphone', 'ipad', 'tablet', 'mobile', 'device', 'mobile phone', 'mobile device', 'mobile app', 'mobile browser',
  'android', 'android app', 'ios', 'ios app', 'computer', 'laptop', 'desktop', 'mac', 'macbook', 'macos', 'pc', 'windows',
  'web', 'website', 'browser', 'web browser', 'web app',
]);

// Interpret “a Chrome browser” the same way as “my Chrome browser”
// whether it names a location or a separate permission.
const locationPrefix = /^(?:(?:my|an?|the) )?(?:(?:this|new|old|current|different|another|other|work|personal|lost|stolen) )?/;

function isTaskLocation(value: string, browserContext = false) {
  const name = value.replace(locationPrefix, '');
  if (browserContext) {
    // “In my Chrome profile” is a location. “Of my Chrome profile”
    // names a login outside Mintea and never enters this branch.
    const browser = name.replace(/ (?:profile|tab|window)$/, '');
    if (browser !== name && (browser === 'browser' || browser === 'web browser' || namedBrowser.test(browser))) return true;
    if (/^(?:(?:private|incognito) (?:browsing )?)?(?:browser|window|tab)$/.test(name)) return true;
  }
  return taskLocations.has(name.replace(platformPrefix, '')) || namedBrowser.test(name);
}

function withoutDevice(query: string) {
  // Read locations from the right so either “in Safari on my phone” or
  // “on my phone in Safari” works. Leave the original for session scope.
  const question = query.replace(/(?:,? please)?[?.!]*$/, '');
  let title = question;
  for (;;) {
    const [, task, via, place] = /^(.+) (on|from|using|via|in) (.+)$/.exec(title) ?? [];
    if (!task || !place) break;
    // “From my old app” is an import source. “In the app” is a location.
    const within = via === 'in' || via === 'on';
    // “Sign out of Mintea from my Chrome profile” names the login.
    // “Sign out of my Chrome profile” still belongs to the browser.
    const fromMintea = via === 'from' && /\bmintea(?: (?:account|app))?$/.test(task) &&
      signOutAction.test(requestPhrase(tokens(task)));
    if (!(within && place === 'the app') && !isTaskLocation(place, within || fromMintea)) break;
    // Keep the wording of a sign-in prompt or a platform availability
    // question even when the reader adds another location at the end.
    if (googlePrompt.test(title) || platformRequest(requestPhrase(tokens(title)))) break;
    title = task;
  }
  return title === question ? query : title;
}

// Keep the full question for session scope and platform availability.
// Match everything else against the task, including its punctuation for
// exact titles like “Credit & protection” and “Credit protection”.
function featureRequest(query: string) {
  const full = query.trim().toLowerCase().replace(/\s+/g, ' ').replace(browserVendor, '');
  const title = withoutDevice(full);
  const raw = tokens(title);
  const task = raw.join(' ');
  const phrase = requestPhrase(raw);
  const fullTokens = title === full ? raw : tokens(full);
  const scoped = title === full ? phrase : requestPhrase(fullTokens);
  return { title, task, phrase, original: fullTokens.join(' '), scoped,
    issue: accountIssue(phrase, scoped), setting: signInSetting(task) };
}

type FeatureRequest = ReturnType<typeof featureRequest>;
// “What should I do if” becomes “what should if” after dropping filler.
const scenario = /^(?:what (?:happens |should )?)?if /;
const displayAction = /^(?:show|see|display|view) /;

const migrationTerms = new Set([
  '@', 'mintea', 'from', 'into', 'over', 'data', 'transactions', 'transaction', 'csv', 'file', 'files', 'history',
]);

// Keep the direction of a move before keyword matching drops “from” and
// “to”. The marker stands for one source app and cannot occur in the
// normalized words. Leave payments, sign-in and subscriptions alone.
function migrationTool(original: string) {
  const route = original.replace(/\b(?:monarch(?: ?money)?|rocket ?money|mint|(?:old|previous) app)\b/, '@');
  if (route === original) return;
  const task = requestPhrase(route.split(' ')).replace(/^(?:im|am) /, '');
  if (!/^(?:switch(?:ing)?|mov(?:e|ing)|migrat(?:e|ing)|bring|transfer|import|upload|export) /.test(task)) return;
  if (!task.split(' ').slice(1).every(word => migrationTerms.has(word))) return;
  if (/\b(?:to|into) (?:my )?@|\bfrom mintea\b/.test(route)) return 'Data exports';
  if (/\bfrom (?:my )?@|\b(?:to|into) mintea\b/.test(route) || /^(?:import|upload|bring|export) /.test(task)) return 'Statement imports';
}

// Read the complete setting label before dropping “to” and “with”.
// A login sent by email, a sign-in method and a mailbox are separate
// from a sign-in email. Never consume a password, link or code here.
function signInSetting(task: string) {
  const label = task.replace(/\b(?:sign ?in|log ?in) (?=(?:e ?mail|protection|security|settings?)\b)/, '');
  if (label === task) return;
  const subject = requestPhrase(tokens(label)).replace(displayAction, '')
    .replace(/^(?:change|update|check|find|open|what is|whats) /, '')
    .replace(/^(?:mintea|account|current) /, '')
    .replace(/ (?:in settings|(?:in|for|on) mintea(?: account| app)?)$/, '');
  if (/^e ?mail(?: address)?(?: settings?)?$/.test(subject)) return 'Sign-in email';
  if (/^(?:protection|security)(?: settings?)?$/.test(subject)) return 'Sign-in protection';
  if (subject === 'settings') return ['Sign-in protection', 'Sign-in & recovery', 'Sign-in email'];
}

// Use the same complete questions as Help and workspace search. Keep the
// public result a description with a fixed link, even for a named merchant.
function requestedTool(input: FeatureRequest) {
  const { original, task, phrase } = input;
  if (input.issue && input.issue !== 'bank') return input.issue;
  // “Sign in to my email” asks about an inbox. Stop here so keyword
  // matching cannot drop “to” and suggest the address-change guide.
  if (/\b(?:log(?:ging)?|sign(?:ing)?)(?: me)?(?: back)? ?in ?to (?:my |your |an? |the )?e ?mail\b/.test(original)) return null;
  // A browser can be the destination of a permission change, just as a
  // bank can be the destination of a login. Keep “in Safari” as a location.
  const permission = /\b(?:revoke|remove) access (?:to|for) (.+)$/.exec(original)?.[1];
  const recipient = permission?.split(locationSeparator, 1)[0]?.replace(locationPrefix, '');
  if (recipient && namedBrowser.test(recipient)) return null;
  // Distinguish “Windows laptop account” from “account on my Windows laptop”.
  if (systemAccount.test(task) && (signInAction.test(task) || signOutAction.test(task))) return null;
  // “On the web” can be part of a prompt. Try the full wording before
  // matching a label with a trailing phone or browser location removed.
  const access = sessionTool(input) ?? signInTool(original)
    ?? (task !== original ? signInTool(task) : undefined);
  if (access) return access;
  if (/^(?:im |am )?(?:logged|signed) in(?:to)? (?:as )?wrong (?:mintea )?(?:user|account)$/.test(phrase) ||
      /^(?:log|sign) out (?:or|and) switch (?:users|accounts)$/.test(phrase)) return 'Session controls';
  if (/^(?:switch|change|use) (?:as )?(?:another|different|second) (?:mintea )?(?:account|user|profile)$/.test(phrase)) return 'Session controls';
  // Drop “what if” only for specific help requests. Keep it for scenarios
  // like “What if I spend more?” in the regular feature search.
  const problem = phrase.replace(scenario, '');
  const login = problem.replace(/^(?:why |im |am )?(?:trouble|having trouble|cant|cannot|unable) /, '');
  const setting = login.replace(displayAction, '');
  // An account can mean a Mintea login or a financial record. A password
  // reset cannot restore a removed account, and a restore cannot grant access.
  if (/^(?:recover|restore) (?:old )?account$/.test(login)) return ['Account recovery', 'Sign-in & recovery'];
  if (/^(?:recover|restore) (?:old )?mintea account$/.test(login)) return 'Sign-in & recovery';
  if (/^(?:recover|restore) (?:removed |deleted )?manual account$/.test(login)) return 'Account recovery';
  // A locked-out reader needs the sign-in instructions. “Lost access”
  // also occurs in the description of the account deletion process.
  const accountAction = login.replace(/ (?:mintea|(?:mintea )?account)$/, '');
  if (accountAction !== login && /^(?:access|accessing|get access|lost access|dont have access|get (?:back )?into|unlock)$/.test(accountAction)) {
    return 'Sign-in & recovery';
  }
  if (/^(?:(?:im |am )?locked out|lost access)$/.test(accountAction) ||
      /^(?:mintea )?account (?:access|(?:is )?locked)$/.test(login)) return 'Sign-in & recovery';
  if (/^(?:change|update|reset|recover) (?:mintea )?(?:account )?password$/.test(setting) ||
      /^(?:mintea )?(?:account )?password (?:reset|recovery)(?: instructions)?$/.test(setting) ||
      /^(?:(?:ive |have )?(?:forgot|forgotten|lost)|(?:dont|cant|cannot) remember) (?:mintea )?(?:account )?password$/.test(problem)) {
    return 'Sign-in & recovery';
  }
  // If the reader lost a phone and asks from another browser, keep
  // both recovery steps for the missing phone.
  const device = problem.replace(/^(?:ive |have )/, '').replace(platformPrefix, '')
    .replace(/\b(?:iphone|ipad|android|mobile(?: phone| device)?|laptop|tablet|computer|desktop|macbook|mac|pc)\b/g, 'device');
  if (/^(?:remove|disconnect|(?:remove|revoke) access(?: from| on| for)?) (?:old|lost|stolen|other) (?:phone|device)s?$/.test(device)) return 'Sign out other devices';
  if (/^(?:lost access|no longer have(?: access)?) (?:old )?(?:phone|device)$/.test(device) ||
      /^(?:(?:lost|lose|stolen) (?:phone|device)|(?:phone|device) (?:is |was )?(?:lost|stolen))$/.test(device)) {
    return ['Sign-in protection', 'Sign out other devices'];
  }
  if (/^(?:lost|lose) authenticator(?: app)?$/.test(problem)) return 'Sign-in protection';
  if (/^(?:mintea )?account (?:is |was )?(?:hacked|compromised)$/.test(problem) ||
      /^someone hacked (?:mintea )?account$/.test(problem)) {
    return ['Sign-in & recovery', 'Sign out other devices'];
  }
  if (input.setting) return input.setting;
  if (phrase === 'email address' ||
      /^(?:change|update|check|show|view|what is|whats) (?:(?:account|current) )?email(?: address)?$/.test(phrase)) return 'Sign-in email';
  // A profile name and an account label are edited on different screens.
  if (/^(?:change|update|edit|remove|clear|set) (?:(?:display|profile) )?name$/.test(phrase)) return 'Profile & region';
  if (/^(?:rename (?:manual )?account|(?:change|edit|update) (?:manual )?account (?:name|label))$/.test(phrase)) return 'Manual accounts';
  if (/^(?:change|edit|set|update) (?:(?:household|reporting) )?time ?zone$/.test(phrase)) return 'Reporting time zone';
  const unlock = setting.replace(/^(?:use|enable|disable|turn on|turn off|set up) /, '');
  // Match the whole setting. A bank or another service can have its own authenticator.
  const factor = unlock.replace(/^(?:mintea |google (?=authenticator\b))/, '')
    .replace(/ (?:for account|(?:(?:in|for|on) )?mintea(?: account| app)?)$/, '');
  if (secondFactor.exec(factor)?.[0] === factor) return 'Sign-in protection';
  const passcode = unlock.replace(/^(?:set|change|update|reset|recover|forgot|forgotten) /, '')
    .replace(/ (?:in|for|on) mintea$/, '');
  if (/^(?:(?:device|phone|app|mintea) )?(?:pin|passcode)(?: lock| settings| setup)?$/.test(passcode)) return 'Device app lock';
  if (/^(?:(?:iphone|android|ios) )?(?:app lock|face ?id|touch ?id|biometrics|fingerprint)$/.test(unlock)) return 'Device app lock';

  // Removing a financial account and deleting a Mintea login have very
  // different effects. Show both explanations for an ambiguous request.
  if (phrase === 'remove account') return ['Account recovery', 'Account deletion'];
  if (phrase === 'remove mintea account' || /^(?:close|delete) (?:mintea )?account$/.test(phrase)) return 'Account deletion';
  if (/^cancel (?:mintea )?account$/.test(phrase)) return ['Household plan', 'Account deletion'];
  if (/^(?:remove|delete|close) manual (?:checking |savings |card )?account$/.test(phrase)) return 'Account recovery';
  if (/^(?:remove|delete|disconnect|unlink) (?:bank|linked)(?: account| connection| link)?$/.test(phrase) ||
      /^(?:revoke|stop) bank access$/.test(phrase) ||
      /^(?:disconnect|unlink) account$/.test(phrase)) return 'Bank connections';
  const linkTarget = login.match(/^(?:re)?(?:connect|link)(?:ing)? (.+)$/)?.[1]
    ?.replace(/ (?:(?:in|through) )?mintea(?: app)?$/, '');
  if ((linkTarget && /^(?:(?:bank|credit union|(?:credit |debit )?card)(?: account)?|(?:checking|savings) account)$/.test(linkTarget)) ||
      bankLoginTarget(task) === 'connection') {
    return 'Bank connections';
  }
  if (/^(?:remove|delete) (?:(?:credit |debit )?card(?: account)?|(?:checking|savings) account)$/.test(phrase)) {
    return ['Account recovery', 'Bank connections'];
  }
  if (/^(?:switch(?:ing)?|change) (?:(?:another|different) )?banks?$/.test(phrase) ||
      /^(?:disconnect|unlink) (?:checking|savings) account$/.test(phrase)) return 'Bank connections';
  if (/^(?:open|create) (?:new )?(?:(?:mintea )?account|account (?:in )?mintea)$/.test(login)) return 'Household plan';
  if (phrase === 'add account') return ['Manual accounts', 'Bank connections'];
  if (/^(?:is bank (?:sync|linking) free|(?:link|connect) bank(?: account)? for free)$/.test(phrase)) {
    return ['Bank connections', 'Household plan'];
  }
  if (/^(?:check|track|view|see) net ?worth$/.test(phrase)) return 'Balance history';
  // “Check my balance” and “check exchange rates” need different guides.
  const balance = phrase.replace(/^(?:check|view|see|show|whats|what is) /, '');
  if (/^(?:(?:current|available|account|bank|bank account|credit card) )?balances?$/.test(balance)) return 'Balance history';
  if (/^(?:refresh|sync) (?:bank )?balances?$/.test(phrase)) return 'Bank connections';
  if (/^(?:(?:add|create|track|edit) (?:new )?bill|new bill|auto ?pay|automatic payments?)$/.test(phrase)) return 'Bill calendar';
  if (/^(?:new|add|make) payment$/.test(phrase)) return ['Manual entries', 'Bill calendar'];
  if (/^(?:new|start|starting|set|set up|create|make|plan|edit|update|change) (?:(?:monthly|household) )?budget$/.test(phrase)) return 'Monthly limits';
  if (/^(?:stop sharing|share) (?:budget|finances|(?:bank )?accounts?)(?: (?:partner|spouse|husband|wife|family))?$/.test(phrase) ||
      /^use (?:it|mintea) (?:partner|spouse|husband|wife|family)$/.test(phrase) ||
      /^(?:add|invite|remove) (?:family|household) member$/.test(phrase) ||
      /^(?:add|invite) (?:partner|spouse|husband|wife|someone|user)(?: (?:family|household|budget|account))?$/.test(phrase)) return 'Family access';
  if (/^(?:tell )?when (?:(?:is|are) )?(?:next )?bills? (?:is |are )?due$/.test(phrase)) return 'Bill calendar';
  if (phrase === 'remaining budget') return 'Daily spending room';
  if (/^(?:send|move|transfer|moving) (?:money|funds)$/.test(phrase)) {
    return ['Transfer matching', 'Contributions'];
  }
  if (/^(?:send payment|(?:make|send) transfer|(?:bank|wire) transfers?)$/.test(phrase) ||
      /^(?:move|transfer)(?: money| funds)? between (?:two )?(?:bank )?accounts$/.test(phrase)) return 'Transfer matching';
  if (/^(?:add|record|log|new) (?:money|deposit|paycheck|transfer|transaction|entry|(?:cash )?(?:purchase|expense))$/.test(phrase)) return 'Manual entries';
  if (/^(?:which|what) banks(?: are supported| you support| does mintea support)?$/.test(phrase)
    || /^(?:does mintea )?support bank$/.test(phrase)
    || /^bank (?:isnt|is not|not) (?:supported|listed|found|showing up)$/.test(problem)
    || /^(?:cant|cannot) find bank$/.test(problem)) return 'Bank coverage';
  if (/^simple ?fin(?: bridge)? (?:fees?|cost|price)$/.test(phrase)) return 'SimpleFIN Bridge';
  // Keep the denial with the purchase. A bare “charge” can also be a
  // question about pricing or a recurring bill.
  const payment = phrase.replace(/\b(?:dont|didnt|(?:did )?not) (?:recogni[sz]e|authori[sz]e|make)\b/, '').trim();
  if (payment !== phrase && /^(?:this |that )?(?:card )?(?:charge|transaction|payment|purchase)(?: on (?:debit |credit )?card)?$/.test(payment)) return 'Unfamiliar charges';
  if (phrase === 'why did mintea charge') return ['Unfamiliar charges', 'Household plan'];
  if (/^(?:what is this charge|whats this charge|why was charged)$/.test(phrase)) return 'Unfamiliar charges';
  if (/^(?:why )?(?:card )?(?:was |(?:ive|have) been )?charged twice$/.test(phrase)) return ['Duplicate transactions', 'Unfamiliar charges'];
  const migration = migrationTool(task);
  if (migration) return migration;
  if (/^(?:download|export) (?:mintea )?(?:data|transactions)(?: from mintea)?$/.test(phrase)) return 'Data exports';
  if (phrase === 'import data') return ['Statement imports', 'Position imports'];
  if (/^(?:what does mintea cost|much is mintea) per (?:month|year)$/.test(phrase)) return 'Household plan';
  if (planQuestions.has(phrase) || planQuestions.has(login) || task === 'do you charge') return 'Household plan';
  if (/^(?:is (?:it|this) free|(?:monthly|annual) (?:price|fee|cost)|much (?:per )?(?:month|year))$/.test(phrase)) return 'Household plan';
  if (['get started', 'getting started', 'start'].includes(phrase)) return 'Manual accounts';
  if (/^(?:find (?:transaction|purchase|refund)s?|search (?:transactions|activity))$/.test(phrase)) return 'Activity search';
  const service = serviceSearch(task) ?? (phrase !== task ? serviceSearch(phrase) : undefined);
  if (!service) return;
  // An article can cover several tools. Distinguish recording a review
  // date from finding a score, and importing a file from later reminders.
  if (service.topic === 'credit-score') return task.split(' ').includes('review') ? 'Report check-ins' : 'Score history';
  if (service.topic === 'import') return 'Statement imports';
  return Object.keys(featureTopics).find(name => featureTopics[name] === '/help?topic=' + service.topic);
}

const supportTerms = new Set(words(
  'contact support help customer service center centre team email us reach mintea ' +
  'need technical talk someone human phone number address your',
));

// Keep general contact requests out of the descriptions of specific tasks.
// “Do you support CSV?” still searches the directory for CSV.
// Match contact requests before “touch” can select Touch ID.
export function asksForSupport(query: string) {
  return supportRequest(featureRequest(query));
}

function supportRequest({ task, phrase }: FeatureRequest) {
  // Changing an address requires access to both inboxes. Readers who
  // cannot reach theirs need the public support options.
  if (/^(?:forgot|forgotten|lost access|cant access|cannot access|no longer have access) (?:mintea |sign in |login )?email(?: address)?$/.test(phrase)) return true;
  // Asking for our address is different from changing a sign-in address.
  if (/^(?:(?:what is|whats) )?(?:your|minteas) (?:support )?email(?: address)?$/.test(phrase) ||
      /^(?:email (?:you|mintea(?: support)?)|have support email(?: address)?)$/.test(phrase)) return true;
  if (/^get in touch(?: (?:your|mintea|support|someone|human|team))*$/.test(phrase) ||
      /^(?:talk|speak) (?:someone|(?:real )?(?:person|human)|(?:mintea )?support)$/.test(phrase)) return true;
  const terms = words(task);
  return terms.some(term => term === 'help' || term === 'contact' || term === 'support' || term === 'service')
    && terms.every(term => filler.has(term) || supportTerms.has(term));
}

// A platform name alone asks about availability. Keep specific requests
// such as “Android widgets” and “download my data” in the tool directory.
function platformRequest(request: string) {
  const app = request.replace(/^(?:is there|(?:does mintea )?have|get|download|install|is mintea on) | download$/g, '');
  if (/^(?:mintea )?(?:mobile|ios|android|iphone|ipad)(?: apps?)?$/.test(app) ||
      /^(?:(?:mintea|your) app|app store|google play(?: store)?)$/.test(app) ||
      (app !== request && (app === 'app' || app === 'mintea'))) return 'mobile';
  // The browser may come before or after the phone. Check the whole
  // request so a task like “use Mintea on my phone for bank alerts” stays out.
  const [subject, ...places] = request.split(locationSeparator);
  if (!/^(?:(?:use |is )?mintea(?: available)?|use this)$/.test(subject) ||
      !places.length || !places.every(place => isTaskLocation(place, true))) return;
  const mobile = places.some(place =>
    /^(?:phone|tablet|device|mobile|iphone|ipad|ios|android)\b/.test(place.replace(locationPrefix, '')));
  return mobile ? 'mobile' : 'web';
}

// Require a whole destination. “Sign in to my credit card” is about the
// issuer, while “credit card statement” is a tool and “Add a credit card”
// starts a manual record.
const cardDestination = /^(?:(?:bank|credit|debit) )?card(?: (?:issuer|provider|company))?(?: (?:account|app|website|portal))?$/;

function bankDestination(value: string) {
  const name = value.replace(/^(?:another|other|different|second|new|old|current|existing) /, '')
    .replace(/^(?:online|mobile|personal|business) | online$/g, '')
    // Tokenization leaves the possessive s in “my card issuer’s website”.
    .replace(/s (?=(?:app|website|portal)$)/, ' ');
  return /^(?:bank|banking|credit union)(?: account| app| website| portal)?$/.test(name) ||
    /^(?:checking|savings)(?: bank)? account$/.test(name) || cardDestination.test(name);
}

// Match the names of credentials, never their values. A username on its
// own is as much a sign-in method as a username and password together.
function bankCredentials(value: string) {
  return value
    .replace(/\b(?:one time (?:password|passcode|code)|(?:verification|security) code|otp)\b/g, 'credential')
    .replace(/\b(?:user ?(?:name|id)|(?:log|sign) ?in (?:id|details|credentials)|password|passcode|pin|credentials)\b/g, 'credential')
    .replace(/\bcredential (?:(?:and|or) )?(?:(?:my|your|an?|the) )?credential\b/g, 'credential');
}

// Read the destination before losing the distinction between “with” and
// “to”. A method like “with Google” can come before or after the bank.
function bankLoginTarget(task: string) {
  const action = signInRequest(task);
  if (!action) return;
  const withoutMethod = bankCredentials(action.replace(emailAndPassword, 'email').replace(signInMethod, ' '))
    .replace(/\b(?:with|using|use|via|by) (?:(?:my|your|an?|the) )?(?:(?:own|usual|different|same|current|new) )?credential\b/g, ' ')
    .replace(/\b(?:using|via|from|with) mintea\b/g, 'through mintea');
  const target = requestPhrase(tokens(withoutMethod)).replace(scenario, '')
    .replace(/^(?:why|im|am|ive|have) /, '').replace(signInAction, 'login')
    .replace(otherIdentity, ' ').replace(secondFactor, ' ')
    .replace(/\b(?:at|using|via)\b/g, ' ').trim().replace(/\s+/g, ' ');
  // Removing a method can expose a trailing location, as in “sign in
  // to my bank on my phone with my password”.
  const login = withoutDevice(target).replace(/^(?:cant|cannot|unable|(?:having )?trouble) /, '');
  const subject = login.replace(/ (?:in|on|through) mintea(?: app)?$/, '');
  // A bare “bank login” still describes the option to track without one.
  if (login === 'bank login' && action === withoutMethod) return;
  const destination = subject.match(/^login (.+)$/)?.[1] ?? subject.match(/^(.+) login$/)?.[1];
  // Keep the institution from “log in with my bank username”. Never
  // infer it from a method in “sign in to Google with my bank email”.
  if (!destination || !bankDestination(destination.replace(/ (?:(?:bank |credit union )?credential|login)$/, ''))) return;
  return login === subject ? 'bank' : 'connection';
}

// Keep the issuer, a saved account and its individual records separate.
// An explicit physical loss takes precedence over a missing purchase.
function accountIssue(phrase: string, scoped: string) {
  const hasCard = /\bcards?\b/.test(phrase);
  if (!hasCard && !/\baccounts?\b/.test(phrase)) return;
  const text = phrase.replace(/\b(?:physical )?(?:(?:bank|credit|debit|payment|atm) )?cards?\b/g, 'card')
    .replace(/\b(?:cant|cannot|can not|unable|couldnt) (?:find|locate)\b/g, 'missing');
  // In “lost my card statement”, the object of “lost” is the statement.
  const item = text.replace(/\bcard (?=(?:statement|transaction|payment|charge|purchase|refund|account|balance|limit|reminder|bill)s?\b)/g, 'record ')
    .replace(/\bcard (?:just |recently )?(?:is|was|are|were|got|gets|been|has been|have been|as|went|has gone|have gone|has|have) (?:just |recently )?/g, 'card ');
  if (/\bcard (?:lost|stolen|misplaced|compromised|hacked|replacement)\b/.test(item) ||
      /\b(?:lose|lost|loss|misplaced?|stolen|stole|steals?|replacement|replace|freeze|block|lock) (?:both |all )?card\b/.test(item)) return 'bank';

  // “Manually added card” and “card I added by hand” describe the
  // same kind of record. Only linked accounts have a connection to check.
  const account = text.replace(/\b(?:(?:checking|savings|cash|bank) accounts?|card(?: accounts?)?|accounts?)\b/g, 'account')
    .replace(/\b(?:that )?(?:was )?(?:manually (?:added|entered|created)|(?:added|entered|created) (?:manually|by hand))\b/g, 'manual');
  const manual = /\b(?:manual account|account manual)\b/.test(account);
  const linked = /\b(?:linked|connected|synced) account\b/.test(account);
  const missing = /\b(?:missing|gone|disappeared|(?:not|isnt|arent) (?:showing|visible))\b/.test(text) || /^did .+ go$/.test(text);
  const subject = account.replace(/\b(?:manual|linked|connected|synced) /g, '').replace(/ in (?:mintea|account)$/, '');
  const hidden = /^(?:(?:show|find|view|see|open) (?:all )?)?(?:hid|hidden|unhide) account$/.test(subject) ||
    /^(?:is |are )?account (?:is |was |are |were )?hidden$/.test(subject) || (missing && /\bhidden account\b/.test(subject));
  const missingCard = /\b(?:missing card|card (?:missing|gone|disappeared))\b/.test(item);
  if (missingCard && (/\b(?:as missing|report (?:missing|card))\b/.test(phrase) ||
      (!manual && !linked && !hidden && /\b(?:went missing|gone missing)\b/.test(phrase)))) return 'bank';

  if (/\b(?:transactions?|payments?|charges?|purchases?|refunds?|entries)\b/.test(text)) {
    return missing ? 'Activity search' : undefined;
  }
  if (hasCard && /\bstatements?\b/.test(text)) return missing ? 'Card statements' : undefined;

  // Any account can be hidden. Recently removed applies only to eligible
  // manual accounts, which have no bank link to repair.
  if (hidden) return 'Account recovery';
  if (manual && (missing || /\b(?:restore|recover|deleted|removed)\b/.test(text))) return 'Account recovery';
  if (!missing) return;
  if (linked) return 'Bank connections';
  if (!hasCard) return;
  if (/\b(?:in|from|on) (?:mintea|app|accounts|dashboard|overview|linked account|linked bank)\b/.test(scoped) ||
      /\bcard account\b/.test(text)) return 'Bank connections';
  if (missingCard) return 'bank';
}

// Match the intended recipient, keeping “Do you support my bank?” about
// coverage and “Contact Mintea” about our own support.
function issuerContact(request: string) {
  if (!/\b(?:banks?|credit unions?|issuers?|card)\b/.test(request)) return false;
  const text = request.replace(/\b(?:(?:bank|credit|debit) )?card (?:issuer|company|provider)s?\b/g, 'issuer')
    .replace(/\b(?:banks?|credit unions?|issuers)\b/g, 'issuer');
  const contact = text.replace(/\b(?:your|our|this|(?:someone|representative) (?:at|from)) /g, '');
  return /(?:^email|\b(?:call|contact|reach|phone|talk|speak|notify|get in touch|get ahold)) issuer\b/.test(contact) ||
    /\bissuer (?:customer (?:service|support)|support number|help ?line|hotline|contact|phone|number)\b/.test(contact) ||
    /\b(?:phone number|contact (?:information|details|info)|number|email address) (?:for|at) issuer\b/.test(contact) ||
    /^(?:whats |what is |find )?issuer email(?: address)?$/.test(contact) ||
    (contact === 'issuer support' && /\b(?:issuer|provider|company)\b/.test(request));
}

// Require an issuer next to a credential name, in either order. A match
// on “password” alone would take a Mintea reset away from the reader.
function issuerCredential(value: string) {
  const issuer = value.match(/^(.+) (?:credential|login)$/)?.[1] ??
    value.match(/^(?:credential|login) (?:for|at|on|from) (.+)$/)?.[1];
  // Tokenization leaves the final s in “my bank’s verification code”.
  return !!issuer && bankDestination(issuer.replace(/s$/, ''));
}

function bankAccessRequest(request: string, task: string) {
  const action = request.replace(signInAction, 'login').replace(/^(?:why|im|am|ive|have) /, '');
  if (/^logout (?:bank|credit union|(?:(?:credit|debit) )?card)\b/.test(action.replace(signOutAction, 'logout'))) return true;
  const credentials = bankCredentials(action);
  const inaccessible = credentials.match(/^(.+) credential reset$/)?.[1] ??
    action.match(/^(?:locked out|lost access|(?:cant|cannot|unable|trouble) (?:access|get (?:back )?into)) (.+)$/)?.[1] ??
    action.match(/^(.+?) (?:is |was )?(?:locked|hacked|compromised)$/)?.[1];
  if (inaccessible && bankDestination(inaccessible)) return true;

  // Keep “bank login” as the directory keyword for tracking without one.
  if (credentials === 'bank login' || !/\b(?:credential|login|code)\b/.test(credentials)) return false;
  const recovery = credentials.replace(
    /^(?:(?:cant|cannot|unable) )?(?:forgot|forgotten|lost|change|reset|update|recover|(?:dont|cant|cannot) remember|find|get|what is|whats) /, '',
  );
  if (issuerCredential(recovery)) return true;

  // Both “bank rejected my password” and “my bank password is wrong”
  // name the same issuer. Leave other destinations and privacy questions alone.
  const failed = credentials
    .replace(/^does (.+) say /, '$1 ')
    .replace(/ (?:says?|rejected|declined|(?:wont|didnt|doesnt|will not) (?:accept|let)) /, ' ')
    .replace(/\b(?:wrong|incorrect|invalid) /, '')
    .replace(/ (?:(?:is |are |was )?(?:incorrect|invalid|wrong|rejected|not working)|(?:isnt|arent|stopped) working)$/, '')
    .replace(/ (?:(?:was|is|has been) )?(?:stolen|exposed|compromised)$/, '')
    .replace(/ (?:(?:doesnt|does not|wont) work|failed|error|issues?|problems?)$/, '');
  if (failed !== credentials && issuerCredential(failed)) return true;

  // The recipient can come before or after the credential. Split before
  // dropping “to” and “with” so “email your team my bank password” and
  // “send my bank password to support” work for any team name. Keep
  // trailing nouns intact so “share my bank login history” stays separate.
  const actionWords = credentials.replace(/^(?:(?:may|could|should|need|already|just|is it safe|safely) )+/, '');
  const offer = /^(?:enter|type|send|sent|email(?:ed)?|text|tell|told|forward(?:ed)?|give|gave|shared?|provide|submit) /.test(actionWords);
  const requested = /\bask(?:s|ed|ing)? for\b/.test(credentials) ||
    /^(?:does .+ )?need /.test(credentials);
  if (!offer && !requested) return false;
  return bankCredentials(task.replace(signInAction, 'login'))
    .split(/ (?:to|with|by|via|through|in) /)
    .some(part => {
      const subject = requestPhrase(part.split(' '))
        .replace(/\bcode\b/g, 'credential')
        .replace(/\bcredential (?:that )?(.+) (?:sent|texted|emailed)$/, 'credential from $1');
      const words = subject.split(' ');
      return words.some((_, start) => issuerCredential(words.slice(start).join(' ')));
    });
}

// Opening or closing a deposit account is the bank's job. Require both
// the action and the product so "add a checking account", "open a manual
// savings account" and "close my Mintea account" keep their own guides.
function bankProductRequest(request: string) {
  const product = request.match(
    /^(?:mintea )?(?:open(?:ing)?|creat(?:e|ing)|clos(?:e|ing)|cancel(?:l?ing)?|apply for) (.+)$/,
  )?.[1];
  if (!product) return false;
  // requestPhrase drops “me” from “for me” and “with my” before “bank”.
  const subject = product.replace(/^(?:new |existing |old )?(?:joint |personal |business |online )?/, '')
    .replace(/ (?:for|online|(?:in |through )?mintea)$/, '');
  const item = subject.replace(/ (?:at |from )?(?:bank|credit union)$/, '');
  return (item !== subject && /^accounts?$/.test(item)) ||
    /^(?:bank|credit union|money market|high yield savings|(?:checking|savings)(?: bank)?) accounts?$/.test(item) ||
    /^(?:checking|savings) (?:and|or) (?:checking|savings) accounts?$/.test(item) ||
    /^(?:credit|debit) (?:cards?|card accounts?)$/.test(item);
}

// Never pass the question to a destination, even when it contains personal details.
export function featureResource(query: string) {
  return resourceFor(featureRequest(query));
}

// A reader can name a private detail without identifying the service.
// Match the name of the detail, never its value.
export function mentionsPrivateDetails(query: string) {
  const text = tokens(query).join(' ').replace(signInAction, 'login');
  if (/\b(?:pass ?(?:word|code|phrase|key)s?|credentials?|user ?(?:name|id)s?|otps?|cv[cv]2?|login (?:id|details))\b/.test(text) ||
      /\b(?:personal identification|card|account) numbers?\b/.test(text) ||
      /\b(?:login|magic|reset|verification|recovery) links?\b/.test(text)) return true;
  if (/\bqr codes?\b/.test(text) && /\b(?:authenticator|login|mfa|2fa)\b/.test(text)) return true;
  if (/\b(?:show|see|display|view) (?:me )?(?:(?:my|the) )?(?:(?:google|apple) )?(?:pin|login)(?:$| (?:on|in|to|with|from|for|e ?mail)\b)/.test(text)) return true;
  // A PIN needs no provider or recipient. Only skip a verb with an object
  // (“pin bills”, “can I pin groceries?”). Keep “PIN number”, “PIN by
  // email” and any second PIN in the same question.
  const pinTask = /(?:^|\b(?:i|we|you|me|to|please|also|just|and|or) )pin /g;
  if (/\bpins?\b/.test(text.replace(pinTask, ' ')) ||
      /\bpin (?:numbers?|codes?|details?|reset|is|was|got|has|lost|stolen|shared|sent|leaked|exposed|compromised)\b/.test(text) ||
      /\bpin (?:to(?! (?:my |the )?(?:home|dashboard|overview)\b)|with|by|via|over|for|from|of|and|or)\b/.test(text)) return true;
  // “My bank’s login” and “the code from my bank” both name the provider.
  if (/\b(?:bank(?:ing)?|card|credit union|issuer|mintea|app|account)s? (?:login|codes?)\b(?! history)/.test(text) ||
      /\b(?:login|code) (?:for|from) (?:my |the )?(?:account|bank|card|credit union|mintea)\b/.test(text)) return true;
  // Keep “my bank sort code” and “send an error code” as ordinary searches.
  if (/\b(?:my|your|their|the|this|that|a|send|forward|share|email|text) (?:code|login)\b(?! for | history)/.test(text)) return true;
  return /\b(?:atm|device|login|verification|security|authenticator|authentication|recovery|backup|setup|reset|access|one time|digit|sms|mfa|2fa|(?:two|2) (?:factor|step)) codes?\b/.test(text);
}

function resourceFor(input: FeatureRequest) {
  if (supportRequest(input)) return 'support';
  const request = input.phrase.replace(scenario, '');
  const availability = platformRequest(request) ??
    (input.scoped === input.phrase ? undefined : platformRequest(input.scoped.replace(scenario, '')));
  if (availability) return availability;
  // A real account or card must be opened or closed with its issuer.
  // "Remove my bank account" still explains disconnecting it here.
  if (bankLoginTarget(input.task) === 'bank' || bankAccessRequest(request, input.task) ||
      input.issue === 'bank' || issuerContact(request) ||
      /^someone hacked bank account$/.test(request) ||
      bankProductRequest(request)) return 'bank';
  const subject = input.task.split(' ').filter(word => !filler.has(word) && word !== 'mintea').join(' ')
    .replace(/\b(?:personal|financial|bank) (?=information\b|data\b|accounts?\b)/, '');
  if (/^(?:(?:app |your )?privacy policy|data privacy|privacy notice|(?:safe|secure)(?: use)?)$/.test(subject) ||
      /^accounts? (?:safe|secure)$/.test(subject) ||
      /^(?:(?:protect|store|use) (?:information|data)|(?:information|data) (?:safe|secure|stored|protected|handled))$/.test(subject)) {
    return 'policy';
  }
}

// Check the action before keyword matching drops “show” and “see”.
// “Show my PIN” asks for a secret. “Show me how to set up a PIN”
// and “Show password recovery” ask for instructions.
function asksToDisclose(input: FeatureRequest) {
  const { original, phrase } = input;
  const sharing = /\b(?:to|with|for|show) (?:you|(?:mintea |your )?(?:support|team))\b/.test(original) ||
    /\b(?:share|send|forward|give|tell|reveal|disclose|provide|submit|upload|(?:e ?mail|text) (?:my|the|an?|you))\b/.test(original);
  if (sharing) return mentionsPrivateDetails(original);
  const subject = phrase.match(/\b(?:show|see|display|view) (.+)$/)?.[1];
  if (!subject || input.setting || !mentionsPrivateDetails(original)) return false;
  // “How to sign in with email” describes a method. “Show my login
  // by email” offers a credential through a channel.
  if (/\b(?:sign|log) ?in (?:with|using|via|by) /.test(original) &&
      !/\b(?:my|your|the) (?:sign|log) ?in\b/.test(original)) return false;
  return !/^(?:change|reset|recover|update|set|enable|disable|use|turn on|turn off) /.test(subject) &&
    !/^(?:(?:mintea|device|phone|app) )?(?:pin|passcode|password|(?:log|sign) ?in) (?:setup|settings|reset|recovery|help)(?: instructions)?$/.test(subject);
}

export function matchingFeatures(query: string) {
  if (!query.trim()) return featureGuide;
  const input = featureRequest(query);
  if (resourceFor(input) || asksToDisclose(input)) return [];
  // Prefer a displayed label to words scattered through other descriptions.
  const requested = namedTool(input.title) ?? requestedTool(input);
  if (requested === null) return [];
  if (requested) {
    const names = Array.isArray(requested) ? requested : [requested];
    return featureGuide.map(group => ({
      ...group, tools: group.tools.filter(([name]) => names.includes(name)),
    })).filter(group => group.tools.length);
  }
  const queryWords = words(input.title.replace(/^(?:i (?:want|need) to|i[’']d like to|are there any) /, ''));
  const terms = queryWords.filter(term => !filler.has(term));
  if (!terms.length) return [];
  if (terms.length === 1 && terms[0] === 'setting') return featureGuide.filter(group => group.key === 'privacy');
  // “How much does it cost?” means Mintea’s price. Keep “cost basis”
  // and “price changes” specific to investments and subscriptions.
  const price = terms.length === 1 && (terms[0] === 'price' || terms[0] === 'cost' ||
    (terms[0] === 'mintea' && queryWords.includes('much')));
  if (price) terms[0] = 'pricing';
  // A group title alone should open a whole category. With a specific task,
  // prefer the tools themselves so "import transactions" doesn't match every
  // tool in "Transactions & imports". Fall back to the group for searches
  // like "budget rollovers" when no tool contains both words.
  const search = (mode: 'exact' | 'prefix' | 'group') => featureGuide.map(group => {
    const title = words(group.name);
    if (terms.every((term, index) => title[index]?.startsWith(term))) return group;
    return {
      ...group,
      tools: group.tools.filter(tool => {
        const text = indexedTools.get(tool)!;
        if (mode === 'exact') return terms.every(term => text.includes(term));
        const fields = mode === 'group' ? [...text, ...title] : text;
        // Mint is a separate product with its own import keyword. A prefix
        // match here would send “delete my Mint account” to Mintea deletion.
        return terms.every(term => term === 'mint' ? fields.includes(term) : fields.some(word => word.startsWith(term)));
      }),
    };
  }).filter(group => group.tools.length);
  // Prefer complete words. For instance, "free" shouldn't also match "freeze".
  const exact = search('exact');
  if (exact.length) return exact;
  const partial = search('prefix');
  return partial.length ? partial : search('group');
}
