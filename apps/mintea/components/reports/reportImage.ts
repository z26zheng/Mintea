import mark from '../../assets/mintea-mark.json' with { type: 'json' };
import palette from '../../lib/palette.json' with { type: 'json' };
import type { DateRange, PeriodSummary } from '@mintea/core';

export const reportImageWidth = 840;
export const reportImageHeight = 600;
export const reportImageFilename = 'mintea-report.png';

type ReportImageInput = {
  range: DateRange;
  currency: string;
  filtered: boolean;
  summary: Pick<PeriodSummary, 'incomeCents' | 'spendingCents' | 'netCents' | 'countedTransactions'>;
  hasIncome: boolean;
  hasSpending: boolean;
};

type ReportImage = {
  period: string;
  currency: string;
  scope: 'Personal report' | 'Filtered personal report';
  direction: 'Net inflow' | 'Net outflow' | 'Balanced cash flow';
  incomeActivity: boolean;
  spendingActivity: boolean;
  amounts: { net: string; income: string; spending: string } | null;
};

const fullDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

type ReportSource = {
  status: string;
  fetchStatus: string;
  isInvalidated: boolean;
  data: unknown;
};

// A periodic check may preserve the empty dialog. Only an idle, verified
// snapshot of every source can produce a preview or a file.
export function reportImageStatus(sources: readonly { state: ReportSource | undefined; reviewed: unknown }[]) {
  if (!sources.length) return 'unavailable';
  let checking = false;
  for (const { state, reviewed } of sources) {
    if (reviewed === undefined || state?.status !== 'success' || state.isInvalidated || state.data !== reviewed) {
      return 'unavailable';
    }
    if (state.fetchStatus === 'fetching') checking = true;
    else if (state.fetchStatus !== 'idle') return 'unavailable';
  }
  return checking ? 'checking' : 'current';
}

function isoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

export function buildReportImage(
  input: ReportImageInput,
  includeAmounts: boolean,
  formatAmount: (cents: number, currency: string) => string,
): ReportImage | null {
  const { range, currency, filtered, summary, hasIncome, hasSpending } = input;
  const start = isoDate(range.start);
  const end = isoDate(range.end);
  const { incomeCents, spendingCents, netCents, countedTransactions } = summary;
  if (!start || !end || start > end || !/^[A-Z]{3}$/.test(currency) ||
    !Number.isSafeInteger(countedTransactions) || countedTransactions < 1 ||
    ![incomeCents, spendingCents, netCents].every(Number.isSafeInteger)) return null;

  return {
    period: range.start === range.end ? fullDate.format(start) : `${fullDate.format(start)} – ${fullDate.format(end)}`,
    currency,
    scope: filtered ? 'Filtered personal report' : 'Personal report',
    direction: netCents > 0 ? 'Net inflow' : netCents < 0 ? 'Net outflow' : 'Balanced cash flow',
    incomeActivity: hasIncome === true,
    spendingActivity: hasSpending === true,
    amounts: includeAmounts === true ? {
      net: formatAmount(netCents, currency),
      income: formatAmount(incomeCents, currency),
      spending: spendingCents < 0 ? `${formatAmount(-spendingCents, currency)} net credit` : formatAmount(spendingCents, currency),
    } : null,
  };
}

function activityText(posted: boolean) {
  return posted ? 'Activity recorded' : 'No activity';
}

export function describeReportImage(model: ReportImage) {
  return [
    'Mintea cash flow', model.period, `${model.scope}, ${model.currency}`, model.direction,
    model.amounts ? `Net cash flow ${model.amounts.net}` : 'Amounts hidden',
    `Income: ${model.amounts?.income ?? activityText(model.incomeActivity)}`,
    `Spending: ${model.amounts?.spending ?? activityText(model.spendingActivity)}`,
  ].join('. ');
}

function escapeXml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function text(value: string, x: number, y: number, size: number, color: string, weight = 400, anchor: 'start' | 'end' = 'start') {
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="${color}">${escapeXml(value)}</text>`;
}

// A self-contained image can't rely on a downloaded font or DOM measurements.
// Reserve space for currency codes, signs and the right-hand leaf on both renderers.
function fittedSize(value: string, width: number, largest: number) {
  return Math.min(largest, Math.floor(width / (Math.max(1, value.length) * 0.61)));
}

// Draw from the projected model only. The decoration stays identical for any
// two totals, and no report component or screenshot is used.
export function renderReportImage(model: ReportImage) {
  const { ink, mint, white } = palette;
  const { monogram, filledLeaf } = mark;
  const headline = model.amounts?.net ?? model.direction;
  const income = model.amounts?.income ?? activityText(model.incomeActivity);
  const spending = model.amounts?.spending ?? activityText(model.spendingActivity);
  const creditLabel = ' net credit';
  const splitCredit = spending.length > 22 && spending.endsWith(creditLabel);
  const spendingLine = splitCredit ? spending.slice(0, -creditLabel.length) : spending;
  const contours = Array.from({ length: 13 }, (_, i) =>
    `<path d="M578 363 Q${735 - i * 11} ${361 - i * 13} 758 171" stroke="${mint[300]}" stroke-opacity=".4" stroke-width="1.6" fill="none"/>`).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${reportImageWidth}" height="${reportImageHeight}" viewBox="0 0 ${reportImageWidth} ${reportImageHeight}">
  <rect width="840" height="600" fill="${ink[50]}"/>
  <g transform="translate(34 43)">
    <path d="${monogram.path}" fill="none" stroke="${mint[600]}" stroke-width="${monogram.width}" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="${filledLeaf}" fill="${mint[600]}"/>
  </g>
  ${text('Mintea', 98, 82, 36, ink[900], 700)}
  ${text(model.period, 795, 59, 24, ink[900], 700, 'end')}
  ${text(`${model.scope} · ${model.currency}`, 795, 94, 21, ink[600], 400, 'end')}
  <rect x="44" y="130" width="752" height="270" rx="32" fill="${mint[800]}"/>
  ${contours}
  ${text('Cash flow', 80, 191, 25, mint[200], 700)}
  ${text(headline, 77, 282, fittedSize(headline, 490, 64), ink[50], 700)}
  ${text(model.amounts ? model.direction : 'Amounts hidden', 80, 347, 25, mint[100])}
  <rect x="44" y="422" width="368" height="138" rx="24" fill="${white}" stroke="${ink[200]}" stroke-width="2"/>
  <rect x="428" y="422" width="368" height="138" rx="24" fill="${white}" stroke="${ink[200]}" stroke-width="2"/>
  ${text('Income', 70, 470, 23, ink[600])}
  ${text(income, 70, 519, fittedSize(income, 316, 32), ink[900], 700)}
  ${text('Spending', 454, 470, 23, ink[600])}
  ${text(spendingLine, 454, splitCredit ? 506 : 519, fittedSize(spendingLine, 316, 32), ink[900], 700)}
  ${splitCredit ? text('net credit', 454, 536, 20, ink[600]) : ''}
</svg>`;
}
