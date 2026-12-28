// @ts-check

// Help and workspace search use different ranking rules. Recognize complete
// requests first so related terms cannot outweigh the requested action.
const filler = new Set(['a', 'an', 'can', 'do', 'how', 'i', 'me', 'my', 'of', 'on', 'please', 'the', 'to']);
const score = { topic: 'credit-score', command: 'credit-score-guide' };
const report = { topic: 'free-credit-reports', command: 'public-credit-report' };
const journal = { topic: 'credit-score', command: 'credit' };
const protection = { topic: 'credit-protection', command: 'credit' };
const bureauDispute = { topic: 'credit-protection', command: 'credit-protection-guide' };
const charge = { topic: 'wrong-charge', command: 'dispute-charge' };
const billHistory = { topic: 'bill-request-status', command: 'bill-requests' };
const cancelSubscription = { topic: 'subscriptions', command: 'bill-cancellation' };
const negotiateBill = { topic: 'negotiate-bills', command: 'bill-negotiation' };
const bankAlternatives = { topic: 'unsupported-bank', command: 'bank-alternatives-guide' };
const simplefin = { topic: 'simplefin', command: 'simplefin-access' };
const pricing = { topic: 'pricing', command: 'household-plan' };
const alertPreferences = { topic: 'alert-email', command: 'alert-preferences' };
const noBank = { topic: 'manual', command: 'no-bank-guide' };
const manualRules = { topic: 'manual-rules', command: 'manual-rules-guide' };
const editRules = { topic: 'manual-rules', command: 'rules' };
const statementImport = { topic: 'import', command: 'import' };
const splitPurchase = { topic: 'split-purchase', command: 'split-purchase-guide' };
const organizePurchase = { topic: 'organize-purchase', command: 'organize-purchase-guide' };
const pricingRequests = new Set([
  'household plan', 'household plans', 'manage household plan', 'connect plan', 'connect subscription', 'mintea connect', 'mintea connect pricing',
  'restore purchase', 'restore mintea purchase', 'restore connect purchase', 'manage connect', 'cancel mintea connect',
  'billing', 'billing plan', 'billing details', 'billing settings', 'manage billing', 'plan and billing',
  'pricing', 'mintea pricing', 'mintea price', 'price mintea', 'cost mintea', 'mintea cost',
  'mintea subscription', 'mintea subscription cost', 'mintea subscription price',
  'mintea free', 'mintea plan', 'mintea membership', 'mintea fees', 'mintea billing', 'mintea renewal',
  'mintea trial', 'is there mintea trial', 'is mintea trial', 'is mintea free trial',
  'does mintea renew', 'does mintea renew automatically', 'am paying for mintea', 'pay for mintea',
  'cancel mintea subscription', 'cancel mintea trial', 'cancel mintea plan', 'cancel mintea membership',
  'end mintea subscription', 'stop mintea subscription', 'manage mintea plan', 'manage mintea billing',
  'manage mintea subscription', 'what is mintea plan', 'whats mintea plan',
  'free plan', 'mintea free plan', 'what is free', 'whats free', 'what is free in mintea', 'whats free in mintea',
  'free tier', 'mintea free tier', 'free features', 'mintea free features', 'free version', 'mintea free version',
  'is there free plan', 'is there free tier', 'is there free version',
  'what is included for free', 'whats included for free', 'what is included in free plan', 'whats included in free plan',
  'is mintea free', 'is mintea free use', 'use mintea for free', 'use mintea without paying',
  'much is mintea', 'much does mintea cost', 'what does mintea cost', 'does mintea cost anything',
  'is mintea free or paid', 'does mintea have free plan', 'does mintea have free tier', 'does mintea charge',
  'need pay use mintea', 'need pay for mintea', 'have pay for mintea', 'have pay use mintea',
  'need credit card', 'need payment card', 'need credit card sign up', 'need payment card sign up',
  'need credit card use mintea', 'need payment card use mintea', 'sign up without credit card', 'sign up without payment card',
]);
const noBankRequests = new Set([
  'no bank connection', 'without bank connection', 'start without bank connection', 'use mintea without bank connection',
  'bank connection required', 'is bank connection required', 'bank sync required', 'is bank sync required',
  'need connect bank', 'have connect bank', 'need connect bank account', 'have connect bank account',
  'need link bank', 'have link bank', 'need link bank account', 'have link bank account',
]);
const manualRulesRequests = new Set([
  'free rules', 'mintea free rules',
  'rules work without bank connection', 'use rules without bank connection', 'use rules without connecting bank',
  'use rules without connecting bank account', 'use rules without linking bank', 'use rules without linking bank account',
  'set up rule without bank connection', 'manual rules work with statement imports',
]);

/** @param {string} text Lowercase words separated by single spaces. */
function serviceSearch(text) {
  const phrase = text.split(' ').filter((word) => !filler.has(word)).join(' ');
  if (pricingRequests.has(phrase.replace(/^what s /, 'whats '))) return pricing;
  if (/^(?:(?:set(?: up)?|manage|change|find|enable|disable|turn(?: off)?) )?(?:alert |notification )?quiet hours(?: schedule| settings| for (?:(?:(?:alert|notification) )?emails?|alerts?|(?:phone |push )?notifications?))?$/.test(phrase) ||
      /^(?:pause|hold|mute|silence|delay|stop) (?:optional )?(?:(?:(?:alert|notification) )?emails?|(?:phone |push )?notifications?|alerts?) (?:at night|overnight|during quiet hours)$/.test(phrase)) return alertPreferences;
  // Leave bare "unsubscribe" and named merchant subscriptions with Bills.
  const mail = phrase.replace(/^(?:stop|disable|turn off|cancel|manage|change|unsubscribe(?: from)?|opt out(?: from)?) /, '')
    .replace(/ and quiet hours$/, '');
  if (/^(?:mintea )?(?:optional )?(?:(?:alert|notification|weekly review|family membership) emails?|email (?:alerts?|notifications?|preferences|settings|reminders?)|alert preferences|family access notices?)$/.test(mail)
      || /^(?:mintea |optional )?emails$/.test(mail)) return alertPreferences;
  if (noBankRequests.has(phrase) ||
      /^(?:(?:use|start)(?: mintea)? |mintea )?without (?:(?:linking|connecting) )?bank(?: account)?$/.test(phrase)) return noBank;
  if (/^(?:import|upload)(?: (?:bank )?(?:csv|files?|statements?|transactions?))? without (?:(?:linking|connecting) )?bank(?: account| connection| sync)?$/.test(phrase)) {
    return statementImport;
  }
  if (/^(?:manage|edit|change|pause|resume|delete) (?:saved |manual (?:account |transaction )?)rules?$/.test(phrase)) return editRules;
  if (manualRulesRequests.has(phrase) || /^(?:(?:free|private) )?manual (?:transaction |account )?rules?$/.test(phrase)) return manualRules;
  if (/^(?:split (?:transactions?|purchases?|expenses?)|(?:add|edit) (?:(?:transaction|purchase|expense) )?split(?:(?: for)? (?:transaction|purchase|expense))?)$/.test(phrase)) return splitPurchase;
  if (/^(?:add|edit|write|change) (?:(?:purchase|transaction) )?(?:notes?|memos?|tags?)(?:(?: for| in)? (?:purchase|transaction))?$/.test(phrase) ||
      phrase === 'add memo tag or category' || phrase === 'add memo or tag') return organizePurchase;
  if (/^(?:add|create|make) (?:new |custom )?categor(?:y|ies)$/.test(phrase)) return { topic: 'organize-purchase', command: 'categories' };
  const bankRequest = phrase.replace(/^(?:what (?:is|are)|is there|are there|use|find) /, '');
  if (/^(?:plaid alternatives?|alternatives? plaid|(?:other|another|alternate|alternative|second) bank (?:providers?|connectors?|connection (?:methods?|options?)))$/.test(bankRequest) ||
      /^(?:connect|link) (?:bank(?: account)?|account) without plaid$/.test(phrase)) return bankAlternatives;
  if (/^(?:open|check|manage) simple ?fin(?: bridge)?(?: access| availability| connection)?$/.test(phrase)) return simplefin;
  if (/^(?:(?:add|edit|log|record) )?(?:(?:credit )?report )?review dates?$/.test(phrase)) return journal;
  if (/^dispute (?:(?:debit |credit )?card )?(?:charge|payment|transaction)$/.test(phrase) ||
      /^(?:debit |credit )?card (?:(?:charge|payment|transaction) )?dispute$/.test(phrase) ||
      /^dispute (?:charge|payment|transaction) (?:debit |credit )?card$/.test(phrase)) return charge;
  if (/^dispute (?:(?:errors?|(?:credit )?reports?(?: errors?)?) )?(?:with )?(?:equifax|experian|transunion)(?: (?:credit )?reports?(?: errors?)?)?$/.test(phrase) ||
      /^(?:equifax|experian|transunion)(?: (?:credit )?reports?)? disputes?$/.test(phrase)) return bureauDispute;
  if (/^dispute (?:errors? )?credit reports?(?: errors?)?$/.test(phrase) ||
      /^(?:credit )?fraud alerts?$/.test(phrase) ||
      /^(?:freeze|unfreeze) credit(?: report)?$/.test(phrase) ||
      /^(?:credit|experian|equifax|transunion) (?:freeze|unfreeze)$/.test(phrase)) return protection;

  const request = phrase.replace(/^check /, '').replace(/^(?:what is |what s |whats )?status /, '');
  if (/^(?:bill|(?:subscription )?cancellation|(?:bill )?negotiation|cancel subscription) (?:requests?(?: status| history)?|status|history)$/.test(request)) {
    return billHistory;
  }

  // A provider name can appear before "subscription". Keep the destination
  // generic and leave requests about tracking, reminders or history alone.
  const subscription = /^(?:help )?(?:cancel|stop|end) ((?:[a-z][a-z0-9]* ){0,4})subscriptions?$/.exec(phrase);
  const otherSubscriptionTask = /\b(?:and|emails?|for|history|notifications?|or|payments?|requests?|reminders?|status|track(?:ing)?)\b/;
  if (subscription && !otherSubscriptionTask.test(subscription[1])) return cancelSubscription;
  if (/^(?:negotiate|lower|reduce) (?:(?:broadband|cable|cell(?: phone)?|electric(?:ity)?|gas|internet|mobile|phone|streaming|utility|water) )?bills?$/.test(phrase)) {
    return negotiateBill;
  }

  // An unqualified score or model name stays in the private journal. A
  // lookup, freshness, or pricing request asks where to obtain a score.
  const lookup = phrase.replace(/^(?:where )?(?:check|find|get|request|see|show|view|where is|what is|what s|whats) /, '');
  if (/^(?:latest )?saved (?:credit )?scores?$/.test(lookup)) return journal;
  const subject = lookup.replace(/ without (?:credit card|paying(?: fees?)?)$/, '').replace(/^free | for free$/g, '');
  const wantsCurrentScore = /^(?:current|latest) credit scores?$/.test(subject);
  if (wantsCurrentScore || (subject !== phrase && /^(?:credit scores?|fico score|vantage ?score)$/.test(subject))) return score;
  const reportSubject = lookup.replace(/^(?:where )?(?:review|request|download) /, '')
    .replace(/^(?:free )?copy /, '').replace(/^free | for free$/g, '');
  if (reportSubject !== phrase && /^(?:(?:us|u s) )?credit reports?$/.test(reportSubject)) return report;
  return undefined;
}

exports.serviceSearch = serviceSearch;
