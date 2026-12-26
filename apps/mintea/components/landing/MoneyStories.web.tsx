import { useState, type Dispatch, type SetStateAction } from 'react';
import { budgetTotal, estimateSavingsGoal, formatFullDate, formatMoney, formatShortDate } from '@mintea/core';
import {
  createSampleEdits, sampleBills, sampleBillSummary, sampleBudgetGroups, sampleDate, sampleGoal, samplePurchase,
  sampleRows, sampleSpending, sampleStoryLink, toggleSampleBill, type SampleEdits, type SampleStory,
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
    body: 'Add the Cove Market purchase to Groceries. Watch the category and your monthly budget update together.',
    action: 'Explore the budget',
  },
  {
    key: 'bills', label: 'Bills', question: 'What’s due', emphasis: 'next?',
    body: 'See subscriptions alongside the big bills. Check off a payment to see how much is still due in the next 30 days.',
    action: 'Open the bill calendar',
  },
  {
    key: 'goal', label: 'Goals', question: 'How soon', emphasis: 'can I go?',
    body: 'Try a different monthly contribution for a trip to Lisbon. See how much sooner you could have the money set aside.',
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
        <svg viewBox="0 0 400 100" fill="none" aria-hidden="true">
          <circle cx="347" cy="45" r="33" fill="#FFD674" />
          <path d="M0 90Q83 75 134 79T235 62Q298 30 400 43V100H0Z" fill="#a9debd" />
          <path d="M225 65V34l14-10 14 10v28m10-8V35l19-10 15 8v35m39 0V45l23-13 25 13v31" fill="#fff3d5" />
          <path d="m219 36 20-14 19 14zm37 0 26-14 21 14zm73 10 30-16 31 16z" fill="#e57e50" />
          <path d="M312 64V31h2V16l10-13 10 13v15h2v32M112 88V67h8v-9h23v8h6v19" fill="#fffae8" />
          <path d="M315 17 324 2l9 15zm-6 15h30v2h-30zM116 59h32v3h-32z" fill="#bd674d" />
          <path d="M320 28v-4a4 4 0 0 1 8 0v4zM320 41h8v6h-8zM232 39h5v8h-5zm10 0h5v8h-5zm30 1h6v9h-6zm12 0h6v9h-6zm71 11h7v10h-7z" fill="#28806b" />
          <path d="M0 94C120 63 152 94 237 63S365 80 400 67V100H0Z" fill="#40b48b" />
          <path d="M0 81Q68 74 157 91T302 84T400 75V100H0Z" fill="#007b5b" />
          <path d="M17 60Q73 0 160 25" stroke="#237758" strokeWidth="1.8" strokeDasharray="4 6" strokeLinecap="round" />
          <path d="m195 34-11-11-8-2 4 8-14-3-3-5-4-1 1 8-5 6 4 1 6-3 13 5-8 6 7 2 15-6 11 3q8-1 1-5z" fill="#0a4233" />
        </svg>
      </div>
      <div className="mt-limit">
        <div><b>{formatMoney(sampleGoal.savedCents, { hideCents: true })} saved</b><span>{formatMoney(estimate.remainingCents, { hideCents: true })} to go</span></div>
        <div aria-hidden="true"><i style={{ width: `${estimate.progress * 100}%` }} /></div>
      </div>
      <span className="mt-contribute-label">Set aside each month</span>
      <div className="mt-periods" role="group" aria-label="Sample monthly contribution">
        {[20_000, 40_000, 80_000].map((amount) => (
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

export function MoneyStories() {
  const [story, choose] = useState(stories[0]!);
  const [edits, change] = useState(() => createSampleEdits());
  const Example = story.key === 'budget' ? BudgetExample : story.key === 'bills' ? BillsExample : GoalExample;
  return (
    <section className="mt-stories" id="features" tabIndex={-1} aria-labelledby="features-title">
      <div className="mt-shell mt-story-grid">
        <div className="mt-story-copy">
          <div className="mt-options" role="group" aria-label="Explore features">
            {stories.map((item) => (
              <button type="button" aria-controls="feature-detail feature-example" key={item.key} onClick={() => choose(item)} aria-pressed={item.key === story.key}>
                {item.label}
              </button>
            ))}
          </div>
          <div id="feature-detail" aria-live="polite" aria-atomic="true">
            <h2 id="features-title">{story.question}<br /><em>{story.emphasis}</em></h2>
            <p>{story.body}</p>
          </div>
        </div>
        <div className="mt-example-stage" id="feature-example">
          <Engraving />
          <div className="mt-example" key={story.key}>
            <Example edits={edits} onChange={change} />
          </div>
        </div>
        <LandingLink href={sampleStoryLink(story.key, edits)} className="mt-story-link">{story.action}<Arrow /></LandingLink>
      </div>
    </section>
  );
}
