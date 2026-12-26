import { isValidIsoDate } from '@mintea/core';

export const FIRST_DATE = '0001-01-01';
export const LAST_DATE = '9999-12-31';

export function monthStart(date: string) {
  return `${date.slice(0, 7)}-01`;
}

export function validChooserDate(value: string | undefined): value is string {
  return Boolean(value && value >= FIRST_DATE && value <= LAST_DATE && isValidIsoDate(value));
}

export function clampDate(date: string, min: string, max: string) {
  return date < min ? min : date > max ? max : date;
}

export function initialChooserDate(value: string, today: string | undefined, min: string, max: string) {
  if (min > max) return null;
  const date = validChooserDate(value) ? value : validChooserDate(today) ? today : null;
  return date && clampDate(date, min, max);
}

function civilDate(date: string) {
  return new Date(`${date}T00:00:00Z`);
}

function serializeDate(date: Date) {
  const value = date.toISOString();
  // A signed extended year sorts outside YYYY-MM-DD. Use an ISO boundary instead.
  if (value.startsWith('+')) return LAST_DATE;
  if (value.startsWith('-') || date.getUTCFullYear() === 0) return FIRST_DATE;
  return value.slice(0, 10);
}

export function calendarMonth(date: string) {
  const first = civilDate(monthStart(date));
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return { firstWeekday: first.getUTCDay(), days: last.getUTCDate() };
}

export function shiftChooserDate(date: string, step: { days?: number; months?: number }) {
  const next = civilDate(date);
  if (step.months !== undefined) {
    const day = next.getUTCDate();
    next.setUTCMonth(next.getUTCMonth() + step.months, 1);
    next.setUTCDate(Math.min(day, calendarMonth(serializeDate(next)).days));
  } else {
    next.setUTCDate(next.getUTCDate() + (step.days ?? 0));
  }
  return serializeDate(next);
}
