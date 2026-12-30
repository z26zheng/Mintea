import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { budgetTotal, formatMoney, formatShortDate } from '@mintea/core';
import {
  sampleBillSummary, sampleBudgetGroups, sampleCashFlow, sampleHistory,
  sampleRows, sampleSpending, type SampleEdits,
} from '../../lib/sample';
import { useTheme } from '../../lib/theme';
import { isThemePreference, THEME_PREFERENCES } from '../../lib/themePreference';
import { MinteaMark } from '../BrandMark';
import { sampleGraph, samplePlotWidth } from './sampleGraph';

const icons = {
  Today: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  Budget: 'M10 3a9 9 0 1 0 11 11H10ZM14 2v8h8a9.5 9.5 0 0 0-8-8Z',
  Bills: 'M5 21V3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2zM9 10h6m-6 4h4',
  eye: 'M2 12C7 3 17 3 22 12 17 21 7 21 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  hide: 'M2 2l20 20M3 8l-1 4c4 6 9 7 14 5M8 5c5-2 11 1 14 7l-2 3M10 10a3 3 0 0 0 4 4',
  down: 'M12 4v16m-7-7 7 7 7-7',
  up: 'M5 19 19 5M6 5h13v13',
  trend: 'm3 17 6-6 4 4 8-9m-6 0h6v6',
  savings: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0Z',
  sun: 'M12 1v22M1 12h22M4 4l16 16M4 20 20 4M8 2l8 20M2 16l20-8M16 2 8 22M2 8l20 8',
  appearance: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18ZM12 3v18a9 9 0 0 0 0-18Z',
  pause: 'M8 6v12m8-12v12',
  play: 'M7 4v16l13-8Z',
};
type IconName = keyof typeof icons;

function Icon({ name }: { name: IconName }) {
  return (
    <svg viewBox="0 0 24 24" fill={name === 'play' || name === 'appearance' ? 'currentColor' : 'none'} aria-hidden="true"
      stroke="currentColor" strokeWidth={name === 'pause' ? 3.5 : 1.8} strokeLinecap="round" strokeLinejoin="round">
      <path fillRule="evenodd" d={icons[name]} />
    </svg>
  );
}

function PhoneGraph({ graph }: { graph: ReturnType<typeof sampleGraph> }) {
  const id = 'phone-chart-' + useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <svg className="mt-phone-chart" viewBox={`-6 0 ${samplePlotWidth + 12} 134`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="#69b972" stopOpacity=".5" />
          <stop offset="1" stopColor="#69b972" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${graph.path}V134H0Z`} fill={`url(#${id})`} />
      <path d={graph.path} pathLength="1" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
      <circle cx={samplePlotWidth} cy={graph.y} r="6" fill="currentColor" />
    </svg>
  );
}

const views = ['Today', 'Budget', 'Bills'] as const;
type View = typeof views[number];
type Row = { label: string; cents: number; icon: IconName; detail?: string };

function PhoneSummary({ view, masked, edits, graph }: {
  view: View; masked: boolean; edits: SampleEdits; graph: ReturnType<typeof sampleGraph>;
}) {
  // Announce privacy once for the phone, without reading five bullets
  // aloud for each concealed amount.
  const hidden = <span aria-hidden="true">•••••</span>;
  const amount = (cents: number) => masked ? hidden : formatMoney(cents);
  const purchases = sampleRows(edits.assignments);
  const cash = sampleCashFlow(purchases);
  const spending = sampleSpending(purchases, edits.limits);
  const budget = budgetTotal(spending);
  const unassigned = cash.spendingCents - budget.spentCents;
  const { upcoming, dueCents } = sampleBillSummary(edits.paid);
  const rows: Row[] = view === 'Today' ? [
    { label: 'Income', cents: cash.incomeCents, icon: 'down' },
    { label: 'Spending', cents: cash.spendingCents, icon: 'up' },
    { label: 'Cash flow', cents: cash.netCents, icon: 'savings' },
  ] : view === 'Budget' ? sampleBudgetGroups(spending).map(({ category, plannedCents, spentCents }) => ({
    label: category, cents: plannedCents - spentCents, icon: 'Budget',
  })) : upcoming.map(({ bill, amountCents, date }) => ({
    label: bill.name, cents: amountCents, detail: formatShortDate(date), icon: 'Bills',
  }));

  return (
    <div className="mt-phone-view" data-view={view}>
      <strong>{view === 'Today' ? 'Good morning, Alex' : view === 'Budget' ? 'June budget' : 'Upcoming bills'}</strong>
      <div className="mt-phone-total" data-masked={masked || undefined}>
        {masked ? (
          // Keep the private Overview's leaf in place of the plot. Its
          // shape is fixed, independent of the balance and its direction.
          <svg className="mt-phone-leaf" viewBox="0 0 180 192" aria-hidden="true" fill="none" stroke="currentColor">
            {Array.from({ length: 13 }, (_, i) => (
              <path key={i} d={`M0 192 Q${157 - i * 11} ${190 - i * 13} 180 0`} />
            ))}
          </svg>
        ) : null}
        {view === 'Today' ? <>
          Net worth
          <b>{amount(graph.last)}</b>
          {masked ? <span aria-hidden="true"><Icon name="hide" />Amounts hidden</span> : <>
            <span><Icon name="trend" />{formatMoney(graph.delta, { signDisplay: 'exceptZero' })} in 30 days</span>
            <PhoneGraph graph={graph} />
          </>}
        </> : view === 'Budget' ? <>
          Left in category plans
          <b>{amount(budget.remainingCents)}</b>
          <span>{!unassigned ? `Across ${spending.length} categories`
            : masked ? 'Excludes unassigned spending' : `Excludes ${formatMoney(unassigned)} to review`}</span>
          {!masked && (
            <div className="mt-phone-budget">
              <div aria-hidden="true"><i style={{ width: `${Math.min(1, budget.spentShare ?? 0) * 100}%` }} /></div>
              {amount(budget.spentCents)} of {amount(budget.plannedCents)} spent
            </div>
          )}
        </> : <>
          Next 30 days
          <b>{amount(dueCents)}</b>
          <span>{upcoming.length ? `${upcoming.length} due` : 'All paid'}</span>
        </>}
      </div>
      <div className="mt-phone-rows">
        <strong>{view === 'Today' ? 'June so far' : view === 'Budget' ? 'Remaining by category' : 'Due soon'}</strong>
        {rows.map(({ label, cents, detail, icon }) => (
          <div key={label}>
            <span><Icon name={icon} /></span>
            <div>{label}{detail ? <small>{detail}</small> : null}</div>
            <b>{amount(cents)}</b>
          </div>
        ))}
        {!rows.length ? 'No bills left in the next 30 days.' : null}
      </div>
    </div>
  );
}

/** This preview only sees fictional edits from the examples further down the page. */
export function RitualPhone({ edits }: { edits: SampleEdits }) {
  const [view, setView] = useState<View>('Today');
  const [masked, setMasked] = useState(false);
  const panelId = useId();
  const graph = useMemo(() => {
    // Include the closing balance from 30 days ago as the baseline.
    const month = sampleHistory().slice(-31);
    return sampleGraph(month, month[0]!.date);
  }, []);
  const swipe = useRef<{ id: number; x: number; y: number } | null>(null);
  return (
    <div className="mt-phone" role="group" aria-label="Interactive phone preview with fictional data">
      <div className="mt-phone-glass">
        <div className="mt-phone-status" aria-hidden="true">
          8:04
          <svg viewBox="0 0 54 12" fill="currentColor">
            <path d="M0 7h2v4H0zM4 5h2v6H4zM8 3h2v8H8zM12 1h2v10h-2zM18 3c4-4 11-4 15 0l-1.5 1.5q-6-4.5-12 0Zm3 3q4.5-4 9 0L28.5 7.5q-3-2.6-6 0Zm2.5 3Q25.5 7 27.5 9l-2 2Z" />
            <rect x="36" y="1" width="16" height="10" rx="2" stroke="currentColor" fill="none" />
            <rect x="37.5" y="2.5" width="12" height="7" rx="1" />
          </svg>
        </div>
        <div className="mt-phone-brand">
          <span aria-hidden="true"><MinteaMark size={20} />Mintea</span>
          <button type="button" aria-label={masked ? 'Show phone amounts' : 'Hide phone amounts'}
            onClick={() => setMasked(!masked)}><Icon name={masked ? 'hide' : 'eye'} /></button>
        </div>
        <span className="mt-chart-a11y" role="status">{masked ? 'Phone amounts hidden' : ''}</span>
        {/* The interactive examples announce their own edits. Avoid a second
            announcement from this off-screen copy of the same totals. */}
        <div className="mt-phone-pages" id={panelId} role="group" aria-label={`${view} preview`}
          onPointerDown={(event) => {
            swipe.current = event.isPrimary && event.pointerType !== 'mouse'
              ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
          }}
          onPointerCancel={() => { swipe.current = null; }}
          onPointerUp={(event) => {
            const start = swipe.current;
            swipe.current = null;
            if (start?.id !== event.pointerId) return;
            const dx = event.clientX - start.x;
            if (Math.abs(dx) < Math.max(35, Math.abs(event.clientY - start.y) * 1.5)) return;
            setView(views[(views.indexOf(view) + (dx < 0 ? 1 : -1) + views.length) % views.length]!);
          }}>
          <PhoneSummary key={view} view={view} masked={masked} edits={edits} graph={graph} />
        </div>
        <div className="mt-phone-tabs" data-view={view} role="group" aria-label="Change phone view">
          {views.map((name, index) => (
            <button key={name} type="button" aria-controls={panelId} aria-pressed={view === name} onClick={() => setView(name)}
              onKeyDown={event => {
                if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                if (!step) return;
                event.preventDefault();
                const next = (index + step + views.length) % views.length;
                event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
                setView(views[next]!);
              }}>
              <Icon name={name} />{name}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function Appearance() {
  const { preference, setPreference } = useTheme();
  const [failed, setFailed] = useState(false);
  return (
    <label className="mt-appearance" title="Mintea appearance">
      <Icon name="appearance" />
      <select aria-label="Mintea appearance" value={preference} onChange={async (event) => {
        const next = event.currentTarget.value;
        if (!isThemePreference(next)) return;
        setFailed(false);
        try { await setPreference(next); }
        catch { setFailed(true); }
      }}>
        {THEME_PREFERENCES.map((option) => <option key={option} value={option}>
          {option === 'system' ? 'Use system appearance' : option === 'light' ? 'Light appearance' : 'Dark appearance'}
        </option>)}
      </select>
      {failed ? <span role="alert">Couldn’t save appearance.</span> : null}
    </label>
  );
}

export function RitualScene({ edits }: { edits: SampleEdits }) {
  const desk = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    if (!desk.current) return;
    const doc = desk.current.ownerDocument;
    let inView = true;
    const sync = () => setVisible(inView && !doc.hidden);
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
      inView = entries.at(-1)?.isIntersecting ?? false;
      sync();
    }) : null;
    observer?.observe(desk.current);
    doc.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      observer?.disconnect();
      doc.removeEventListener('visibilitychange', sync);
    };
  }, []);

  return (
    <div className="mt-ritual" data-paused={paused || !visible}>
      <div ref={desk} className="mt-desk" aria-hidden="true">
        <div className="mt-photo">
          <img alt="" fetchPriority="high" width="1672" height="941" src="/static/landing/ritual-mint-tea-v1.webp" />
          <svg viewBox="0 0 140 180" fill="none" stroke="white" strokeWidth="10">
            <path d="M61 176C102 124 12 109 48 54S38 23 24 6" />
            <path d="M100 179C120 138 60 103 86 79S98 34 62 1" />
          </svg>
        </div>
      </div>
      <div className="mt-tray"><RitualPhone edits={edits} /></div>
      <div className="mt-morning-rail">
        <a href="#morning"><Icon name="sun" />Try a morning check-in<Icon name="down" /></a>
        <div className="mt-morning-controls">
          <Appearance />
          <button type="button" aria-label={paused ? 'Resume morning animation' : 'Pause morning animation'}
            onClick={() => setPaused(!paused)}><Icon name={paused ? 'play' : 'pause'} /></button>
        </div>
      </div>
    </div>
  );
}
