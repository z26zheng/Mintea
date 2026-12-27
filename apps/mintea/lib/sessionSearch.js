// @ts-check

const localDevice = /^(?:here(?: too)?|mintea|this (?:browser|computer|device|phone|session|tablet))$/;
const tabs = /^(?:all (?:browser )?tabs|every (?:browser )?tab)(?: (?:in|on) this browser)?$/;
const anotherDevice = /^(?:(?:all (?:browser )?tabs|every (?:browser )?tab) (?:in |on |from )?)?(?:another|different|old|other) (?:browsers?|computers?|devices?|phones?|sessions?|tablets?)$/;
const allDevices = /^(?:everywhere|(?:all|every) (?:devices?|sessions?))(?: except (?:here|this (?:browser|computer|device|phone|session|tablet)))?$/;

/**
 * Recognize a complete sign-out request with an explicit scope before
 * individual words such as “browser” can match the wrong sign-in.
 * @param {string} phrase Lowercase words with conversational filler removed.
 * @returns {'session' | 'other-sessions' | undefined}
 */
function sessionSearch(phrase) {
  const request = /^(?:sign ?out|log ?out|log ?off) (.+)$/.exec(phrase);
  if (!request) return undefined;
  const scope = request[1].replace(/^(?:(?:in|on|from|only|just) )+/, '').replace(/ only$/, '');
  if (anotherDevice.test(scope) || allDevices.test(scope)) return 'other-sessions';
  if (localDevice.test(scope) || tabs.test(scope)) return 'session';
  return undefined;
}

exports.sessionSearch = sessionSearch;
