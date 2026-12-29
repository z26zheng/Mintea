/** Calendar-only planning, independent of any optional payment feature. */
export const cardIntervals = [1, 3, 6, 12] as const;
export type CardInterval = typeof cardIntervals[number];

export const cardCadence = (months: CardInterval) =>
  months === 1 ? 'Monthly' : months === 12 ? 'Yearly' : `Every ${months} months`;

export function isCardInterval(value: unknown): value is CardInterval {
  return cardIntervals.some(months => months === value);
}

export function isCardDay(value: unknown): value is string {
  return typeof value === 'string' && /^(?:20|21)\d\d-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

/** Last first date whose full year of exported check-ins fits in the supported calendar. */
export function latestCardReminderDay(months: CardInterval) {
  // The final check-in is 12 minus one interval months after the first.
  return new Date(Date.UTC(2199, months, 0)).toISOString().slice(0, 10);
}

/** First occurrence at or after a calendar day. Always use the original day, even after February. */
export function cardCycle(anchor: string, months: CardInterval, onOrAfter: string) {
  if (!isCardDay(anchor) || !isCardDay(onOrAfter) || !isCardInterval(months)) {
    throw new RangeError('Check the card schedule dates.');
  }
  if (onOrAfter <= anchor) return anchor;
  const month = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
  const start = month(anchor);
  const original = Number(anchor.slice(8));
  const occurrence = (index: number) => {
    const year = Math.floor(index / 12);
    const last = new Date(Date.UTC(year, index % 12 + 1, 0));
    last.setUTCDate(Math.min(original, last.getUTCDate()));
    return last.toISOString().slice(0, 10);
  };
  const at = start + months * Math.ceil((month(onOrAfter) - start) / months);
  const candidate = occurrence(at);
  return candidate >= onOrAfter ? candidate : occurrence(at + months);
}

/** One year of private calendar reminders. No method, payment account, or active schedule is needed. */
export function cardReminderDays(first: string, months: CardInterval, today: string) {
  if (!isCardDay(first) || !isCardDay(today) || first <= today || !isCardInterval(months)) return [];
  const days = [first];
  while (days.length < 12 / months) {
    const next = new Date(days[days.length - 1]!);
    next.setUTCDate(next.getUTCDate() + 1);
    const tomorrow = next.toISOString().slice(0, 10);
    if (!isCardDay(tomorrow)) return [];
    const due = cardCycle(first, months, tomorrow);
    if (!isCardDay(due)) return [];
    days.push(due);
  }
  return days;
}
