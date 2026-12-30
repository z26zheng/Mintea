import { useId, useMemo, useState, type ReactNode } from 'react';
import { formatCompactDate, formatMoney, formatShortDate } from '@mintea/core';
import {
  sampleAccounts, sampleCashFlow, sampleDate, sampleHistory, sampleRows, sampleSummary, type SampleEdits,
} from '../../lib/sample';
import { sampleGraph } from './sampleGraph';

const signed = (cents: number) => formatMoney(cents, { signDisplay: 'exceptZero' });

function Choices<T extends string>({ label, choices, value, onSelect }: {
  label: string; choices: readonly T[]; value: T; onSelect: (choice: T) => void;
}) {
  return (
    <div className="mt-periods" role="group" aria-label={label}>
      {choices.map(choice => (
        <button key={choice} type="button" aria-pressed={choice === value} onClick={() => onSelect(choice)}>
          {choice}
        </button>
      ))}
    </div>
  );
}

function Metric({ label, amount, children }: { label: string; amount: string; children: ReactNode }) {
  return (
    <>
      <div className="mt-example-head"><b>{label}</b><span>Sample · {formatShortDate(sampleDate)}</span></div>
      <div className="mt-example-result" aria-live="polite" aria-atomic="true">
        <strong key={amount} className="mt-value">{amount}</strong>{children}
      </div>
    </>
  );
}

function Rows({ items }: { items: { name: string; detail: string; amount: string }[] }) {
  return (
    <ul className="mt-tour-rows">
      {items.map(({ name, detail, amount }) => (
        <li key={name + detail}>
          <div><b>{name}</b><span>{detail}</span></div>
          <b>{amount}</b>
        </li>
      ))}
    </ul>
  );
}

export function AccountsExample() {
  const [assets, setAssets] = useState(true);
  const items = sampleAccounts.filter(account => (account.cents > 0) === assets);
  const total = assets ? sampleSummary.assetsCents : sampleSummary.liabilitiesCents;
  return (
    <>
      <Metric label="Net worth" amount={formatMoney(sampleSummary.netCents)}>
        {formatMoney(Math.abs(total))} {assets ? 'in assets' : 'in debt'}
      </Metric>
      <Rows items={items.map(item => ({ name: item.name, detail: item.group, amount: formatMoney(item.cents) }))} />
      <Choices label="Sample account balances" choices={['Assets', 'Debts']} value={assets ? 'Assets' : 'Debts'}
        onSelect={choice => setAssets(choice === 'Assets')} />
    </>
  );
}

export function ActivityExample({ edits }: { edits: SampleEdits }) {
  const options = ['Purchases', 'Income', 'Refunds'] as const;
  const [filter, select] = useState<(typeof options)[number]>('Purchases');
  const rows = sampleRows(edits.assignments).filter(row => filter === 'Purchases' ? row.amountCents < 0
    : filter === 'Income' ? row.category === 'Paycheck' : row.amountCents > 0 && row.category !== 'Paycheck');
  const total = rows.reduce((sum, row) => sum + row.amountCents, 0);
  return (
    <>
      <Metric label="June activity" amount={signed(total)}>
        {filter} · {rows.length === 1 ? '1 transaction' : rows.length + ' transactions'}
      </Metric>
      <Rows items={rows.slice(0, 3).map(row => ({
        name: row.name, detail: formatShortDate(row.date) + ' · ' + row.category, amount: signed(row.amountCents),
      }))} />
      <Choices label="Sample transaction type" choices={options} value={filter} onSelect={select} />
    </>
  );
}

export function CashFlowExample() {
  const [saved, setSaved] = useState(true);
  const { spendingCents, incomeCents, netCents } = sampleCashFlow(sampleRows());
  const portion = saved ? netCents : spendingCents;
  const share = 100 * portion / incomeCents;
  return (
    <>
      <Metric label="June cash flow" amount={formatMoney(portion)}>
        {saved ? 'left after spending' : 'spent after refunds'} from {formatMoney(incomeCents)} income
      </Metric>
      <div className="mt-tour-ring">
        <svg viewBox="0 0 160 160" fill="none" strokeWidth="17" aria-hidden="true">
          <circle cx="80" cy="80" r="69" stroke="var(--spark-grid)" />
          <circle key={portion} cx="80" cy="80" r="69" pathLength="100" strokeDasharray={share + ' 100'}
            transform="rotate(-90 80 80)" stroke={saved ? 'var(--spark-line)' : 'var(--bar-violet)'} />
        </svg>
        <span>{Math.round(share)}%</span>
      </div>
      <Choices label="Sample income breakdown" choices={['Left over', 'Spent']} value={saved ? 'Left over' : 'Spent'}
        onSelect={choice => setSaved(choice === 'Left over')} />
    </>
  );
}

export function InvestingExample() {
  const windows = { '30 days': 30, '90 days': 90, '1 year': 365 };
  const [period, select] = useState<keyof typeof windows>('90 days');
  const id = useId();
  // This sample owns only cash and the retirement account. The difference
  // includes deposits, so it is a balance change, never a rate of return.
  const history = useMemo(() => sampleHistory().flatMap(({ date, assetsCents, cashCents }) =>
    assetsCents !== null && cashCents !== null ? [{ date, netCents: assetsCents - cashCents }] : []), []);
  const chart = sampleGraph(history, history[history.length - 1 - windows[period]]!.date);
  return (
    <>
      <Metric label="Retirement" amount={formatMoney(chart.last)}>
        {signed(chart.delta)} in {period}, including deposits
      </Metric>
      <div className="mt-tour-graph">
        <svg key={period} viewBox="-6 0 372 144" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id={id} x2="0" y2="1">
              <stop stopColor="var(--spark-fill)" stopOpacity=".55" />
              <stop offset="1" stopColor="var(--spark-fill)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d="M0 15h360M0 65h360M0 115h360" stroke="var(--rule)" strokeDasharray="4 4" />
          <path d={chart.path + 'V144H0Z'} fill={'url(#' + id + ')'} />
          <path d={chart.path} stroke="var(--spark-line)" strokeWidth="3" pathLength="1" strokeDasharray="1" />
          <circle cx="360" cy={chart.y} r="5" fill="var(--spark-line)" />
        </svg>
        <div>
          <time dateTime={chart.firstDate}>{formatCompactDate(chart.firstDate)}</time>
          <time dateTime={chart.lastDate}>{formatCompactDate(chart.lastDate)}</time>
        </div>
      </div>
      <Choices label="Sample investment period" choices={['30 days', '90 days', '1 year']} value={period} onSelect={select} />
    </>
  );
}

const scores = { April: 713, May: 707, June: 726 };
export function CreditExample() {
  const [month, select] = useState<keyof typeof scores>('June');
  return (
    <>
      <Metric label="Credit journal" amount={String(scores[month])}>
        Manually entered · {month} 2026
      </Metric>
      <div className="mt-score-plot">
        {Object.entries(scores).map(([name, value]) => (
          <div key={name} data-chosen={name === month}>
            <b>{value}</b><i aria-hidden="true" style={{ height: ((value - 300) / 550 * 100) + '%' }} />
          </div>
        ))}
      </div>
      <Choices label="Sample score month" choices={['April', 'May', 'June']} value={month} onSelect={select} />
      <small>Fictional entries from the same source and model. No credit check.</small>
    </>
  );
}

export function PrivacyExample() {
  const [hidden, setHidden] = useState(true);
  const amount = (cents: number) => hidden ? '•••••' : formatMoney(cents);
  return (
    <>
      <div className="mt-example-head"><b>Private overview</b><span>Sample household</span></div>
      <div className="mt-tour-lock" data-private={hidden}>
        <svg width="58" height="58" viewBox="0 0 64 64" fill="none" stroke="currentColor"
          strokeWidth="4" strokeLinecap="round" aria-hidden="true">
          <path d="M20 30V18a12 12 0 0 1 24 0v12" />
          <rect x="12" y="28" height="30" width="40" rx="7" />
          <path d="M32 41v5" />
        </svg>
      </div>
      <div aria-live="polite" aria-atomic="true">
        <span className="mt-chart-a11y">{hidden ? 'Sample balances hidden' : 'Sample balances visible'}</span>
        <div aria-hidden={hidden}>
          <Rows items={[
            { name: 'Net worth', detail: 'All accounts', amount: amount(sampleSummary.netCents) },
            { name: 'Available cash', detail: 'Checking and savings', amount: amount(sampleSummary.assetsCents -
              sampleAccounts.find(item => item.group === 'Investments')!.cents) },
          ]} />
        </div>
      </div>
      <button type="button" className="mt-tour-hide" onClick={() => setHidden(!hidden)}>
        {hidden ? 'Reveal sample balances' : 'Hide sample balances'}
      </button>
    </>
  );
}
