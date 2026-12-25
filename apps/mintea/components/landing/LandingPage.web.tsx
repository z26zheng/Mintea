import { useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useFocusEffect, type Href } from 'expo-router';
import { sampleGraph, samplePlotWidth } from './sampleGraph';
import { formatFullDate, formatMoney, formatShortDate, resolveRange } from '@mintea/core';

import '../../landing.css';
import { MinteaMark } from '../BrandMark';
import { profileIdentityHref } from '../../lib/appDestinations';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { getPublicSupportContact } from '../../lib/publicResources';
import { sampleDate, sampleHistory, sampleStart } from '../../lib/sample';
import { Arrow, MoneyStories } from './MoneyStories.web';
import { HowItWorks } from './HowItWorks.web';
import { FinalTeaScene } from './FinalTeaScene.web';
import { LandingLink } from './LandingLink.web';
import { PublicCompany } from './PublicCompany.web';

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
const plotPadding = 9;
const plotHeight = 140;
const viewBoxWidth = samplePlotWidth + 2 * plotPadding;
const dateLabel = (date: string) => `${formatShortDate(date)}, ${date.slice(0, 4)}`;
const signedAmount = (cents: number) => formatMoney(cents, { signDisplay: 'exceptZero' });
type InspectionSource = 'mouse' | 'touch' | 'keyboard';

/** The same fictional household powers the hero and the hands-on preview. */
function BalanceStory() {
  const [period, setPeriod] = useState<typeof periods[number]['key']>('6M');
  const [inspection, setInspection] = useState<{ index: number; source: InspectionSource } | null>(null);
  const gradient = useId().replace(/[^a-zA-Z0-9]/g, '');
  const plot = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ id: number; x: number; y: number; scrubbing: boolean } | null>(null);
  const graphs = useMemo(() => {
    const history = sampleHistory();
    return periods.map(({ key, label }) => {
      const { start } = resolveRange(key, { todayIso: sampleDate, earliest: sampleStart });
      const series = sampleGraph(history, start);
      return { ...series, key, label, from: dateLabel(series.firstDate) };
    });
  }, []);
  const graph = graphs.find(({ key }) => key === period)!;
  const lastIndex = graph.points.length - 1;
  const latest = graph.points[lastIndex]!;
  const active = graph.points[inspection?.index ?? lastIndex]!;
  // The range follows a committed interaction so a hovering mouse does not
  // change where keyboard or assistive technology navigation starts.
  const rangeIndex = inspection && inspection.source !== 'mouse' ? inspection.index : lastIndex;
  const describePoint = (point: typeof active) =>
    `${formatFullDate(point.date)}, ${formatMoney(point.cents)}, ${signedAmount(point.delta)} since ${formatFullDate(graph.firstDate)}`;
  const clearInspection = useCallback(() => {
    gesture.current = null;
    setInspection(null);
  }, []);
  const inspecting = inspection !== null;
  useEffect(() => {
    if (!inspecting) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) clearInspection();
    };
    const outside = (event: PointerEvent) => {
      if (!plot.current?.contains(event.target as Node)) clearInspection();
    };
    document.addEventListener('keydown', escape);
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('keydown', escape);
      document.removeEventListener('pointerdown', outside);
    };
  }, [clearInspection, inspecting]);

  function inspectPointer(event: ReactPointerEvent<HTMLDivElement>, source: 'mouse' | 'touch') {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (!width) return;
    const x = (event.clientX - left) / width * viewBoxWidth - plotPadding;
    const index = Math.max(0, Math.min(lastIndex, Math.round(x / samplePlotWidth * lastIndex)));
    setInspection((previous) => {
      if (source === 'mouse' && previous?.source === 'keyboard') return previous;
      return previous?.source === source && previous.index === index ? previous : { index, source };
    });
  }

  function cancelPointer(event: ReactPointerEvent<HTMLDivElement>) {
    if (gesture.current?.id === event.pointerId) clearInspection();
  }

  return (
    <div className="mt-art">
      <img alt="" fetchPriority="high" width="1254" height="1254" src="/static/landing/glass-mint-v1.webp" />
      <div className="mt-balance">
        <div className="mt-balance-title">
          <span>Net worth</span>
          <small>Sample · <time dateTime={active.date}>{dateLabel(active.date)}</time></small>
        </div>
        <strong>{formatMoney(active.cents)}</strong>
        <div className="mt-change">
          <span key={period} className="mt-value"><b data-negative={active.delta < 0}>{signedAmount(active.delta)}</b> since {graph.from}</span>
        </div>
        <span className="mt-chart-a11y" role="status">{graph.label} · {describePoint(latest)}</span>
        <div ref={plot} className="mt-spark-control" data-inspecting={inspecting}
          onPointerDown={(event) => {
            if (event.pointerType === 'mouse') return;
            if (!event.isPrimary) { clearInspection(); return; }
            gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, scrubbing: false };
          }}
          onPointerMove={(event) => {
            if (event.pointerType === 'mouse') { inspectPointer(event, 'mouse'); return; }
            const start = gesture.current;
            if (!start || start.id !== event.pointerId) return;
            if (!start.scrubbing) {
              const horizontal = Math.abs(event.clientX - start.x);
              const vertical = Math.abs(event.clientY - start.y);
              if (Math.max(horizontal, vertical) < 8) return;
              if (vertical >= horizontal) { clearInspection(); return; }
              start.scrubbing = true;
            }
            inspectPointer(event, 'touch');
          }}
          onPointerUp={(event) => {
            const start = gesture.current;
            if (!start || start.id !== event.pointerId) return;
            gesture.current = null;
            const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
            const horizontal = Math.abs(event.clientX - start.x);
            const vertical = Math.abs(event.clientY - start.y);
            if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom ||
                (!start.scrubbing && vertical >= 8 && vertical >= horizontal)) { clearInspection(); return; }
            inspectPointer(event, 'touch');
          }}
          onPointerCancel={cancelPointer}
          onLostPointerCapture={cancelPointer}
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse') setInspection((previous) => previous?.source === 'mouse' ? null : previous);
          }}>
          <svg viewBox={`${-plotPadding} 0 ${viewBoxWidth} ${plotHeight}`} className="mt-spark" aria-hidden="true">
            <defs>
              <linearGradient id={`fill-${gradient}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#15BB77" stopOpacity=".31" />
                <stop offset="100%" stopColor="#15BB77" stopOpacity="0" />
              </linearGradient>
            </defs>
            {[20, 65, 110].map((y) => <path key={y} d={`M0 ${y}H${samplePlotWidth}`} stroke="#e7eeea" strokeDasharray="4 5" fill="none" />)}
            {graphs.map(({ key, path, y }) => (
              <g key={key} className="mt-trend-series" data-current={key === period}>
                <path d={`${path} L${samplePlotWidth} ${plotHeight}H0Z`} fill={`url(#fill-${gradient})`} />
                <path d={path} fill="none" stroke="#00895A" strokeWidth="3.75" strokeLinecap="round" />
                {!inspecting ? <>
                  <circle cx={samplePlotWidth} cy={y} r="9" fill="#3FC881" fillOpacity=".22" />
                  <circle cx={samplePlotWidth} cy={y} r="5.5" fill="#00895A" stroke="white" strokeWidth="2" />
                </> : null}
              </g>
            ))}
            {inspecting ? (
              <g className="mt-spark-point">
                <path d={`M${active.x} 5V${plotHeight - 5}`} stroke="#4a8b73" strokeOpacity=".7" strokeWidth="1"
                  vectorEffect="non-scaling-stroke" strokeDasharray="2 3" fill="none" />
                <circle cx={active.x} cy={active.y} r="8.5" fill="#3FC881" fillOpacity=".22" />
                <circle cx={active.x} cy={active.y} r="5.5" fill="#00895A" stroke="white" strokeWidth="2" />
              </g>
            ) : null}
          </svg>
          <input type="range" className="mt-spark-range" min={0} max={lastIndex} step={1} value={rangeIndex}
            aria-label="Inspect sample net worth" aria-describedby={`chart-${gradient}-help`}
            aria-valuetext={describePoint(graph.points[rangeIndex]!)}
            onFocus={() => setInspection({ index: rangeIndex, source: 'keyboard' })}
            onChange={(event) => {
              gesture.current = null;
              setInspection({ index: event.currentTarget.valueAsNumber, source: 'keyboard' });
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && inspecting) { event.preventDefault(); clearInspection(); }
            }}
            onBlur={() => setInspection((previous) => previous?.source === 'keyboard' ? null : previous)} />
          <span id={`chart-${gradient}-help`} className="mt-chart-a11y">Use arrow keys to inspect balances. Press Escape to return to the latest balance.</span>
        </div>
        <div className="mt-periods" role="group" aria-label="Sample net worth period">
          {periods.map(({ key, label }) => <button key={key} type="button" aria-pressed={period === key}
            onClick={() => { clearInspection(); setPeriod(key); }}>{label}</button>)}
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

function ClosingScene({ primary, label }: { primary: Href; label: string }) {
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
        <LandingLink href={primary} className="mt-pill mt-bright">{label}<Arrow /></LandingLink>
      </div>
      <FinalTeaScene className="landing-final-tea-scene" getProgress={getProgress} />
    </section>
  );
}

const returnLinks = 'a[data-landing-preview], a[data-landing-auth]';
// Browser Back can remount Welcome. Keep only a position and the public
// route in memory for that browser entry, never a detached DOM tree.
let pendingReturn: { entry: string; href: string; position: number } | undefined;

export function LandingPage({ configured = true, isAuthenticated = false, interruptedSignOut = false }: {
  configured?: boolean; isAuthenticated?: boolean; interruptedSignOut?: boolean;
}) {
  const page = useRef<HTMLDivElement>(null);
  const originEntry = useRef<string | null>(null);
  const routeOpener = useRef<HTMLAnchorElement | null>(null);
  useFocusEffect(useCallback(() => {
    const target = routeOpener.current;
    routeOpener.current = null;
    const previous = pendingReturn;
    pendingReturn = undefined;
    if (!target && !previous) return;
    const frame = requestAnimationFrame(() => {
      const replacement = previous && window.history.state?.id === previous.entry
        ? page.current?.querySelectorAll<HTMLAnchorElement>(returnLinks)[previous.position] : null;
      const fallback = () => replacement && replacement.getAttribute('href') === previous?.href ? replacement : null;
      focusReturnedControl({ opener: target ?? fallback(), fallback }, document);
    });
    return () => cancelAnimationFrame(frame);
  }, []));
  // On a direct visit the SPA resolves the session before mounting the
  // landing sections. The browser's initial fragment jump may already have run.
  useEffect(() => {
    const section = window.location.hash.slice(1);
    if (!['top', 'features', 'how', 'questions', 'main-content', 'about'].includes(section)) return;
    const target = document.getElementById(section);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ behavior: 'instant', block: 'start' });
  }, []);
  const signedIn = configured && isAuthenticated;
  const publicContact = getPublicSupportContact();
  const resumeExit = signedIn && interruptedSignOut;
  const primary = !configured ? '/preview' : signedIn ? '/dashboard' : '/sign-in?mode=sign-up';
  const label = !configured ? 'Open demo' : resumeExit ? 'Finish signing out' : signedIn ? 'Open app' : 'Start free';
  return (
    <div className="mintea-landing" ref={page} onClickCapture={() => {
      // Expo may push the next history entry before the click bubbles.
      const id: unknown = window.history.state?.id;
      originEntry.current = typeof id === 'string' && id ? id : null;
    }} onClick={(event) => {
      const entry = originEntry.current;
      originEntry.current = null;
      if (event.defaultPrevented && event.target instanceof Element) {
        const link = event.target.closest<HTMLAnchorElement>(returnLinks);
        routeOpener.current = link;
        pendingReturn = undefined;
        if (!link || !entry) return;
        const href = link.getAttribute('href');
        const position = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>(returnLinks)).indexOf(link);
        if (href && position >= 0) pendingReturn = { entry, href, position };
      }
    }}>
      <a className="mt-skip" href="#main-content">Skip to content</a>
      <header id="top" tabIndex={-1} className="mt-shell mt-topbar" data-about-navigation={publicContact ? '' : undefined}>
        <Brand />
        <nav aria-label="Main navigation">
          <a href="#features">Features</a>
          <a href="#how">How it works</a>
          <a href="#questions">FAQ</a>
          {publicContact ? <a className="mt-about-link" href="#about" aria-label="About Mintea">About</a> : null}
        </nav>
        <div className="mt-account">
          {resumeExit ? null : signedIn ? (
            <LandingLink href={profileIdentityHref} aria-label="Profile. Switch account or sign out." className="mt-plain">
              Profile
            </LandingLink>
          ) : (
            <LandingLink href={configured ? '/sign-in' : '/help'} className="mt-plain">
              {configured ? 'Sign in' : 'Help'}
            </LandingLink>
          )}
          <LandingLink href={primary} className="mt-pill">{label}<Arrow /></LandingLink>
        </div>
      </header>
      <main id="main-content" tabIndex={-1}>
        {resumeExit ? (
          <p className="mt-shell mt-exit-notice" role="alert">
            <strong>You’re still signed in.</strong> Finish signing out before sharing this browser.
          </p>
        ) : null}
        <section className="mt-shell mt-hero" aria-labelledby="headline">
          <div className="mt-intro">
            <h1 id="headline">Your money,<br /><em>in focus.</em></h1>
            <p>{configured
              ? 'See what you own, what you owe, and what’s left to spend. Track it all for free with Mintea.'
              : 'See what’s left to spend, plan for bills, and save for a trip. This preview uses a fictional household.'}</p>
            <div className="mt-actions">
              <LandingLink href={signedIn ? primary : '/preview'} className="mt-pill mt-green">
                {signedIn ? label : 'Try the demo'}<Arrow />
              </LandingLink>
              {configured ? (
                <LandingLink href={signedIn ? '/preview' : primary} className="mt-plain">
                  {signedIn ? 'Try the demo' : 'Start free'}<Arrow />
                </LandingLink>
              ) : <a className="mt-plain" href="#how">Take a tour<Arrow /></a>}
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
        {publicContact ? <PublicCompany contact={publicContact} /> : null}
      </main>
      <footer className="mt-shell mt-foot">
        <Brand />
        <nav aria-label="Footer">
          {publicContact ? <a href="#about">About Mintea</a> : null}
          <LandingLink href="/preview">Demo</LandingLink>
          <LandingLink href="/help">Help</LandingLink>
          <LandingLink href="/privacy">Privacy policy</LandingLink>
          <LandingLink href="/delete-account">Delete account</LandingLink>
          {configured ? (
            <LandingLink href={signedIn ? primary : '/sign-in'}>{resumeExit ? label : signedIn ? 'Overview' : 'Sign in'}</LandingLink>
          ) : null}
        </nav>
      </footer>
    </div>
  );
}
