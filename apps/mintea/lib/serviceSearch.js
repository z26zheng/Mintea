// @ts-check

// Help and workspace search use different ranking rules. Recognize these
// complete questions before ranking terms, so a mention of "score" inside
// report instructions cannot outweigh a request for a score (or vice versa).
const filler = new Set(['a', 'an', 'can', 'do', 'how', 'i', 'me', 'my', 'of', 'on', 'please', 'the', 'to']);
const score = { topic: 'credit-score', command: 'credit-score-guide' };
const report = { topic: 'free-credit-reports', command: 'public-credit-report' };
const journal = { topic: 'credit-score', command: 'credit' };
const protection = { topic: 'credit-protection', command: 'credit' };
const charge = { topic: 'wrong-charge', command: 'dispute-charge' };
const billHistory = { topic: 'bill-request-status', command: 'bill-requests' };

/** @param {string} text Lowercase words separated by single spaces. */
function serviceSearch(text) {
  const phrase = text.split(' ').filter((word) => !filler.has(word)).join(' ');
  if (/^(?:(?:add|edit|log|record) )?(?:(?:credit )?report )?review dates?$/.test(phrase)) return journal;
  if (/^dispute (?:(?:debit |credit )?card )?(?:charge|payment|transaction)$/.test(phrase)) return charge;
  if (/^dispute (?:errors? )?credit reports?(?: errors?)?$/.test(phrase) ||
      /^(?:credit )?fraud alerts?$/.test(phrase) ||
      /^(?:freeze|unfreeze) credit(?: report)?$/.test(phrase) ||
      /^(?:credit|experian|equifax|transunion) (?:freeze|unfreeze)$/.test(phrase)) return protection;

  const request = phrase.replace(/^(?:check |(?:what is )?status )/, '');
  if (/^(?:bill|(?:subscription )?cancellation|(?:bill )?negotiation|cancel subscription) (?:requests?(?: status| history)?|status|history)$/.test(request)) {
    return billHistory;
  }

  // An unqualified score or model name stays in the private journal. Require
  // an explicit lookup or "free" before directing someone to public Help.
  const lookup = phrase.replace(/^(?:where )?(?:check|find|get|see|show|view|where is|what is) /, '');
  const subject = lookup.replace(/^free | for free$/g, '');
  if (subject !== phrase && /^(?:credit scores?|(?:fico|current credit) score|vantage ?score)$/.test(subject)) return score;
  const reportSubject = lookup.replace(/^(?:where )?(?:review|request|download) /, '')
    .replace(/^(?:free )?copy /, '').replace(/^free | for free$/g, '');
  if (reportSubject !== phrase && /^credit reports?$/.test(reportSubject)) return report;
  return undefined;
}

exports.serviceSearch = serviceSearch;
