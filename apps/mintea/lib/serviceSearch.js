// @ts-check

// Help and workspace search use different ranking rules. Recognize complete
// requests first so related terms cannot outweigh the requested action.
const filler = new Set(['a', 'an', 'can', 'do', 'how', 'i', 'me', 'my', 'of', 'on', 'please', 'the', 'to']);
const score = { topic: 'credit-score', command: 'credit-score-guide' };
const report = { topic: 'free-credit-reports', command: 'public-credit-report' };
const journal = { topic: 'credit-score', command: 'credit' };
const protection = { topic: 'credit-protection', command: 'credit' };
const charge = { topic: 'wrong-charge', command: 'dispute-charge' };
const billHistory = { topic: 'bill-request-status', command: 'bill-requests' };
const cancelSubscription = { topic: 'subscriptions', command: 'bill-cancellation' };
const negotiateBill = { topic: 'negotiate-bills', command: 'bill-negotiation' };

/** @param {string} text Lowercase words separated by single spaces. */
function serviceSearch(text) {
  const phrase = text.split(' ').filter((word) => !filler.has(word)).join(' ');
  if (/^(?:(?:add|edit|log|record) )?(?:(?:credit )?report )?review dates?$/.test(phrase)) return journal;
  if (/^dispute (?:(?:debit |credit )?card )?(?:charge|payment|transaction)$/.test(phrase) ||
      /^(?:debit |credit )?card (?:(?:charge|payment|transaction) )?dispute$/.test(phrase) ||
      /^dispute (?:charge|payment|transaction) (?:debit |credit )?card$/.test(phrase)) return charge;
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
  const otherSubscriptionTask = /\b(?:and|for|history|notifications?|or|payments?|requests?|reminders?|status|track(?:ing)?)\b/;
  if (subscription && !otherSubscriptionTask.test(subscription[1])) return cancelSubscription;
  if (/^(?:negotiate|lower|reduce) (?:(?:broadband|cable|cell(?: phone)?|electric(?:ity)?|gas|internet|mobile|phone|streaming|utility|water) )?bills?$/.test(phrase)) {
    return negotiateBill;
  }

  // An unqualified score or model name stays in the private journal. Require
  // an explicit lookup or pricing question before directing someone to Help.
  const lookup = phrase.replace(/^(?:where )?(?:check|find|get|see|show|view|where is|what is|what s|whats) /, '');
  const subject = lookup.replace(/ without (?:credit card|paying(?: fees?)?)$/, '').replace(/^free | for free$/g, '');
  if (subject !== phrase && /^(?:credit scores?|(?:fico|current credit) score|vantage ?score)$/.test(subject)) return score;
  const reportSubject = lookup.replace(/^(?:where )?(?:review|request|download) /, '')
    .replace(/^(?:free )?copy /, '').replace(/^free | for free$/g, '');
  if (reportSubject !== phrase && /^credit reports?$/.test(reportSubject)) return report;
  return undefined;
}

exports.serviceSearch = serviceSearch;
