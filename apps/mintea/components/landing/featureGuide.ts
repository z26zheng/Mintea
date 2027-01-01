import type { SampleStory } from '../../lib/sample';
import { serviceSearch } from '../../lib/serviceSearch.js';
import { sessionSearch } from '../../lib/sessionSearch.js';

export type FeatureKey = SampleStory | 'investing' | 'credit' | 'privacy';
type Tool = readonly [name: string, description: string, aliases?: string];
type Group = { key: FeatureKey; name: string; tools: readonly Tool[] };

// Each description should stand on its own in a filtered result. In particular,
// searching for a paused service should still explain what is available.
export const featureGuide: readonly Group[] = [
  {
    key: 'accounts', name: 'Accounts & net worth', tools: [
      ['Manual accounts', 'Track checking, cash, savings, retirement accounts, credit cards and loans without a bank login.', 'add manual balance mortgage banking'],
      ['Balance history', 'See how individual accounts changed your net worth between two dates.', 'assets liabilities chart networth'],
      ['Multiple currencies', 'Review balances by currency or check exchange rates and dates before combining them.', 'foreign usd cad fx'],
      ['Real estate', 'Enter a US property and its value by hand. Automatic address lookup and estimates are paused.', 'home house rentcast valuation'],
      ['Reconciliation', 'Check a statement against posted activity in a manual cash or card account.', 'reconcile'],
      ['Duplicate accounts', 'Compare accounts that may be copies of each other and check the history of past merges.', 'merge'],
      ['Account recovery', 'Restore an eligible manual account privately within 30 days of removing it.', 'recently removed deleted hidden recover'],
      ['Bank connections', 'Check the last update, refresh eligible accounts or disconnect a bank. New links and repairs are paused.', 'add connect plaid sync syncing linking institutions feeds'],
      ['Bank coverage', 'If your bank is missing, check file options or draft a coverage request by email where available. Leave out account details. New bank links are paused.', 'mintea work supported unsupported institution alternative help support cant cannot not listed'],
      ['SimpleFIN Bridge', 'Review or forget a saved connection to this separate paid service. Past entries stay in Mintea. New connections and imports are paused.', 'simple fin manage access disconnect remove import receipt'],
    ],
  },
  {
    key: 'activity', name: 'Transactions & imports', tools: [
      ['Manual entries', 'Record income, purchases, refunds and transfers. Correct the account or undo an eligible removal.', 'add transactions expenses'],
      ['Statement imports', 'Preview CSV, OFX, QFX, QBO and CAMT.053 files, including transaction CSVs from Monarch Money and Rocket Money. Check pending entries and duplicates before saving.', 'apple card quickbooks rocketmoney migrate migration mint csv switching old app upload bank'],
      ['Import reminders', 'After importing a statement, save one check-in or six monthly dates to your calendar. You still import each file yourself.', 'schedule'],
      ['Duplicate transactions', 'Compare overlapping imports and bank entries. Hide an extra copy or undo a hide.', 'overlaps double charge purchases'],
      ['Unfamiliar charges', 'Check the merchant, date and amount against your statement. Contact your bank promptly about unauthorized charges. Mintea cannot open a dispute.', 'wrong unknown unrecognized suspicious fraudulent card transaction purchase'],
      ['Activity search', 'Combine words, exact amounts and filters to find a purchase or refund. Save a search to use again.', 'transactions merchant'],
      ['Split purchases', 'Divide a purchase across categories by amount or percentage. Edit the split later.', 'splits'],
      ['Receipt calculator', 'Type prices or paste text to allocate tax and split a receipt. Existing attachments remain available. New uploads and scanning are paused.', 'ocr scan photo'],
      ['Categories & tags', 'Organize categories into groups, add memos and tag purchases across accounts.', 'notes labels rename'],
      ['Bulk edits', 'Select up to 100 entries, review which ones qualify and change their category together. Undo a mistaken change.', 'categorize batch multiple categories'],
      ['Bank corrections', 'Check the original date and amount on an eligible bank entry and restore either value.', 'bank restore override'],
      ['Transaction rules', 'Match a merchant or description to a category, tag or cleaner merchant name.', 'automatic categorization'],
      ['Review queue', 'Check a suggested category and look into unusually large purchases before accepting a change.'],
      ['Transfer matching', 'Pair the two sides of a transfer so a card payment doesn’t count as spending twice. Matching never moves money.', 'credit'],
    ],
  },
  {
    key: 'budget', name: 'Budgeting', tools: [
      ['Monthly limits', 'Start with one spending cap or set individual USD limits for groceries, dining and other categories.', 'budget categories planner'],
      ['Tag plans', 'Give a project or trip its own monthly USD limit across categories. A tagged purchase still counts once in the main budget.', 'cap'],
      ['Flexible spending', 'Reserve money for fixed costs and see how much is left to share across flexible categories.'],
      ['Weekly pace', 'Check spending against a seven-day target and see what that pace means for the month.'],
      ['Daily spending room', 'See how much of your flexible budget is left per day through the end of the month.', 'spend today available'],
      ['Irregular expenses', 'Plan ahead for annual renewals, tuition and other costs that skip a month.'],
      ['Rollovers', 'Review how unused room or overspending changes next month’s limits before applying it.', 'carry forward'],
      ['Copy & reset limits', 'Copy missing limits from last month or preview a reset based on three months of spending.', 'history'],
      ['Purchase review', 'Find spending outside your plan and check exactly which purchases and credits count toward a limit.', 'unplanned refunds'],
    ],
  },
  {
    key: 'bills', name: 'Bills & subscriptions', tools: [
      ['Bill calendar', 'Check upcoming and overdue bills, move a due date or skip one payment. Marking a bill paid never sends money.', 'add track pay recurring reminders schedule subscriptions'],
      ['Calendar export', 'Save upcoming bills to a calendar file with reminders for the day before each payment.', 'ics'],
      ['Recurring charges', 'Review possible subscriptions from posted purchases before tracking a renewal.', 'detection'],
      ['Renewal history', 'Compare confirmed charges by month, spot price changes and check for a final charge after cancellation.', 'subscription'],
      ['Subscription cancellation', 'Find provider instructions, draft a request and set a personal calendar follow-up. New staffed requests are paused.', 'cancel guides concierge template'],
      ['Bill negotiation', 'Compare the first-year cost of two offers and prepare your own request. New staffed requests are paused.', 'negotiate'],
      ['Bill request history', 'Check the status of an existing request privately. Confirm any service changes with the provider. New requests are paused.', 'concierge'],
    ],
  },
  {
    key: 'goal', name: 'Saving & planning', tools: [
      ['Savings goals', 'Set a target and a deadline. Compare how much you need each month with your current pace.'],
      ['Contributions', 'Set reminders for deposits and record money you set aside. Undo a mistaken entry. Automated transfers are unavailable.', 'recurring savings automatic'],
      ['Cash forecast', 'Adjust expected paychecks and bills to find the lowest projected balance before payday.', 'outlook cash flow income'],
      ['Scenario comparison', 'Compare two plans side by side to see how a change affects future cash.', 'what if'],
      ['Purchase planner', 'Try a price, timeline and monthly costs to see how much cash would remain.', 'afford buy'],
      ['Debt payoff', 'Compare interest and payoff dates with the snowball and avalanche methods.', 'pay off loan apr credit card'],
    ],
  },
  {
    key: 'report', name: 'Reports & insights', tools: [
      ['Cash flow', 'Follow income into spending and savings, then inspect the entries behind the totals.', 'sankey money going cashflow chart'],
      ['Savings rate', 'See the percentage of net income left after spending, and review the credits counted as income.', 'inflows'],
      ['Spending trends', 'Compare categories and merchants over time, with refunds counted against spending.', 'track tracker tracking money going spent expenses'],
      ['Spending calendar', 'Choose a date to see its purchases and check how the month unfolded.'],
      ['Weekly review', 'Compare the last seven days with the week before and look ahead to the next bills.', 'overview recap summary spending spent'],
      ['Business & rental', 'Select tags for a side business or property to see income, expenses and refunds together.', 'profit loss'],
      ['Saved reports', 'Name a report and reopen it with the same settings and current figures.'],
      ['Ask Mintea', 'Ask a supported question in English and see the transactions behind the answer. Answers are calculated locally.', 'questions'],
      ['Share a report', 'Preview a cash flow image with amounts hidden. Choose whether to reveal figures before sharing.', 'export png'],
    ],
  },
  {
    key: 'investing', name: 'Investments', tools: [
      ['Portfolio allocation', 'See how much of a portfolio sits in each holding.', 'track tracker tracking investments investing stocks assets'],
      ['Position imports', 'Add holdings by hand or import positions with their quantities and prices.', 'track investments stocks'],
      ['Cost basis', 'Record purchase lots to track cost and review gains and losses.', 'tax'],
      ['Performance', 'Separate deposits and withdrawals from the change in an investment’s value.', 'dietz returns'],
      ['Position movers', 'Rank changes between two dates and see how unit prices and quantities affected each holding.'],
      ['Return comparisons', 'Compare time-weighted returns for two eligible accounts over the same dates and currency.', 'benchmark'],
    ],
  },
  {
    key: 'credit', name: 'Credit & protection', tools: [
      ['Score history', 'Record a credit score you already have. Compare and export scores from the same source and model. Mintea does not pull your credit file.', 'check track bureau manual fico vantagescore reporting'],
      ['Card utilization', 'Compare a balance with its credit limit and estimate the payment needed to reach a target. No payment is sent.', 'usage calculator'],
      ['Card reminders', 'Pick a schedule and review a year of card check-ins before saving the dates to your calendar.', 'reminder'],
      ['Report check-ins', 'Record private credit report review dates, export them or make a calendar reminder for your next review.'],
      ['Free credit reports', 'Find the official US site to request your report directly. Mintea does not pull your credit file.', 'annualcreditreport equifax experian transunion'],
      ['Credit protection', 'Find official US links to dispute an error, freeze a credit file or set a fraud alert.', 'equifax experian transunion identity theft report'],
    ],
  },
  {
    key: 'privacy', name: 'Privacy & settings', tools: [
      ['Home layout', 'Reorder cards or hide balances, names and charts on Overview. Choose a light, dark or system appearance.', 'dashboard customize theme mode screen privacy mask'],
      ['App search', 'Find a page, a task or a transaction from Overview. On the web, open search with Command K or Ctrl K.', 'shortcuts keyboard global'],
      ['Reporting time zone', 'Set the time zone your household uses to decide when one reporting day ends and the next begins.', 'timezone calendar'],
      ['Mobile widgets', 'Open a shortcut from your home screen without displaying a balance or a purchase.', 'android ios iphone'],
      ['Family access', 'Review who can see accounts, make a shared account private or leave a household. New sharing is paused.', 'invite joint partner permissions'],
      ['Profile & region', 'Edit your display name, review your signup region or withdraw your declaration after a move.', 'personal information correction location residence address'],
      ['Household plan', 'Use Mintea Free without a trial or payment card. Try the demo without signing up. New accounts and enrollment in the proposed Connect plan are paused.', 'pricing price billing cost registration'],
      ['Alerts', 'Snooze or dismiss in-app notices, review quiet hours and turn off optional emails. Optional email delivery and push alerts are paused.', 'notifications unsubscribe preferences stop'],
      ['Sign-in protection', 'Choose two-factor sign-in with an authenticator. Add a backup authenticator before removing the old one.', 'protect account security mfa 2fa authentication 2 step verification lost'],
      ['Device app lock', 'Require a passcode or biometrics when you return to Mintea on a supported phone or tablet. This setting only applies to that device.', 'face id touch fingerprint pin security'],
      ['Sign-in & recovery', 'Use the same sign-in method as before. To reset your Mintea password, open the newest link on the device or in the browser that requested it. Complete two-factor sign-in if you enabled it.', 'forgot forgotten change password login'],
      ['Sign-in email', 'For eligible email-only accounts, confirm a change through both your current and new inboxes.', 'address'],
      ['Session controls', 'In Profile, choose Sign out or Switch account. On the web, this also signs you out of other tabs at the same Mintea address.', 'log out logout switch users signout here'],
      ['Sign out other devices', 'In Settings → Access, choose Sign out other devices to stop those sessions from renewing. They may still work until their current access expires. You can then sign out here too.', 'everywhere lost stolen phone remote remotely signout log out logout log off logoff'],
      ['Data exports', 'Download filtered transactions as CSV or request a JSON archive of your data.', 'activity backup'],
      ['Account deletion', 'Review what gets removed and how to request deletion if you’ve lost access.', 'close delete data erase rights'],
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
  const phrase = tokens(value).join(' ').replace(signInAction, 'login');
  if (!phrase) return [];
  return phrase.split(' ').map(term => term.length > 4 && term.endsWith('s') ? term.slice(0, -1) : term);
}

const conversational = new Set(['a', 'an', 'the', 'my', 'to', 'can', 'how', 'do', 'i', 'me', 'please', 'of', 'with']);
const filler = new Set([...conversational, 'does', 'and', 'get', 'where',
  'for', 'from', 'is', 'on', 'what', 'find', 'show', 'you', 'support', 'in',
  'all', 'see', 'it', 'much', 'which', 'about', 'are', 'button', 'will', 'should', 'this']);
const indexedTools = new Map(featureGuide.flatMap(group =>
  group.tools.map(tool => [tool, words(tool.join(' '))] as const)));

function requestPhrase(raw: string[]) {
  // Retain “all” and “this” when identifying which device to sign out.
  return raw.filter(word => !conversational.has(word)).join(' ')
    .replace(/^where (?:is )?/, '').replace(/ button$/, '');
}

// Device and product names can appear on either side of the action.
// A phone alone doesn't mean the reader wants to end another login.
const appContext = new Set([
  ...filler, 'mintea', 'account', 'app', 'application', 'website', 'web', 'browser', 'site',
  'phone', 'mobile', 'iphone', 'ipad', 'android', 'ios', 'device', 'tablet', 'computer', 'desktop', 'laptop',
  'work', 'personal', 'shared', 'new', 'same', 'current', 'again', 'screen', 'page', 'here', 'using', 'via',
  'help', 'want', 'need', 'trouble', 'cant', 'cannot', 'unable', 'why', 'if',
]);
const signInContext = new Set([...appContext, 'existing', 'another', 'different', 'other', 'second', 'old', 'password', 'use']);
const otherIdentity = /\b(?:as someone else|(?:as )?(?:another|different|other|second) (?:mintea )?(?:account|user|profile))\b/;
const secondFactor = /\b(?:(?:two|2) (?:factor|step)|2fa|mfa|authenticator)(?: authentication| verification| app)?(?: code)?\b/;
const signOutContext = new Set([...appContext, 'too', 'only', 'just', 'while', 'offline', 'profile', 'session', 'tab', 'one', 'except', 'but', 'any']);
const signOutAction = /\b(?:sign(?:ing)? ?out|log(?:ging)? ?(?:out|off))\b/;
const browserView = /\b(?:(?:all|every|other|another|different) )?(?:open )?(?:web )?(?:(?:browser|chrome|safari|firefox|edge) )?(?:tabs?|windows?)\b/g;
const remoteDevice = /\b(?:another|different|other|old|all|every|lost|stolen) (?:(?:mintea|active|android|work|mobile|personal|web) )?(?:device|session|phone|iphone|ipad|browser|computer|desktop|laptop|tablet)s?\b/g;
const switchAction = /\bswitch(?:ing)? (?:(?:another|different|other|second) )?(?:mintea )?(?:accounts?|users?|profiles?)\b/;

function sessionTool(phrase: string) {
  const scope = sessionSearch(phrase);
  if (scope === 'other-sessions') return 'Sign out other devices';
  if (scope === 'session') return 'Session controls';
  if (signOutAction.test(phrase)) {
    // Tabs and windows share a login in the same browser profile. Keep
    // separate device qualifiers, as in “all windows on my old phone”.
    const target = phrase.replace(signOutAction, ' ')
      .replace(/\bwindows (?=computer|desktop|laptop|tablet|phone)/g, '')
      .replace(browserView, 'tab');
    const context = target.replace(remoteDevice, ' ').replace(/\b(?:lost|stolen|remote(?:ly)?|everywhere)\b/g, ' ');
    // Even “everywhere” must not suggest ending a different service's sessions.
    if (!tokens(context).every(term => signOutContext.has(term))) return;
    return context === target ? 'Session controls' : 'Sign out other devices';
  }
  if (switchAction.test(phrase) && tokens(phrase.replace(switchAction, ' ')).every(term => appContext.has(term))) return 'Session controls';
}

// An explicit change of identity should open the account picker instructions.
// Only consume a provider in the method, never in “sign in to Google”.
const signInMethod = /\b(?:with|using|use|via|through|by|as) (?:(?:my|your|an?|the) )?(?:(another|other|different|second) )?(?:(?:existing|new|current|work|personal) )?(?:google(?: account| authenticator)?|apple(?: account| id)?|(?:mintea )?e ?mail(?: address)?)\b/g;

function signInTool(original: string) {
  if (!signInAction.test(original)) return;
  // Read the method before dropping “with” and “to”. In “sign in to
  // Google with email”, Google is the destination and must stay in the
  // context. “Google sign-in” and “sign in with Google” name a method.
  const target = original
    .replace(signInMethod, (method, alternate: string | undefined) => {
      if (method.endsWith(' authenticator')) return 'authenticator';
      return alternate ? 'another account' : ' ';
    })
    .replace(/\b(?:e ?mail(?: address)? and (?:my )?password|password and (?:my )?e ?mail(?: address)?)\b/g, 'password')
    .replace(/\b(?:google|apple|e ?mail(?: address)?) (?=(?:log|sign) ?in\b)/g, '');
  const phrase = requestPhrase(tokens(target));
  // Check the remaining words before choosing a Mintea sign-in guide.
  // A bank or another service can also ask for a different account or 2FA.
  const context = phrase.replace(signInAction, ' ').replace(otherIdentity, ' ').replace(secondFactor, ' ');
  if (!tokens(context).every(term => signInContext.has(term))) return;
  if (otherIdentity.test(phrase)) return 'Session controls';
  if (secondFactor.test(phrase)) return 'Sign-in protection';
  return 'Sign-in & recovery';
}

// Use the same complete questions as Help and workspace search. Keep the
// public result a description with a fixed link, even for a named merchant.
function requestedTool(query: string) {
  const raw = tokens(query);
  const original = raw.join(' ');
  // “Sign in to my email” asks about an inbox. Stop here so keyword
  // matching cannot drop “to” and suggest the address-change guide.
  if (/\b(?:log(?:ging)?|sign(?:ing)?)(?: me)?(?: back)? ?in ?to (?:my |your |an? |the )?e ?mail\b/.test(original)) return null;
  const phrase = requestPhrase(raw);
  const access = sessionTool(phrase) ?? signInTool(original);
  if (access) return access;
  if (['signup', 'sign up', 'register', 'create account', 'create mintea account'].includes(phrase)) return 'Household plan';
  if (['get started', 'getting started', 'start'].includes(phrase)) return 'Manual accounts';
  const service = serviceSearch(raw.join(' '));
  if (!service) return;
  // An article can cover several tools. Distinguish recording a review
  // date from finding a score, and importing a file from later reminders.
  if (service.topic === 'credit-score') return raw.includes('review') ? 'Report check-ins' : 'Score history';
  if (service.topic === 'import') return 'Statement imports';
  return Object.keys(featureTopics).find(name => featureTopics[name] === '/help?topic=' + service.topic);
}

const supportTerms = new Set(words(
  'contact support help customer service center centre team email us reach mintea ' +
  'need technical talk someone human phone number address your',
));

// Keep general contact requests out of the descriptions of specific tasks.
// “Do you support CSV?” still searches the directory for CSV.
export function asksForSupport(query: string) {
  const terms = words(query);
  return terms.some(term => term === 'help' || term === 'contact' || term === 'support' || term === 'service')
    && terms.every(term => filler.has(term) || supportTerms.has(term));
}

export function matchingFeatures(query: string) {
  if (!query.trim()) return featureGuide;
  if (asksForSupport(query)) return [];
  const requested = requestedTool(query);
  if (requested === null) return [];
  if (requested) {
    const group = featureGuide.find(group => group.tools.some(([name]) => name === requested));
    if (group) return [{ ...group, tools: group.tools.filter(([name]) => name === requested) }];
  }
  const queryWords = words(query);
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
        return terms.every(term => fields.some(word => word.startsWith(term)));
      }),
    };
  }).filter(group => group.tools.length);
  // Prefer complete words. For instance, "free" shouldn't also match "freeze".
  const exact = search('exact');
  if (exact.length) return exact;
  const partial = search('prefix');
  return partial.length ? partial : search('group');
}
