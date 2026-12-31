import { LisbonSkyline } from '../sample/LisbonSkyline.web';
import { useImperativeHandle, useLayoutEffect, useRef, useState, type Dispatch, type Ref, type SetStateAction } from 'react';
import { budgetTotal, estimateSavingsGoal, formatFullDate, formatMoney, formatShortDate } from '@mintea/core';
import {
  sampleBills, sampleBillSummary, sampleBudgetGroups, sampleContributions, sampleDate, sampleGoal, samplePurchase,
  sampleRows, sampleSpending, sampleStoryLink, toggleSampleBill, type SampleEdits, type SampleStory,
} from '../../lib/sample';
import { FeatureIcon, FeatureIndex, jumpToFeature, type FeatureIndexHandle, type FeatureIndexState } from './FeatureIndex.web';
import { FeatureArt, useFeatureMotion } from './FeatureMotion.web';
import { featureCount, featureGuide, type FeatureKey } from './featureGuide';
import {
  AccountsExample, ActivityExample, CashFlowExample, CreditExample, InvestingExample, PrivacyExample,
} from './FeatureExamples.web';
import { LandingLink } from './LandingLink.web';

export function Arrow() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 12h16m-7-7 7 7-7 7" />
    </svg>
  );
}

const stories = [
  {
    key: 'budget', label: 'Budget', question: 'What’s left', emphasis: 'to spend?',
    body: 'Put the Cove Market purchase in Groceries to update your June budget.',
    action: 'Explore the budget',
  },
  {
    key: 'bills', label: 'Bills', question: 'What’s due', emphasis: 'next?',
    body: 'Mark a bill paid to see how much is still due in the next 30 days.',
    action: 'Open the bill calendar',
  },
  {
    key: 'goal', label: 'Goals', question: 'How soon', emphasis: 'can I go?',
    body: 'Change your monthly savings to see when you could take a trip to Lisbon.',
    action: 'Compare savings dates',
  },
  {
    key: 'accounts', label: 'Accounts', question: 'What do I own', emphasis: 'and owe?',
    body: 'Switch between assets and debts to see both sides of your net worth.',
    action: 'Explore sample accounts',
  },
  {
    key: 'activity', label: 'Activity', question: 'Where did', emphasis: 'it go?',
    body: 'Choose a type to see the total and up to three recent transactions.',
    action: 'Browse June activity',
  },
  {
    key: 'report', label: 'Reports', question: 'How much', emphasis: 'did I keep?',
    body: 'Compare spending with what’s left of June’s income. The figures include refunds.',
    action: 'Follow the cash flow',
  },
  {
    key: 'investing', label: 'Investing', question: 'How’s my', emphasis: 'portfolio?',
    body: 'See how a retirement balance changed over a month, a quarter or a year, including deposits.',
    action: 'How to track returns', href: '/help?topic=holdings',
  },
  {
    key: 'credit', label: 'Credit', question: 'Has my', emphasis: 'score changed?',
    body: 'Compare scores you enter yourself. Mintea doesn’t request your credit file.',
    action: 'Where to find a score', href: '/help?topic=credit-score',
  },
  {
    key: 'privacy', label: 'Privacy', question: 'What’s on', emphasis: 'display?',
    body: 'Try hiding the balances on this card. In the app, choose what appears on Overview.',
    action: 'Read the privacy guide', href: '/privacy',
  },
] as const satisfies readonly {
  key: FeatureKey; label: string; question: string; emphasis: string; body: string; action: string; href?: string;
}[];

type ExampleProps = { edits: SampleEdits; onChange: Dispatch<SetStateAction<SampleEdits>> };

function BudgetExample({ edits, onChange }: ExampleProps) {
  const spending = sampleSpending(sampleRows(edits.assignments));
  const total = budgetTotal(spending);
  const assigned = edits.assignments[samplePurchase.id] === 'Groceries';
  return (
    <>
      <div className="mt-example-head"><b>June budget</b><span>Sample · {formatShortDate(sampleDate)}</span></div>
      <div className="mt-example-result" aria-live="polite" aria-atomic="true">
        <strong key={total.remainingCents} className="mt-value">{formatMoney(total.remainingCents)}</strong> left in planned categories
      </div>
      <div className="mt-bars">
        {sampleBudgetGroups(spending).map(({ category, spentCents, plannedCents }) => (
          <div key={category} className="mt-limit">
            <div><b>{category}</b><span>{formatMoney(spentCents)} of {formatMoney(plannedCents, { hideCents: true })}</span></div>
            <div aria-hidden="true"><i style={{ width: `${100 * spentCents / plannedCents}%` }} /></div>
          </div>
        ))}
      </div>
      <div className="mt-review-charge" data-assigned={assigned}>
        <div>
          <b>{samplePurchase.name}</b>
          <span>{formatMoney(-samplePurchase.amountCents)} · {assigned ? 'Groceries' : 'Uncategorized'}</span>
        </div>
        <button type="button" onClick={() => onChange((current) => ({
          ...current,
          assignments: current.assignments[samplePurchase.id] === 'Groceries' ? {} : { [samplePurchase.id]: 'Groceries' },
        }))}>
          {assigned ? 'Undo category' : 'Add to Groceries'}
        </button>
      </div>
    </>
  );
}

function BillsExample({ edits, onChange }: ExampleProps) {
  const { upcoming, dueCents: total } = sampleBillSummary(edits.paid);
  return (
    <>
      <div className="mt-example-head"><b>Next 30 days</b><span>Sample · {formatShortDate(sampleDate)}</span></div>
      <div className="mt-example-result" aria-live="polite" aria-atomic="true">
        <strong key={total} className="mt-value">{formatMoney(total)}</strong> {upcoming.length ? 'still expected' : 'All caught up'}
      </div>
      <div className="mt-bill-list">
        {sampleBills.map(({ bill, date, amountCents }) => {
          const paid = edits.paid.includes(bill.id);
          return (
            <button key={bill.id} type="button" className="mt-due" role="checkbox" aria-checked={paid}
              aria-label={`Mark ${bill.name} paid, ${formatShortDate(date)}, ${formatMoney(amountCents)}`}
              onClick={() => onChange((current) => ({ ...current, paid: toggleSampleBill(current.paid, bill.id) }))}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.6" />
                <path d="m7.5 12 3 3 6-6" pathLength="1" stroke="var(--on-accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <b>{bill.name}<time dateTime={date}>{formatShortDate(date)}{paid && ' · Paid'}</time></b>
              <span>{formatMoney(amountCents)}</span>
            </button>
          );
        })}
      </div>
      <small>For practice only. Checking a bill moves no money.</small>
    </>
  );
}

function GoalExample({ edits, onChange }: ExampleProps) {
  const estimate = estimateSavingsGoal({ ...sampleGoal, monthlyCents: edits.monthlyCents }, sampleDate);
  return (
    <>
      <div className="mt-example-head"><b>{sampleGoal.name}</b><span>Sample goal</span></div>
      <div className="mt-example-result" aria-live="polite" aria-atomic="true">
        <strong key={estimate.months} className="mt-value">{estimate.months} months</strong> to reach {formatMoney(sampleGoal.targetCents, { hideCents: true })}
        {estimate.completionDate ? <> by <time dateTime={estimate.completionDate}>{formatFullDate(estimate.completionDate)}</time></> : null}
      </div>
      <div className="mt-flight">
        <LisbonSkyline />
      </div>
      <div className="mt-limit">
        <div><b>{formatMoney(sampleGoal.savedCents, { hideCents: true })} saved</b><span>{formatMoney(estimate.remainingCents, { hideCents: true })} to go</span></div>
        <div aria-hidden="true"><i style={{ width: `${estimate.progress * 100}%` }} /></div>
      </div>
      <span className="mt-contribute-label">Set aside each month</span>
      <div className="mt-periods" role="group" aria-label="Sample monthly contribution">
        {sampleContributions.map((amount) => (
          <button key={amount} type="button" aria-pressed={edits.monthlyCents === amount}
            onClick={() => onChange((current) => ({ ...current, monthlyCents: amount }))}>
            {formatMoney(amount, { hideCents: true })}
          </button>
        ))}
      </div>
      <small>Starting next month, with no interest or withdrawals.</small>
    </>
  );
}

const examples = {
  budget: BudgetExample, bills: BillsExample, goal: GoalExample, accounts: AccountsExample,
  activity: ActivityExample, report: CashFlowExample, investing: InvestingExample, credit: CreditExample, privacy: PrivacyExample,
};

export type FeatureTourState = { story: FeatureKey; directory: FeatureIndexState | undefined };
export type MoneyStoriesHandle = { snapshot: () => FeatureTourState };

export function MoneyStories({ ref, initialTour, initialSection, edits, onChange, returnHref, returnGroup, paused, pause }: ExampleProps & {
  ref?: Ref<MoneyStoriesHandle>;
  initialTour?: FeatureTourState | undefined;
  initialSection: SampleStory; returnHref?: string | undefined;
  returnGroup?: string | null | undefined;
  paused: boolean; pause: (value: boolean) => void;
}) {
  const [story, choose] = useState(() =>
    stories.find(item => item.key === initialTour?.story) ??
    stories.find(item => 'href' in item && item.href === returnHref) ??
    stories.find(item => item.key === returnGroup) ??
    stories.find(item => item.key === initialSection) ?? stories[0]);
  const stage = useFeatureMotion(paused);
  const directory = useRef<FeatureIndexHandle>(null);
  useImperativeHandle(ref, () => ({
    snapshot: () => ({ story: story.key, directory: directory.current?.snapshot() }),
  }), [story]);
  const group = featureGuide.find(item => item.key === story.key)!;
  const swipe = useRef<{ pointer: number; x: number; y: number } | null>(null);
  const index = stories.indexOf(story);
  const adjacent = (step: number) => stories[(index + step + stories.length) % stories.length]!;
  const assigned = edits.assignments[samplePurchase.id] === 'Groceries';
  const paidCount = edits.paid.length;
  // A directory shortcut should announce the requested example when the
  // region receives focus. Its label changes in the next React commit.
  const fromDirectory = useRef(false);
  useLayoutEffect(() => {
    if (!fromDirectory.current) return;
    fromDirectory.current = false;
    jumpToFeature('features');
  }, [story]);
  const openStory = (key: FeatureKey) => {
    if (story.key === key) return jumpToFeature('features');
    fromDirectory.current = true;
    choose(stories.find(item => item.key === key)!);
  };
  return (
    <>
      <section className="mt-stories" id="features" tabIndex={-1} aria-labelledby="features-title"
        ref={stage} data-story={story.key} data-paused={paused}>
        <div className="mt-shell mt-feature-controls">
          <div className="mt-tour-bar">
            <div className="mt-tour-step">
              <button type="button" aria-label="Previous feature" onClick={() => choose(adjacent(-1))}><Arrow /></button>
              <span aria-hidden="true"><b>{String(index + 1).padStart(2, '0')}</b> / {String(stories.length).padStart(2, '0')}</span>
              <button type="button" aria-label="Next feature" onClick={() => choose(adjacent(1))}><Arrow /></button>
              <button type="button" className="mt-tour-play" aria-label={paused ? 'Resume feature animation' : 'Pause feature animation'}
                onClick={() => pause(!paused)}>
                <svg width="17" height="17" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                  <path d={paused ? 'M5 2 18 10 5 18Z' : 'M5 3h3v14H5ZM12 3h3v14h-3Z'} />
                </svg>
              </button>
            </div>
            <button type="button" className="mt-tour-browse" onClick={() => jumpToFeature('feature-index')}>
              All {featureCount} features <Arrow />
            </button>
          </div>
          <div className="mt-options" role="group" aria-label="Explore features">
            {stories.map((item, i) => (
              <button type="button" aria-controls="feature-detail feature-example" key={item.key}
                onClick={() => choose(item)} aria-pressed={item === story} onKeyDown={event => {
                  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? stories.length - 1
                    : event.key === 'ArrowRight' ? (i + 1) % stories.length
                    : event.key === 'ArrowLeft' ? (i - 1 + stories.length) % stories.length : null;
                  if (next === null) return;
                  event.preventDefault();
                  event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
                  choose(stories[next]!);
                }}>
                <FeatureIcon name={item.key} /><span>{item.label}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="mt-shell mt-story-grid">
          <div className="mt-story-copy">
            <div className="mt-story-details" id="feature-detail" aria-live="polite" aria-atomic="true">
              {stories.map(item => {
                const outcome = item.key === 'budget' ? samplePurchase.name + ' is in Groceries. Undo to restore the June budget.'
                  : item.key === 'bills' ? paidCount + ' of ' + sampleBills.length + ' marked paid. Uncheck a bill to add it back to the total.'
                    : null;
                const showOutcome = item.key === 'budget' ? assigned : item.key === 'bills' && paidCount > 0;
                return (
                  <div key={item.key} inert={item !== story} aria-hidden={item !== story}>
                    {/* Keep a word boundary in the spoken heading when the visual line break swallows the space. */}
                    <h2 id={item === story ? 'features-title' : undefined} aria-label={`${item.question} ${item.emphasis}`}>
                      {item.question}{' '}<br /><em>{item.emphasis}</em>
                    </h2>
                    {outcome ? (
                      <div className="mt-story-description">
                        <p aria-hidden={showOutcome}>{item.body}</p>
                        <p aria-hidden={!showOutcome}>{outcome}</p>
                      </div>
                    ) : <p>{item.body}</p>}
                  </div>
                );
              })}
            </div>
          </div>
          <div className="mt-example-stage" id="feature-example" onPointerDown={event => {
            if (!event.isPrimary) { swipe.current = null; return; }
            if (event.pointerType !== 'touch' || (event.target as Element).closest('button, a, input')) return;
            swipe.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
            event.currentTarget.setPointerCapture(event.pointerId);
          }} onPointerCancel={() => { swipe.current = null; }} onPointerUp={event => {
            const start = swipe.current;
            swipe.current = null;
            if (!start || event.pointerId !== start.pointer) return;
            const dx = event.clientX - start.x;
            if (Math.abs(dx) > Math.max(50, Math.abs(event.clientY - start.y) * 1.5)) choose(adjacent(dx < 0 ? 1 : -1));
          }}>
            <FeatureArt />
            <div className="mt-example" key={story.key}>
              {stories.map(item => {
                const Example = examples[item.key];
                return (
                  <div key={item.key} className="mt-example-page" inert={item !== story} aria-hidden={item !== story}>
                    {item === story && <Example edits={edits} onChange={onChange} />}
                  </div>
                );
              })}
            </div>
          </div>
          <div className="mt-story-actions">
            <LandingLink href={'href' in story ? story.href : sampleStoryLink(story.key, edits)}
              className="mt-story-link" data-landing-story="">{story.action}<Arrow /></LandingLink>
            <button type="button" className="mt-related" aria-controls="feature-index"
              aria-label={group.tools.length + ' related tools for ' + group.name}
              onClick={() => directory.current?.show(story.key)}>
              {group.tools.length} related tools <Arrow />
            </button>
          </div>
        </div>
      </section>
      <FeatureIndex ref={directory} onExplore={openStory} returnGroup={returnGroup} initialIndex={initialTour?.directory} />
    </>
  );
}
