import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { sampleGraph } from './sampleGraph';
import { formatMoney, formatShortDate, resolveRange } from '@mintea/core';

import '../../landing.css';
import { MinteaMark } from '../BrandMark';
import { sampleDate, sampleHistory, sampleStart } from '../../lib/sample';
import { Arrow, MoneyStories } from './MoneyStories.web';
import { HowItWorks } from './HowItWorks.web';
import { FinalTeaScene } from './FinalTeaScene.web';

function Brand() {
  return (
    <a href="#top" className="mt-brand" aria-label="Mintea home">
      <MinteaMark size={38} />
      Mintea
    </a>
  );
}

const periods = [
  { key: '1M', label: '1 month' },
  { key: '6M', label: '6 months' },
  { key: '1Y', label: '1 year' },
] as const;

/** The same fictional household powers the hero and the hands-on preview. */
function BalanceStory() {
  const [period, setPeriod] = useState<typeof periods[number]['key']>('6M');
  const gradient = useId().replace(/[^a-zA-Z0-9]/g, '');
  const graphs = useMemo(() => {
    const history = sampleHistory();
    return periods.map(({ key }) => {
      const { start } = resolveRange(key, { todayIso: sampleDate, earliest: sampleStart });
      const series = sampleGraph(history, start);
      return { ...series, key, from: `${formatShortDate(series.firstDate)}, ${series.firstDate.slice(0, 4)}` };
    });
  }, []);
  const graph = graphs.find(({ key }) => key === period)!;
  return (
    <div className="mt-art">
      <img alt="" fetchPriority="high" width="1254" height="1254" src="/static/landing/glass-mint-v1.webp" />
      <div className="mt-balance">
        <div className="mt-balance-title">
          <span>Net worth</span>
          <small>Sample · Jun 20, 2026</small>
        </div>
        <strong>{formatMoney(graph.last)}</strong>
        <div className="mt-change" aria-live="polite" aria-atomic="true">
          <span key={period} className="mt-value"><b>{formatMoney(graph.delta, { signDisplay: 'exceptZero' })}</b> since {graph.from}</span>
        </div>
        <svg viewBox="-9 0 378 140" className="mt-spark" aria-hidden="true">
          <defs>
            <linearGradient id={`fill-${gradient}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#15BB77" stopOpacity=".31" />
              <stop offset="100%" stopColor="#15BB77" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[20,65,110].map((y) => <path key={y} d={`M0 ${y}H360`} stroke="#e7eeea" strokeDasharray="4 5" fill="none" />)}
          {graphs.map(({ key, path, y }) => (
            <g key={key} className="mt-trend-series" data-current={key === period}>
              <path d={`${path} L360 140H0Z`} fill={`url(#fill-${gradient})`} />
              <path d={path} fill="none" stroke="#00895A" strokeWidth="3.75" strokeLinecap="round" />
              <circle cx="360" cy={y} r="9" fill="#3FC881" fillOpacity=".22" />
              <circle cx="360" cy={y} r="5.5" fill="#00895A" stroke="white" strokeWidth="2" />
            </g>
          ))}
        </svg>
        <div className="mt-periods" role="group" aria-label="Sample net worth period">
          {periods.map(({ key, label }) => <button key={key} type="button" aria-pressed={period === key} onClick={() => setPeriod(key)}>{label}</button>)}
        </div>
      </div>
    </div>
  );
}

const questions = [
  ['How much does Mintea cost?', 'Mintea is free to use today. You can create an account, budget, track bills, and export your records without entering a payment card.'],
  ['Do I have to connect my bank?', 'No. You can add balances and transactions yourself or import a CSV. If you choose a bank connection, Plaid handles the connection process. Availability depends on your institution.'],
  ['What will my household see?', 'Family accounts are visible to household members. Private accounts and their activity are visible only to their owner in Mintea. Category limits are shared, so review amounts before saving them.'],
  ['Can Mintea pay or cancel a bill?', 'Mintea helps you spot upcoming charges and keep track of them. Marking a bill paid only updates your list. Pay or cancel directly with the provider.'],
  ['Can I take my data with me?', 'Yes. Export accounts and transactions as CSV files. The export includes the records you have access to, with a separate ledger amount to keep transaction splits from counting twice.'],
] as const;

const demoQuestions = [
  ['What can I try?', 'Explore a fictional household. Categorize a purchase, adjust a budget, mark bills paid and compare dates for a savings goal.'],
  ['Will my changes be saved?', 'Your changes stay in the demo. Select Reset to start over or Exit demo to leave without saving them.'],
  ['Can I use my own data?', 'This preview only uses sample data. Personal accounts, bank connections and imports are unavailable here.'],
] as const;

function ClosingScene({ primary, label }: { primary: string; label: string }) {
  const section = useRef<HTMLElement>(null);
  const getProgress = useCallback(() => {
    const target = section.current;
    const root = target?.closest('.mintea-landing');
    if (!target || !root) return 1;
    const bounds = target.getBoundingClientRect();
    const travel = Math.max(1, Math.min(root.clientHeight * 0.75, bounds.height));
    return (root.clientHeight - bounds.top) / travel;
  }, []);
  return (
    <section className="landing-final-cta landing-leaf-journey mt-shell" ref={section}>
      <div className="mt-last-copy">
        <h2>Ready for your first check-in?</h2>
        <a className="mt-pill mt-bright" href={primary}>{label}<Arrow /></a>
      </div>
      <FinalTeaScene className="landing-final-tea-scene" getProgress={getProgress} />
    </section>
  );
}

export function LandingPage({ configured = true, isAuthenticated = false }: { configured?: boolean; isAuthenticated?: boolean }) {
  // On a direct visit the SPA resolves the session before mounting the
  // landing sections. The browser's initial fragment jump may already have run.
  useEffect(() => {
    const section = window.location.hash.slice(1);
    if (!['top', 'features', 'how', 'questions', 'main-content'].includes(section)) return;
    const target = document.getElementById(section);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ behavior: 'instant', block: 'start' });
  }, []);
  const signedIn = configured && isAuthenticated;
  const primary = !configured ? '/preview' : signedIn ? '/dashboard' : '/sign-in?mode=sign-up';
  const label = !configured ? 'Open demo' : signedIn ? 'Open app' : 'Start free';
  return (
    <div className="mintea-landing">
      <a className="mt-skip" href="#main-content">Skip to content</a>
      <header id="top" tabIndex={-1} className="mt-shell mt-topbar">
        <Brand />
        <nav aria-label="Main navigation">
          <a href="#features">Features</a>
          <a href="#how">How it works</a>
          <a href="#questions">FAQ</a>
        </nav>
        <div className="mt-account">
          {configured ? (
            <a className="mt-plain" href={signedIn ? '/preview' : '/sign-in'}>{signedIn ? 'Try demo' : 'Sign in'}</a>
          ) : <a className="mt-plain" href="/help">Help</a>}
          <a className="mt-pill" href={primary}>{label}<Arrow /></a>
        </div>
      </header>
      <main id="main-content" tabIndex={-1}>
        <section className="mt-shell mt-hero" aria-labelledby="headline">
          <div className="mt-intro">
            <h1 id="headline">Your money,<br /><em>in focus.</em></h1>
            <p>{configured
              ? 'See what you own, what you owe, and what’s left to spend. Track it all for free with Mintea.'
              : 'See what’s left to spend, plan for bills, and save for a trip. This preview uses a fictional household.'}</p>
            <div className="mt-actions">
              <a className="mt-pill mt-green" href={signedIn ? primary : '/preview'}>
                {signedIn ? 'Open app' : 'Try the demo'}<Arrow />
              </a>
              <a className="mt-plain" href={!configured ? '#how' : signedIn ? '/preview' : primary}>
                {!configured ? 'Take a tour' : signedIn ? 'Try the demo' : 'Start free'}<Arrow />
              </a>
            </div>
          </div>
          <BalanceStory />
        </section>
        <MoneyStories />
        <HowItWorks />
        <section className="mt-shell mt-faq" id="questions" tabIndex={-1} aria-labelledby="faq-title">
          <h2 id="faq-title">Common questions.</h2>
          <div>
            {(configured ? questions : demoQuestions).map(([title, answer]) => (
              <details key={title}>
                <summary>{title}<span aria-hidden="true" /></summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </section>
        <ClosingScene primary={primary} label={label} />
      </main>
      <footer className="mt-shell mt-foot">
        <Brand />
        <nav aria-label="Footer">
          <a href="/preview">Demo</a>
          <a href="/help">Help</a>
          <a href="/privacy">Privacy</a>
          {configured ? <a href={signedIn ? '/dashboard' : '/sign-in'}>{signedIn ? 'Overview' : 'Sign in'}</a> : null}
        </nav>
      </footer>
    </div>
  );
}
