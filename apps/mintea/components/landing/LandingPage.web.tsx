import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useFocusEffect, type Href } from 'expo-router';
import { sampleGraph, samplePlotWidth } from './sampleGraph';
import { formatFullDate, formatMoney, formatShortDate, resolveRange } from '@mintea/core';

import '../../landing.css';
import './features.css';
import { MinteaMark } from '../BrandMark';
import { profileIdentityHref } from '../../lib/appDestinations';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { nearestPlotMarker } from '../../lib/plot';
import { getPublicSupportContact, publicSiteMode, publicWebSignInMode } from '../../lib/publicResources';
import { landingSample, sampleDate, sampleHistory, sampleStart, type SampleEdits } from '../../lib/sample';
import { Arrow, MoneyStories, type FeatureTourState, type MoneyStoriesHandle } from './MoneyStories.web';
import { RitualScene } from './RitualScene.web';
import { HowItWorks } from './HowItWorks.web';
import { FinalTeaScene } from './FinalTeaScene.web';
import { LandingLink } from './LandingLink.web';
import { PurchasePlanner } from './PurchasePlanner.web';
import { PublicCompany } from './PublicCompany.web';

function Brand() {
  return (
    <a href="#top" className="mt-brand" aria-label="Mintea home">
      <span aria-hidden="true"><MinteaMark size={38} /></span>
      Mintea
    </a>
  );
}

const landingSections = [
  { href: '#features', label: 'Features' },
  { href: '#how', label: 'How it works' },
  { href: '#pricing', label: 'Pricing' },
  { href: '#questions', label: 'FAQ' },
] as const;

function LandingSectionLinks({ showAbout, showPricing, recovery = false, onChoose }: {
  showAbout: boolean; showPricing: boolean; recovery?: boolean; onChoose?: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <>
      {landingSections.filter(({ href }) => recovery ? href === '#questions' : showPricing || href !== '#pricing')
        .map(({ href, label }) => <a key={href} href={href} onClick={onChoose}>{label}</a>)}
      {showAbout ? <a className="mt-about-link" href="#about" aria-label="About Mintea" onClick={onChoose}>About</a> : null}
    </>
  );
}

function CompactNavigation({ showAbout, showPricing, recovery }: { showAbout: boolean; showPricing: boolean; recovery: boolean }) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent) {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  function chooseSection(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    document.getElementById(event.currentTarget.hash.slice(1))?.focus({ preventScroll: true });
    setOpen(false);
  }

  return (
    <div className="mt-compact-nav" ref={menu} onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={(event) => {
      if (!open || event.key !== 'Escape') return;
      event.preventDefault();
      trigger.current?.focus();
      setOpen(false);
    }}>
      <button ref={trigger} className="mt-nav-trigger" type="button" aria-label="Menu" aria-expanded={open}
        aria-controls={panelId} onClick={() => setOpen(!open)}>
        <span aria-hidden="true" className="mt-nav-icon" />
        <span aria-hidden="true" className="mt-nav-label">Menu</span>
      </button>
      <nav aria-label="Main navigation" className="mt-nav-panel" id={panelId} hidden={!open}>
        <LandingSectionLinks showAbout={showAbout} showPricing={showPricing} recovery={recovery} onChoose={chooseSection} />
      </nav>
    </div>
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
type InspectionSource = 'mouse' | 'touch' | 'range';

/** The same fictional household powers the hero and the hands-on preview. */
function BalanceStory() {
  const [period, setPeriod] = useState<typeof periods[number]['key']>('6M');
  const [inspection, setInspection] = useState<{ index: number; source: InspectionSource } | null>(null);
  const gradient = useId().replace(/[^a-zA-Z0-9]/g, '');
  const plot = useRef<HTMLDivElement>(null);
  const inspector = useRef<HTMLDivElement>(null);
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
  const amountGroups = formatMoney(active.cents).split(',');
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
      const target = event.target as Node;
      if (!plot.current?.contains(target) && !inspector.current?.contains(target)) clearInspection();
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
    const index = nearestPlotMarker(x, graph.points);
    if (index === null) return;
    setInspection((previous) => {
      if (source === 'mouse' && previous?.source === 'range') return previous;
      return previous?.source === source && previous.index === index ? previous : { index, source };
    });
  }

  function cancelPointer(event: ReactPointerEvent<HTMLDivElement>) {
    if (gesture.current?.id === event.pointerId) clearInspection();
  }

  return (
    <div className="mt-art">
      <div className="mt-balance">
        <div className="mt-balance-title">
          <span>Net worth</span>
          <small>Sample · <time dateTime={active.date}>{dateLabel(active.date)}</time></small>
        </div>
        <strong>{amountGroups.flatMap((group, index) => index ? [',', <wbr key={index} />, group] : [group])}</strong>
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
                <stop offset="0%" stopColor="var(--spark-fill)" stopOpacity=".31" />
                <stop offset="100%" stopColor="var(--spark-fill)" stopOpacity="0" />
              </linearGradient>
            </defs>
            {[20, 65, 110].map((y) => <path key={y} d={`M0 ${y}H${samplePlotWidth}`} stroke="var(--spark-grid)" strokeDasharray="4 5" fill="none" />)}
            {graphs.map(({ key, path, y }) => (
              <g key={key} className="mt-trend-series" data-current={key === period}>
                <path d={`${path} L${samplePlotWidth} ${plotHeight}H0Z`} fill={`url(#fill-${gradient})`} />
                <path d={path} fill="none" stroke="var(--spark-line)" strokeWidth="3.75" strokeLinecap="round" />
                {!inspecting ? <>
                  <circle cx={samplePlotWidth} cy={y} r="9" fill="var(--spark-fill)" fillOpacity=".22" />
                  <circle cx={samplePlotWidth} cy={y} r="5.5" fill="var(--spark-line)" stroke="var(--surface)" strokeWidth="2" />
                </> : null}
              </g>
            ))}
            {inspecting ? (
              <g className="mt-spark-point">
                <path d={`M${active.x} 5V${plotHeight - 5}`} stroke="var(--green)" strokeOpacity=".85" strokeWidth="1"
                  vectorEffect="non-scaling-stroke" strokeDasharray="2 3" fill="none" />
                <circle cx={active.x} cy={active.y} r="8.5" fill="var(--spark-fill)" fillOpacity=".22" />
                <circle cx={active.x} cy={active.y} r="5.5" fill="var(--spark-line)" stroke="var(--surface)" strokeWidth="2" />
              </g>
            ) : null}
          </svg>
        </div>
        <div ref={inspector} className="mt-spark-inspector">
          <label htmlFor={`chart-${gradient}-range`}>Inspect</label>
          <input type="range" className="mt-spark-range" id={`chart-${gradient}-range`} min={0} max={lastIndex} step={1} value={rangeIndex}
            aria-label="Inspect sample net worth" aria-describedby={`chart-${gradient}-help`}
            aria-valuetext={describePoint(graph.points[rangeIndex]!)}
            onFocus={() => setInspection({ index: rangeIndex, source: 'range' })}
            onChange={(event) => {
              gesture.current = null;
              setInspection({ index: event.currentTarget.valueAsNumber, source: 'range' });
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && inspecting) { event.preventDefault(); clearInspection(); }
            }}
            onBlur={() => setInspection((previous) => previous?.source === 'range' ? null : previous)} />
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
  ['How much does Mintea cost?', 'Mintea is free to use today. New accounts are paused. You can try the demo without a payment card or sign in to an existing account. Start with a statement import or a manual account. Rules can organize activity in private manual cash, bank or credit card accounts. You can budget, track bills and savings goals, and export your records. Bank connections are optional. SimpleFIN Bridge is a separate paid service. New connections and imports from SimpleFIN are paused.'],
  ['Do I have to connect my bank?', 'No. Add balances and transactions by hand or import a CSV, OFX, QFX, QBO or CAMT.053 file. You can bring a transaction CSV from Monarch Money or Rocket Money. New bank connections and reconnecting are paused. If you already have a connection, you can check its status or disconnect it in Settings.'],
  ['How do I join a Family?', 'New invitations and joining a Family are paused, including with an older link. Existing members can review access in Family → People.'],
  ['What will my household see?', 'Family accounts are visible to household members. Private accounts and their activity are visible only to their owner in Mintea. Category limits are shared, so review amounts before saving them.'],
  ['Can Mintea pay or cancel a bill?', 'Mintea helps you spot upcoming charges and keep track of them. Marking a bill paid only updates your list. Pay or cancel directly with the provider.'],
  ['Can I take my data with me?', 'Yes. Export accounts and transactions as CSV files. The export includes the records you have access to, with a separate ledger amount to keep transaction splits from counting twice.'],
] as const;

const demoQuestions = [
  ['What can I try?', 'Explore a fictional household. Categorize a purchase, adjust a budget, mark bills paid and compare dates for a savings goal.'],
  ['Will my changes be saved?', 'Your changes stay in the demo. Select Reset to start over or Exit demo to leave without saving them.'],
  ['Can I use my own data?', 'You can plan a purchase on this page with your own totals. The demo uses sample data. Personal accounts, bank connections and imports are unavailable here.'],
] as const;

type AccountAction = 'open-app' | 'finish-sign-out';

function AccountActionSlot({ labels, className, arrow = false, children }: {
  labels: readonly string[]; className: string; arrow?: boolean; children: ReactNode;
}) {
  return (
    <span className="mt-account-slot">
      {labels.map((label) => (
        <span key={label} className={`${className} mt-account-placeholder`} aria-hidden="true">{label}{arrow ? <Arrow /> : null}</span>
      ))}
      {children}
    </span>
  );
}

function FreePlan({ signedIn, pending }: { signedIn: boolean; pending: boolean }) {
  return (
    <section className="mt-shell mt-pricing" id="pricing" tabIndex={-1} aria-labelledby="pricing-title">
      <div className="mt-plan">
        <div className="mt-plan-summary">
          <h2 id="pricing-title">Mintea Free</h2>
          <p className="mt-plan-rate"><strong>$0</strong> <span>per household<br /> per month</span></p>
          <p>Free today. No trial or payment card.</p>
          {!signedIn && !pending ? <p className="mt-plan-availability">New to Mintea? <LandingLink data-landing-pricing="" href="/preview">Try the demo</LandingLink>.</p> : null}
          <AccountActionSlot labels={['Sign in', 'Open app']} className="mt-pill mt-green" arrow>
            {pending ? null : signedIn ? (
              <LandingLink key="open" href="/dashboard" data-landing-pricing="" data-landing-account="open-app" className="mt-pill mt-green">Open app<Arrow /></LandingLink>
            ) : (
              <LandingLink key="sign-in" href="/sign-in" data-landing-pricing="" className="mt-pill mt-green">Sign in<Arrow /></LandingLink>
            )}
          </AccountActionSlot>
        </div>
        <div className="mt-plan-details">
          <ul>
            <li>
              <b>Track spending without a bank login.</b> Import statements or enter purchases by hand. Split transactions, add tags and save rules for private manual accounts.
              <LandingLink href="/help?topic=import" className="mt-story-link" data-landing-pricing="">
                Import a CSV from Monarch Money or Rocket Money<Arrow />
              </LandingLink>
            </li>
            <li><b>Plan together.</b> Share a budget, track bills and set savings goals with your existing Family. Each member has a separate login and can keep accounts private.</li>
            <li><b>Take your records with you.</b> Review reports and export your accounts and transactions as CSV files.</li>
          </ul>
          <p>Bank connections are optional. New bank links and SimpleFIN imports are paused. You can still import statement files for free.</p>
        </div>
      </div>
    </section>
  );
}

function ClosingScene({ primary, label, accountAction, configured, authPending, children }: {
  primary: Href; label: string; accountAction?: AccountAction | undefined; configured: boolean; authPending: boolean;
  children: ReactNode;
}) {
  const action = <LandingLink key={label} href={primary} data-landing-ritual="" data-landing-account={accountAction}
    className="mt-pill mt-bright">{label}<Arrow /></LandingLink>;
  return (
    <section className="landing-final-cta mt-shell" id="ritual" aria-labelledby="ritual-title" tabIndex={authPending ? undefined : -1}>
      <div className="mt-last-copy">
        <h2 id="ritual-title">Ready for your <em>first check-in?</em></h2>
        {configured ? (
          <AccountActionSlot labels={['Try the demo', 'Open app']} className="mt-pill mt-bright" arrow>
            {authPending ? null : action}
          </AccountActionSlot>
        ) : action}
      </div>
      {children}
    </section>
  );
}

const returnLinks = 'a[data-landing-preview], a[data-landing-resource], a[data-landing-auth], a[data-landing-account]';
type ReturnFragment = '#features' | '#feature-index' | '#pricing' | '#ritual';

function returnFragment(node: HTMLAnchorElement, hash?: string): ReturnFragment | null {
  // Following an example to the directory (or back) moves focus in-page.
  // The original fragment can still be either section when leaving for Help.
  if (hash === '#features' || hash === '#feature-index') {
    return node.getAttribute('data-landing-story') !== null || node.getAttribute('data-landing-guide') !== null ? hash : null;
  }
  if (hash === '#ritual' && node.getAttribute('data-landing-ritual') !== null) return hash;
  return hash === '#pricing' && node.getAttribute('data-landing-pricing') !== null ? hash : null;
}
type ReturnLink = {
  href: string; action: string | null; position: number; fragment: ReturnFragment | null;
  story: boolean; guide: string | null; tool: string | null;
};
// Browser Back can remount Welcome. Keep the fictional choices in memory for
// this history entry only. Guide URLs never carry edits or search text.
let pendingReturn: {
  entry: string; link: ReturnLink; edits: SampleEdits; tourPaused: boolean; teaPaused: boolean;
  tour: FeatureTourState | undefined;
} | undefined;

function matchesReturnLink(node: HTMLAnchorElement | undefined, link: Omit<ReturnLink, 'position'>): node is HTMLAnchorElement {
  return node !== undefined && node.getAttribute('href') === link.href &&
    (node.getAttribute('data-landing-story') !== null) === link.story &&
    node.getAttribute('data-landing-guide') === link.guide &&
    node.getAttribute('data-landing-tool') === link.tool &&
    node.getAttribute('data-landing-account') === link.action &&
    (!link.fragment || returnFragment(node, link.fragment) === link.fragment);
}

function landingFragment() {
  const section = window.location.hash.slice(1);
  return ['top', 'morning', 'features', 'feature-index', 'how', 'pricing', 'questions', 'ritual', 'main-content', 'about', 'purchase'].includes(section)
    ? document.getElementById(section) : null;
}

function focusLandingFragment() {
  const target = landingFragment();
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ behavior: 'instant', block: 'start' });
}

export function LandingPage({ configured = true, isAuthenticated = false, interruptedSignOut = false, authPending = false, failedHomeLink }: {
  configured?: boolean; isAuthenticated?: boolean; interruptedSignOut?: boolean; authPending?: boolean;
  failedHomeLink?: 'sign-in' | 'recovery' | 'account-invite' | 'expired-email-link' | null;
}) {
  const page = useRef<HTMLDivElement>(null);
  const headline = useRef<HTMLHeadingElement>(null);
  const focusedRouteLink = useRef<HTMLAnchorElement | null>(null);
  const clickOrigin = useRef<{ entry: string | null; hash: string } | null>(null);
  const routeOpener = useRef<{ node: HTMLAnchorElement; link: ReturnLink } | null>(null);
  const stories = useRef<MoneyStoriesHandle>(null);
  const historyEntry = typeof window === 'undefined' ? undefined : window.history?.state?.id;
  const initialReturn = useRef(pendingReturn?.entry === historyEntry ? pendingReturn : undefined);
  const storyHref = initialReturn.current?.link.story ? initialReturn.current.link.href : undefined;
  // Any demo link can carry sample edits. Only a tour link may select
  // a non-demo chapter when it shares a URL with Help or the footer.
  const [sample] = useState(() => landingSample(initialReturn.current?.link.href));
  const [edits, onChange] = useState(() => {
    const back = initialReturn.current;
    return back && !back.link.href.startsWith('/preview?') ? back.edits : sample.edits;
  });
  const [tourPaused, pauseTour] = useState(initialReturn.current?.tourPaused ?? false);
  const [teaPaused, pauseTea] = useState(initialReturn.current?.teaPaused ?? false);
  useFocusEffect(useCallback(() => {
    const target = routeOpener.current;
    routeOpener.current = null;
    const previous = pendingReturn;
    pendingReturn = undefined;
    if (!target && !previous) return;
    let stopRetry: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      const link = target?.link ?? (previous && window.history.state?.id === previous.entry ? previous.link : null);
      if (!link) return;
      const links = Array.from(page.current?.querySelectorAll<HTMLAnchorElement>(returnLinks) ?? [])
        .filter((node) => matchesReturnLink(node, link));
      const exact = target?.node ?? links[link.position];
      // A narrower layout can hide the header link. Find a visible link for
      // the same action, including when two account actions share a URL.
      // The reset notice can clear after the reader opens password settings.
      const fallback = () => links.find((node) => node.getClientRects().length > 0) ??
        (link.href === '/reset-password' ? headline.current : null);
      const fragment = link.fragment && window.location.hash === link.fragment
        ? page.current?.querySelector<HTMLElement>(link.fragment) : null;
      // WebKit can remount the page at the top. Scrolling only as far as
      // the last action clips its focus ring and leaves the tea offscreen.
      const scrollBlock: ScrollLogicalPosition = exact?.getAttribute('data-landing-ritual') === '' ? 'center' : 'nearest';
      const controls = { opener: matchesReturnLink(exact, link) ? exact : null, fallback, replaceFocus: fragment ?? null, scrollBlock };
      const restored = focusReturnedControl(controls, document);
      if (restored === 'wait' && (fragment || initialReturn.current?.link === link)) {
        focusReturnedControl({ ...controls, opener: null, fallback: () => fragment ?? landingFragment(), scrollBlock: 'start' }, document);
      }
      // A quick Back in Chromium can leave the original link focused the
      // entire time. It still needs the visibility check below.
      const retained = restored === 'skip' && controls.opener && document.activeElement === controls.opener;
      // Someone can also reach the directory just by scrolling from the
      // home page. WebKit restores that entry's scroll even without a hash.
      if ((!fragment && !link.guide) || (restored !== 'focused' && !retained)) return;

      // Back can restore the fragment's focus or just its scroll position
      // after the link was focused. Allow two paints for scroll restoration,
      // stopping immediately if the reader starts navigating.
      const entry = window.history.state?.id;
      const hash = window.location.hash;
      let remaining = 2;
      const settle = () => {
        if (window.history.state?.id !== entry || window.location.hash !== hash ||
            document.visibilityState !== 'visible') return stop();
        if (fragment && document.activeElement === fragment) {
          stop();
          focusReturnedControl(controls, document);
          return;
        }
        const opener = controls.opener;
        if (!opener || document.activeElement !== opener || !page.current) return stop();
        const bounds = opener.getBoundingClientRect();
        const pane = page.current.getBoundingClientRect();
        const margin = link.guide ? getComputedStyle(opener) : null;
        const top = margin ? Number.parseFloat(margin.scrollMarginTop) || 0 : 0;
        const bottom = margin ? Number.parseFloat(margin.scrollMarginBottom) || 0 : 0;
        if (bounds.top < pane.top + top || bounds.bottom > pane.bottom - bottom) {
          opener.scrollIntoView({ block: scrollBlock, inline: 'nearest', behavior: 'instant' });
        }
        if (--remaining > 0) retry = requestAnimationFrame(settle);
        else stop();
      };
      let retry = requestAnimationFrame(settle);
      function stop() {
        cancelAnimationFrame(retry);
        document.removeEventListener('focusin', onFocus, true);
        document.removeEventListener('pointerdown', stop, true);
        document.removeEventListener('keydown', stop, true);
        document.removeEventListener('wheel', stop, true);
        stopRetry = undefined;
      }
      function onFocus(event: FocusEvent) {
        if (event.target !== fragment) stop();
      }
      stopRetry = stop;
      document.addEventListener('focusin', onFocus, true);
      document.addEventListener('pointerdown', stop, true);
      document.addEventListener('keydown', stop, true);
      document.addEventListener('wheel', stop, { capture: true, passive: true });
    });
    return () => {
      cancelAnimationFrame(frame);
      stopRetry?.();
    };
  }, []));
  // On direct visits the initial fragment jump can run before the sections mount.
  // When returning from a route, give its opener priority over the fragment.
  useEffect(() => {
    if (!initialReturn.current) focusLandingFragment();
  }, []);
  const showAccountActions = configured && !authPending;
  const signedIn = showAccountActions && isAuthenticated;
  const publicContact = getPublicSupportContact();
  const resumeExit = signedIn && interruptedSignOut;
  const accountAction = resumeExit ? 'finish-sign-out' : signedIn ? 'open-app' : undefined;
  const primary = signedIn ? '/dashboard' : '/preview';
  const label = resumeExit ? 'Finish signing out' : signedIn ? 'Open app' : 'Open demo';

  useEffect(() => {
    const removed = focusedRouteLink.current;
    if (!removed || removed.isConnected) return;
    const doc = removed.ownerDocument;
    function restore() {
      if (doc.visibilityState !== 'visible') return;
      doc.removeEventListener('visibilitychange', restore);
      if (focusedRouteLink.current !== removed) return;
      focusedRouteLink.current = null;
      focusReturnedControl({ opener: null, fallback: () => headline.current }, doc);
    }
    if (doc.visibilityState === 'visible') restore();
    else doc.addEventListener('visibilitychange', restore);
    return () => doc.removeEventListener('visibilitychange', restore);
  }, [resumeExit, showAccountActions, signedIn]);

  return (
    <div className="mintea-landing" ref={page} data-recovery={resumeExit || undefined} data-mintea-site={publicSiteMode} data-mintea-sign-in={publicWebSignInMode} onFocusCapture={(event) => {
      focusedRouteLink.current = event.target.closest<HTMLAnchorElement>(returnLinks);
    }} onBlurCapture={(event) => {
      const anchor = event.target.closest<HTMLAnchorElement>(returnLinks);
      if (!anchor || focusedRouteLink.current !== anchor) return;
      const doc = anchor.ownerDocument;
      if (event.relatedTarget && event.relatedTarget !== doc.body && event.relatedTarget !== doc.documentElement) {
        focusedRouteLink.current = null;
        return;
      }
      queueMicrotask(() => {
        // A browser can blur an anchor before React finishes removing it.
        if (anchor.isConnected && doc.hasFocus() && doc.activeElement !== anchor && focusedRouteLink.current === anchor) {
          focusedRouteLink.current = null;
        }
      });
    }} onClickCapture={() => {
      // Expo may push the next history entry before the click bubbles.
      const id: unknown = window.history.state?.id;
      clickOrigin.current = {
        entry: typeof id === 'string' && id ? id : null,
        hash: window.location.hash,
      };
    }} onClick={(event) => {
      const origin = clickOrigin.current;
      clickOrigin.current = null;
      if (event.defaultPrevented && event.target instanceof Element) {
        const node = event.target.closest<HTMLAnchorElement>(returnLinks);
        routeOpener.current = null;
        pendingReturn = undefined;
        if (!node) return;
        const href = node.getAttribute('href');
        if (!href) return;
        const guide = node.getAttribute('data-landing-guide');
        const fragment = returnFragment(node, origin?.hash);
        const destination = {
          href, action: node.getAttribute('data-landing-account'), fragment, guide, tool: node.getAttribute('data-landing-tool'),
          story: node.getAttribute('data-landing-story') !== null,
        };
        // The same resource can appear in About and the footer. Count only
        // matching links so sign-in controls appearing above them don't shift the opener.
        const position = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>(returnLinks))
          .filter((candidate) => matchesReturnLink(candidate, destination)).indexOf(node);
        if (position < 0) return;
        const link = { ...destination, position };
        routeOpener.current = { node, link };
        if (origin?.entry) {
          // Only the public tour's own links need its filter. Keep typing
          // local to the directory and read it once, on navigation.
          const tour = link.guide || link.story ? stories.current?.snapshot() : undefined;
          pendingReturn = { entry: origin.entry, link, edits, tourPaused, teaPaused, tour };
        }
      }
    }}>
      <a className="mt-skip" href="#main-content">Skip to content</a>
      <header id="top" tabIndex={-1} className="mt-shell mt-topbar">
        <Brand />
        <nav aria-label="Main navigation">
          <LandingSectionLinks showAbout={Boolean(publicContact)} showPricing={configured} recovery={resumeExit} />
        </nav>
        <div className="mt-account">
          {resumeExit ? (
            <LandingLink key={label} href={primary} data-landing-account={accountAction} className="mt-pill">{label}<Arrow /></LandingLink>
          ) : configured ? (
            <>
              <AccountActionSlot labels={['Sign in', 'Profile']} className="mt-plain">
                {!showAccountActions ? null : signedIn ? (
                  <LandingLink key="profile" href={profileIdentityHref} data-landing-account="profile" aria-label="Profile. Switch account or sign out." className="mt-plain">
                    Profile
                  </LandingLink>
                ) : <LandingLink key="sign-in" href="/sign-in" className="mt-plain">Sign in</LandingLink>}
              </AccountActionSlot>
              {signedIn || authPending ? (
                <AccountActionSlot labels={['Open app']} className="mt-pill" arrow>
                  {signedIn ? <LandingLink key={label} href={primary} data-landing-account={accountAction} className="mt-pill">{label}<Arrow /></LandingLink> : null}
                </AccountActionSlot>
              ) : null}
            </>
          ) : (
            <>
              <LandingLink href="/help" className="mt-plain">Help</LandingLink>
              <LandingLink href={primary} className="mt-pill">{label}<Arrow /></LandingLink>
            </>
          )}
        </div>
        <CompactNavigation showAbout={Boolean(publicContact)} showPricing={configured} recovery={resumeExit} />
      </header>
      <main id="main-content" tabIndex={-1}>
        {resumeExit ? (
          <p className="mt-shell mt-exit-notice" role="alert">
            <strong>You’re still signed in.</strong> Finish signing out before sharing this browser.
          </p>
        ) : showAccountActions && failedHomeLink === 'account-invite' ? (
          <div className="mt-shell mt-link-notice" role="alert">
            <p><strong>Set up a Mintea password.</strong>{signedIn
              ? ' You’re signed in on this browser. In a private browser window, open Mintea and choose Sign in, then “Forgot your password?” Enter the email that received the invitation. Open the newest reset link in that same private window. If your mail app opens a regular window, close it before confirming and open the link in the private window instead.'
              : ' Enter the email that received the invitation. Request a reset link, then open it in this browser to choose a password.'}</p>
            <p>If you can’t access an existing account, visit Help. New account invitations are paused.</p>
            {signedIn ? <LandingLink href="/dashboard">Continue to your account</LandingLink>
              : <LandingLink href="/forgot-password?setup=account-invite">Set a Mintea password</LandingLink>}
          </div>
        ) : showAccountActions && failedHomeLink ? (
          <div className="mt-shell mt-link-notice" role="alert">
            <p><strong>This link didn’t work.</strong>{signedIn ? ' You’re still signed in on this browser.' : ' It may have expired or already been used.'}</p>
            {failedHomeLink === 'expired-email-link' ? <p>For an existing account, choose Forgot your password? on Sign in or visit Help. New invitations are paused.</p> : null}
            {failedHomeLink === 'recovery' ? (
              signedIn
                ? <LandingLink href="/reset-password">Review reset options</LandingLink>
                : <LandingLink href="/forgot-password">Request a new reset link</LandingLink>
            ) : signedIn ? (
              <LandingLink href="/help">Get sign-in help</LandingLink>
            ) : (
              <LandingLink href="/sign-in">Try signing in</LandingLink>
            )}
          </div>
        ) : null}
        <section className={resumeExit ? 'mt-shell mt-hero mt-hero-recovery' : 'mt-shell mt-hero'} aria-labelledby="headline">
          <div className="mt-intro">
            <h1 id="headline" ref={headline} tabIndex={-1}>{resumeExit ? 'Finish signing out' : <>Your money,<br />{' '}in a <em>minute.</em></>}</h1>
            {resumeExit ? null : <p>Check your spending, see upcoming bills and plan the day before your tea cools.</p>}
            <div className="mt-actions" data-entry-actions={configured && !signedIn ? '' : undefined}>
              {signedIn ? (
                <LandingLink key={label} href={primary} data-landing-account={accountAction} className="mt-pill mt-green">{label}<Arrow /></LandingLink>
              ) : null}
              {resumeExit ? null : (
                <LandingLink key="demo" href="/preview" className={signedIn ? 'mt-plain' : 'mt-pill mt-green'}
                  aria-describedby={signedIn ? undefined : 'demo-note'}>
                  Try the demo<Arrow />
                </LandingLink>
              )}
              {signedIn ? null : configured ? (
                <AccountActionSlot labels={['Sign in']} className="mt-pill mt-hero-secondary">
                  {showAccountActions ? <LandingLink href="/sign-in" className="mt-pill mt-hero-secondary">Sign in</LandingLink> : null}
                </AccountActionSlot>
              ) : <a className="mt-plain" href="#purchase">Plan a purchase<Arrow /></a>}
            </div>
            {!signedIn ? (
              <small id="demo-note" className="mt-demo-note">
                {configured ? 'Explore a fictional household. No sign-in needed.' : 'Explore a fictional household. No account needed to try the demo.'}
              </small>
            ) : null}
            {showAccountActions && !signedIn ? (
              <small className="mt-demo-note mt-signup-note">
                New accounts are paused. <LandingLink href="/sign-in?mode=sign-up">Check signup status</LandingLink>
              </small>
            ) : null}
          </div>
          {resumeExit ? null : <RitualScene edits={edits} />}
        </section>
        {resumeExit ? null : (
          <section id="morning" tabIndex={-1} className="mt-shell mt-morning" aria-labelledby="morning-title">
            <div>
              <h2 id="morning-title">How’s your <em>net worth?</em></h2>
              <p>See what you own minus what you owe. Pick a time period and slide along the chart to explore a fictional household’s balances.</p>
              <LandingLink href="/preview?section=accounts" className="mt-story-link">See the sample accounts<Arrow /></LandingLink>
            </div>
            <BalanceStory />
          </section>
        )}
        {!signedIn && !authPending && !failedHomeLink ? <PurchasePlanner /> : null}
        {resumeExit ? null : <>
          <MoneyStories ref={stories} initialTour={initialReturn.current?.tour}
            initialSection={sample.section} edits={edits} onChange={onChange} paused={tourPaused} pause={pauseTour}
            returnHref={storyHref} returnGroup={initialReturn.current?.link.guide} />
          <HowItWorks />
        </>}
        {configured && !resumeExit ? <FreePlan signedIn={signedIn} pending={authPending} /> : null}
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
        {resumeExit ? null : (
          <ClosingScene primary={primary} label={signedIn ? label : 'Try the demo'}
            accountAction={accountAction} configured={configured} authPending={authPending}>
            <FinalTeaScene paused={teaPaused} pause={pauseTea} />
          </ClosingScene>
        )}
        {publicContact ? <PublicCompany contact={publicContact} /> : null}
      </main>
      <footer className="mt-shell mt-foot">
        <Brand />
        <nav aria-label="Footer">
          {publicContact ? <a href="#about">About Mintea</a> : null}
          {resumeExit ? null : <LandingLink href="/preview">Demo</LandingLink>}
          <LandingLink href="/help">Help</LandingLink>
          <LandingLink href="/privacy">Privacy policy</LandingLink>
          <LandingLink href="/terms">Connect terms</LandingLink>
          <LandingLink href="/delete-account">Delete account</LandingLink>
          {configured ? (
            <AccountActionSlot labels={['Sign in', 'Overview']} className="mt-footer-account">
              {showAccountActions ? (
                <LandingLink key={signedIn ? label : 'sign-in'} href={signedIn ? primary : '/sign-in'} data-landing-account={accountAction}>
                  {resumeExit ? label : signedIn ? 'Overview' : 'Sign in'}
                </LandingLink>
              ) : null}
            </AccountActionSlot>
          ) : null}
        </nav>
      </footer>
    </div>
  );
}
