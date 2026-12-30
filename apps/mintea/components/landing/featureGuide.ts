import type { SampleStory } from '../../lib/sample';

export type FeatureKey = SampleStory | 'investing' | 'credit' | 'privacy';
type Tool = readonly [name: string, description: string, aliases?: string];
type Group = { key: FeatureKey; name: string; tools: readonly Tool[] };

// Each description should stand on its own in a filtered result. In particular,
// searching for a paused service should still explain what is available.
export const featureGuide: readonly Group[] = [
  {
    key: 'accounts', name: 'Accounts & net worth', tools: [
      ['Manual accounts', 'Track checking, cash, savings, retirement accounts, credit cards and loans without a bank login.', 'manual balance mortgage'],
      ['Balance history', 'See how individual accounts changed your net worth between two dates.', 'assets liabilities chart'],
      ['Multiple currencies', 'Review balances by currency or check exchange rates and dates before combining them.', 'foreign usd cad fx'],
      ['Real estate', 'Record your own property values and update them when you have a new estimate.', 'home house'],
      ['Reconciliation', 'Compare a statement with posted activity and review possible duplicate accounts.'],
      ['Bank connections', 'Review sync status or disconnect a bank. New links, repairs and SimpleFIN imports are paused.', 'plaid linking institutions'],
    ],
  },
  {
    key: 'activity', name: 'Transactions & imports', tools: [
      ['Manual entries', 'Record income, purchases, refunds and transfers. Correct the account or undo an eligible removal.'],
      ['Statement imports', 'Preview CSV, OFX, QFX, QBO and CAMT.053 files, including transaction CSVs from Monarch Money and Rocket Money. Check pending entries and duplicates before saving.', 'apple card quickbooks rocketmoney migration mint csv switching'],
      ['Activity search', 'Combine words, amounts and filters to find a purchase or refund. Save a search to use again.', 'transactions merchant'],
      ['Splits & receipts', 'Divide a purchase across categories or type prices from a receipt. Existing receipts remain available. New uploads and scanning are paused.', 'ocr pdf'],
      ['Categories & tags', 'Organize categories into groups, add memos and tag purchases across accounts.', 'notes labels rename'],
      ['Transaction rules', 'Match a merchant or description to a category, tag or cleaner merchant name.', 'automatic categorization'],
      ['Review queue', 'Check a suggested category and look into unusually large purchases before accepting a change.'],
      ['Transfer matching', 'Pair the two sides of a transfer so a card payment doesn’t count as spending twice.', 'credit'],
    ],
  },
  {
    key: 'budget', name: 'Budgeting', tools: [
      ['Monthly limits', 'Start with one spending cap or set individual limits for groceries, dining and other categories.', 'budget categories'],
      ['Flexible spending', 'Reserve money for fixed costs and see how much is left to share across flexible categories.'],
      ['Weekly pace', 'Check spending against a seven-day target and see what that pace means for the month.'],
      ['Daily spending room', 'See how much of your flexible budget is left per day through the end of the month.'],
      ['Irregular expenses', 'Plan ahead for annual renewals, tuition and other costs that skip a month.'],
      ['Rollovers', 'Review how unused room or overspending changes next month’s limits before applying it.', 'carry forward'],
      ['Copy & reset limits', 'Copy missing limits from last month or preview a reset based on three months of spending.', 'history'],
      ['Purchase review', 'Find spending outside your plan and check exactly which purchases and credits count toward a limit.', 'unplanned refunds'],
    ],
  },
  {
    key: 'bills', name: 'Bills & subscriptions', tools: [
      ['Bill calendar', 'Check upcoming and overdue bills, move a due date or skip one payment. Marking a bill paid never sends money.', 'recurring reminders schedule'],
      ['Calendar export', 'Save upcoming bills to a calendar file with reminders for the day before each payment.', 'ics'],
      ['Recurring charges', 'Review possible subscriptions from posted purchases before tracking a renewal.', 'detection'],
      ['Renewal history', 'Compare confirmed charges by month, spot price changes and check for a final charge after cancellation.'],
      ['Cancellation guides', 'Find provider instructions, draft a request and set a personal calendar follow-up. New staffed requests are paused.', 'cancel concierge template'],
      ['Bill negotiation', 'Compare the first-year cost of two offers and prepare your own request. New staffed requests are paused.', 'negotiate'],
    ],
  },
  {
    key: 'goal', name: 'Saving & planning', tools: [
      ['Savings goals', 'Set a target and a deadline. Compare how much you need each month with your current pace.'],
      ['Contributions', 'Schedule deposits, check for duplicates and undo a mistaken entry. Recording a contribution moves no money. Automated transfers are unavailable.', 'recurring savings'],
      ['Cash forecast', 'Adjust expected paychecks and bills to find the lowest projected balance before payday.', 'outlook cash flow income'],
      ['Scenario comparison', 'Compare two plans side by side to see how a change affects future cash.', 'what if'],
      ['Purchase planner', 'Try a price, timeline and monthly costs to see how much cash would remain.', 'afford'],
      ['Debt payoff', 'Compare interest and payoff dates with the snowball and avalanche methods.', 'loan apr credit card'],
    ],
  },
  {
    key: 'report', name: 'Reports & insights', tools: [
      ['Cash flow', 'Follow income into spending and savings, then inspect the entries behind the totals.', 'sankey'],
      ['Spending trends', 'Compare categories and merchants over time, with refunds counted against spending.'],
      ['Spending calendar', 'Choose a date to see its purchases and check how the month unfolded.'],
      ['Weekly review', 'Compare the last seven days with the week before and look ahead to the next bills.', 'overview recap summary'],
      ['Business & rental', 'Select tags for a side business or property to see income, expenses and refunds together.', 'profit loss'],
      ['Saved reports', 'Name a report and reopen it with the same settings and current figures.'],
      ['Ask Mintea', 'Ask a supported question in English and see the transactions behind the answer. Answers are calculated locally.', 'questions'],
      ['Share a report', 'Preview a cash flow image with amounts hidden. Choose whether to reveal figures before sharing.', 'export png'],
    ],
  },
  {
    key: 'investing', name: 'Investments', tools: [
      ['Portfolio allocation', 'See how much of a portfolio sits in each holding.', 'investing stocks assets'],
      ['Position imports', 'Add holdings by hand or import positions with their quantities and prices.'],
      ['Cost basis', 'Record purchase lots to track cost and review gains and losses.', 'tax'],
      ['Performance', 'Separate deposits and withdrawals from the change in an investment’s value.', 'dietz returns'],
      ['Position movers', 'Rank changes between two dates and see how unit prices and quantities affected each holding.'],
      ['Return comparisons', 'Compare time-weighted returns for two eligible accounts over the same dates and currency.', 'benchmark'],
    ],
  },
  {
    key: 'credit', name: 'Credit & protection', tools: [
      ['Score history', 'Record a credit score you already have. Compare dates from the same source and model. Mintea does not pull your credit file.', 'bureau manual fico'],
      ['Card utilization', 'Compare a dated card balance with its credit limit to see the share in use.', 'usage'],
      ['Report check-ins', 'Keep private notes on when you last reviewed a credit report and when to check again.', 'reminder'],
      ['Official resources', 'Find official US links to request a credit report, dispute an error, freeze a file or set a fraud alert.', 'equifax experian transunion'],
    ],
  },
  {
    key: 'privacy', name: 'Privacy & settings', tools: [
      ['Home layout', 'Find a task with Overview search, reorder cards, hide balances and choose a light, dark or system appearance.', 'dashboard customize theme mode'],
      ['Mobile widgets', 'Open a shortcut from your home screen without displaying a balance or a purchase.', 'android ios iphone'],
      ['Family access', 'Review who can see accounts, make a shared account private or leave a household. New sharing is paused.', 'invite partner permissions'],
      ['Alerts', 'Snooze or dismiss in-app notices, review quiet hours and stop optional emails. New email and push alerts are paused.', 'notifications unsubscribe preferences'],
      ['Sign-in protection', 'Use an authenticator for two-factor sign-in and set up app lock on supported devices.', 'mfa 2fa biometric'],
      ['Session controls', 'Switch accounts, sign out here or stop other devices from renewing their sessions.', 'log out logout switch users'],
      ['Data exports', 'Download filtered activity as CSV or request a JSON archive of your data.', 'backup'],
      ['Account deletion', 'Review what gets removed and how to request deletion if you’ve lost access.', 'delete rights'],
    ],
  },
];

export const featureCount = featureGuide.reduce((total, group) => total + group.tools.length, 0);

// Only link a tool when a public guide explains it directly. Neither a search
// term nor any data entered into a sample can become part of the destination.
export const featureTopics: Readonly<Partial<Record<string, `/${'help' | 'privacy'}?topic=${string}`>>> = {
  'Manual accounts': '/help?topic=manual',
  'Balance history': '/help?topic=worth',
  'Bank connections': '/help?topic=bank',
  'Statement imports': '/help?topic=import',
  'Activity search': '/help?topic=find-purchase',
  'Splits & receipts': '/help?topic=receipt-prices',
  'Categories & tags': '/help?topic=organize-purchase',
  'Transaction rules': '/help?topic=manual-rules',
  'Transfer matching': '/help?topic=transfer',
  'Monthly limits': '/help?topic=budget',
  'Purchase review': '/help?topic=totals',
  'Cancellation guides': '/help?topic=subscriptions',
  'Bill negotiation': '/help?topic=negotiate-bills',
  'Savings goals': '/help?topic=goals',
  'Cash forecast': '/help?topic=forecast',
  'Debt payoff': '/help?topic=debt',
  'Performance': '/help?topic=holdings',
  'Score history': '/help?topic=credit-score',
  'Card utilization': '/help?topic=card-check-ins',
  'Report check-ins': '/help?topic=free-credit-reports',
  'Official resources': '/help?topic=credit-protection',
  'Home layout': '/privacy?topic=screen',
  'Family access': '/privacy?topic=family',
  'Alerts': '/help?topic=alert-email',
  'Sign-in protection': '/help?topic=authenticator',
  'Session controls': '/help?topic=session',
  'Data exports': '/privacy?topic=export',
  'Account deletion': '/privacy?topic=delete',
};

function words(value: string) {
  return value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

export function matchingFeatures(query: string) {
  if (!query.trim()) return featureGuide;
  const terms = words(query)
    .filter(term => !['a', 'the', 'my', 'to', 'can', 'how', 'do', 'i', 'and', 'get', 'where'].includes(term))
    .map(term => term.length > 4 && term.endsWith('s') ? term.slice(0, -1) : term);
  if (!terms.length) return [];
  return featureGuide.map(group => ({
    ...group,
    tools: group.tools.filter(tool => {
      const text = words([group.name, ...tool].join(' '));
      return terms.every(term => text.some(word => word.startsWith(term)));
    }),
  })).filter(group => group.tools.length);
}
