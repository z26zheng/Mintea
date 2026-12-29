/**
 * JSON.parse has already verified syntax. Scan the original keys because
 * parsing discards earlier values when an object repeats a key.
 * @param {string} text
 */
export function hasDuplicateFinicityFields(text) {
  /** @type {(Set<string> | null)[]} */
  const containers = [];
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === '{') containers.push(new Set());
    if (character === '[') containers.push(null);
    if (character === '}' || character === ']') containers.pop();
    if (character !== '"') continue;

    const start = index++;
    for (; index < text.length && text[index] !== '"'; index++) {
      if (text[index] === '\\') index++;
    }
    const end = index + 1;
    let next = end;
    while (/[\t\n\r ]/.test(text[next] ?? '')) next++;
    if (text[next] !== ':') continue;

    const key = JSON.parse(text.slice(start, end));
    const keys = containers.at(-1);
    if (keys?.has(key)) return true;
    keys?.add(key);
  }
  return false;
}
