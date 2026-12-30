// Pure module shared with @mintea/core. Keep free of server dependencies.
// Keep the alphabets and whole-group rule in sync with
// mintea_statement_guard.contains_card. Unicode 17 decimal zeroes (except
// ASCII), pinned so Hermes, browsers and PostgreSQL agree across versions.
const zeroes = [
  0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6,
  0xd66, 0xde6, 0xe50, 0xed0, 0xf20, 0x1040, 0x1090, 0x17e0, 0x1810, 0x1946,
  0x19d0, 0x1a80, 0x1a90, 0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900,
  0xa9d0, 0xa9f0, 0xaa50, 0xabf0, 0xff10, 0x104a0, 0x10d30, 0x10d40, 0x11066,
  0x110f0, 0x11136, 0x111d0, 0x112f0, 0x11450, 0x114d0, 0x11650, 0x116c0, 0x116d0,
  0x116da, 0x11730, 0x118e0, 0x11950, 0x11bf0, 0x11c50, 0x11d50, 0x11da0, 0x11de0,
  0x11f50, 0x16130, 0x16a60, 0x16ac0, 0x16b50, 0x16d70, 0x1ccf0, 0x1d7ce, 0x1d7d8,
  0x1d7e2, 0x1d7ec, 0x1d7f6, 0x1e140, 0x1e2f0, 0x1e4f0, 0x1e5f1, 0x1e950, 0x1fbf0,
];
const decimal = new Map();
for (const zero of zeroes) {
  for (let i = 0; i < 10; i++) decimal.set(String.fromCodePoint(zero + i), String(i));
}
const separator = /[\u0085\u00a0\u00ad\u058a\u05be\u061c\u1400\u1680\u1806\u180e\u2000-\u2015\u2028-\u202f\u205f\u2060\u2066-\u2069\u2212\u2e17\u2e1a\u2e3a\u2e3b\u2e40\u2e5d\u3000\u301c\u3030\u30a0\ufe31\ufe32\ufe58\ufe63\ufeff\uff0d-\uff0f\u{10d6e}\u{10ead}]/u;

function normalize(text) {
  // One scan position per code point. Unrelated characters, including
  // supplementary letters and emoji, are boundaries. Keep them verbatim
  // in the original label outside any masked portion.
  return text.replace(/[^\x00-\x7f]/gu, ch => decimal.get(ch) ?? (separator.test(ch) ? ' ' : '_'));
}

// Treat separate runs in a memo independently, including for display. An
// order number elsewhere must not join a date to a four-digit suffix.
const numericRun = /[0-9][0-9\x09-\x0d ./-]*/g;
// Only a pair of standalone values. Never strip a date from a longer run
// before checking for a full number alongside it.
const dateLabel = /^(?:(?:19|20)[0-9]{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])|(?:0[1-9]|1[0-2])\/(?:0[1-9]|[12][0-9]|3[01])\/(?:19|20)[0-9]{2}|(?:0[1-9]|[12][0-9]|3[01])\/(?:0[1-9]|1[0-2])\/(?:19|20)[0-9]{2})$/;
const shortLabel = /^[0-9]{1,4}(?:\.[0-9]{2})?$/;
function separateValues(text) {
  if (!/[-/]/.test(text)) return false;
  const pair = /^([0-9][0-9./-]*)[ \t]+([0-9](?:[0-9./-]*[0-9])?)[^0-9]*$/.exec(text);
  if (!pair) return false;
  const [, a, b] = pair;
  return (dateLabel.test(a) && (dateLabel.test(b) || shortLabel.test(b))) ||
    (shortLabel.test(a) && dateLabel.test(b));
}

/** Only for display. Never substitute the returned text in a matching or save request.
 * Keep the same digit and separator map even on older browsers or Hermes.
 * @param {string} text
 * @returns {string}
 */
export function maskPaymentCardLabel(text) {
  if (typeof text !== 'string' || text.length < 12) return text;
  let original;
  let from = 0;
  let result = '';
  for (const match of normalize(text).matchAll(numericRun)) {
    const group = match[0];
    if (!suspectRun(group)) continue;
    original ??= Array.from(text);
    const suffix = group.replace(/[^0-9]/g, '').slice(-4);
    result += original.slice(from, match.index).join('') + '•••• ' + suffix;
    from = match.index + group.lastIndexOf(suffix.slice(-1)) + 1;
  }
  return original ? result + original.slice(from).join('') : text;
}

/**
 * Local minimization heuristic for a likely full card number. Never return
 * matched text. No issuer list or lookup. Check complete groups so nearby
 * dates don't hide a number and long unbroken references aren't sliced up.
 * @param {string} text
 * @returns {boolean}
 */
export function hasPaymentCardNumber(text) {
  if (typeof text !== 'string' || text.length < 12) return false;
  for (const [run] of normalize(text).matchAll(numericRun)) {
    if (suspectRun(run)) return true;
  }
  return false;
}

function suspectRun(run) {
  if (run.length < 12 || separateValues(run)) return false;
  let digits = '';
  let starts = 0;
  let quartets = 0;
  let possibleTwelve = false;
  for (const [group] of run.matchAll(/[0-9]+/g)) {
    // Four groups of four are one reference. A coincidental checksum
    // on its first or last three groups does not make it a second number.
    if (possibleTwelve && group.length !== 4) return true;
    possibleTwelve = false;
    quartets = group.length === 4 ? quartets + 1 : 0;
    if (group.length <= 19) {
      digits = (digits + group).slice(-19);
      // Bit i-1 is set if a whole group starts i digits from the right.
      starts = ((starts << group.length) | (1 << (group.length - 1))) & 0x7ffff;
      if (digits.length >= 12) {
        let sum = 0;
        let repeated = true;
        for (let i = 1; i <= digits.length; i++) {
          const digit = digits.charCodeAt(digits.length - i) - 48;
          if (digit !== digits.charCodeAt(digits.length - 1) - 48) repeated = false;
          // Luhn, with the rightmost check digit left undoubled.
          sum += i % 2 ? digit : digit * 2 - (digit > 4 ? 9 : 0);
          if (i >= 12 && !repeated && (starts & (1 << (i - 1))) && sum % 10 === 0) {
            if (i !== 12 || quartets < 3) return true;
            possibleTwelve = quartets === 3;
          }
        }
      }
    } else {
      digits = '';
      starts = 0;
    }
  }
  return possibleTwelve;
}
