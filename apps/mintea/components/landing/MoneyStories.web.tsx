import { LisbonSkyline } from '../sample/LisbonSkyline.web';
import { useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { budgetTotal, estimateSavingsGoal, formatFullDate, formatMoney, formatShortDate } from '@mintea/core';
import {
  createSampleEdits, sampleBills, sampleBillSummary, sampleBudgetGroups, sampleContributions, sampleDate, sampleGoal, samplePurchase,
  sampleRows, sampleSpending, sampleStoryEdits, sampleStoryLink, toggleSampleBill, type SampleEdits, type SampleStory,
} from '../../lib/sample';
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
] satisfies { key: SampleStory; label: string; question: string; emphasis: string; body: string; action: string }[];

/** A line engraving behind the preview, cropped by the section at any width. */
function Engraving() {
  return (
    <svg className="mt-engraving" viewBox="0 0 1000 820" aria-hidden="true" fill="none" stroke="currentColor">
      {Array.from({ length: 45 }, (_, i) => (
        <ellipse key={i} cx="500" cy="410" rx={308 + i * 5.9} ry={164 + i * 5.6}
          transform={`rotate(${-77 + i * 1.45} 500 410)`} />
      ))}
    </svg>
  );
}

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

const examples = { budget: BudgetExample, bills: BillsExample, goal: GoalExample };

export function MoneyStories({ returnHref }: { returnHref?: string | undefined } = {}) {
  const restored = useMemo(() => {
    const [path, query] = returnHref?.split('?') ?? [];
    if (path !== '/preview') return null;
    const params = new URLSearchParams(query);
    const section = params.get('section');
    const story = stories.find(({ key }) => key === section);
    if (!story) return null;
    const edits = sampleStoryEdits({ section, basket: params.get('basket'), paid: params.get('paid'), monthly: params.get('monthly') });
    return { story, edits };
  }, [returnHref]);
  const [story, choose] = useState(restored?.story ?? stories[0]!);
  const [edits, change] = useState(() => restored?.edits ?? createSampleEdits());
  const assigned = edits.assignments[samplePurchase.id] === 'Groceries';
  const paidCount = edits.paid.length;
  return (
    <section className="mt-stories" id="features" tabIndex={-1} aria-labelledby="features-title">
      <div className="mt-shell mt-story-grid">
        <div className="mt-story-copy">
          <div className="mt-options" data-story={story.key} role="group" aria-label="Explore features">
            {stories.map((item) => (
              <button type="button" aria-controls="feature-detail feature-example" key={item.key} onClick={() => choose(item)} aria-pressed={item.key === story.key}>
                {item.label}
              </button>
            ))}
          </div>
          <div className="mt-story-details" id="feature-detail" aria-live="polite" aria-atomic="true">
            {stories.map(item => {
              const outcome = item.key === 'budget' ? `${samplePurchase.name} is in Groceries. Undo to restore the June budget.`
                : item.key === 'bills' ? `${paidCount} of ${sampleBills.length} marked paid. Uncheck a bill to add it back to the total.`
                  : null;
              const showOutcome = item.key === 'budget' ? assigned : item.key === 'bills' && paidCount > 0;
              return (
                <div key={item.key} inert={item !== story} aria-hidden={item !== story}>
                  <h2 id={item === story ? 'features-title' : undefined}>{item.question}<br /><em>{item.emphasis}</em></h2>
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
        <div className="mt-example-stage" id="feature-example">
          <Engraving />
          <div className="mt-example">
            {/* Let the tallest example size the card at this text scale.
                Only the selected example is interactive or announced. */}
            {stories.map(item => {
              const Example = examples[item.key];
              return (
                <div key={item.key} className="mt-example-page" inert={item !== story} aria-hidden={item !== story}>
                  <Example edits={edits} onChange={change} />
                </div>
              );
            })}
          </div>
        </div>
        <LandingLink href={sampleStoryLink(story.key, edits)} className="mt-story-link" data-landing-story="">{story.action}<Arrow /></LandingLink>
      </div>
    </section>
  );
}
