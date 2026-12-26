import { formatMoney } from '@mintea/core';
import { sampleAccounts, sampleCashFlow, samplePurchase, sampleRows } from '../../lib/sample';
import { Arrow } from './MoneyStories.web';
import { LandingLink } from './LandingLink.web';

function AccountArt() {
  const checking = sampleAccounts[0]!;
  return (
    <div className="mt-print mt-wallet" aria-hidden="true">
      <div className="mt-fanned" />
      <div className="mt-fanned mt-fanned-middle" />
      <div className="mt-banknote">
        <span>{checking.name}</span>
        <strong>{formatMoney(checking.cents)}</strong>
        <svg viewBox="0 0 160 150" fill="none" stroke="currentColor">
          {Array.from({ length: 19 }, (_, i) => (
            <path key={i} d={`M4 143Q${84 + i * 6} ${116 + i * 1.5} 146 6Q${33 - i * 2} ${23 + i * 4} 4 143Z`} />
          ))}
        </svg>
      </div>
    </div>
  );
}

function PurchaseArt() {
  return (
    <div className="mt-print mt-basket" aria-hidden="true">
      <div className="mt-bill-slip">
        <svg width="34" height="34" viewBox="0 0 40 40" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 15h32l-3 17q0 3-3 3H10q-3 0-3-3ZM14 21v8m6-8v8m6-8v8M10 15l6-11m14 11L24 4" />
        </svg>
        <b>{samplePurchase.name}</b>
        <span>{formatMoney(samplePurchase.amountCents)}</span>
        <i /><i /><i />
      </div>
      <div className="mt-checked">
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m5 12 4 4 10-10" />
        </svg>
        Groceries
      </div>
    </div>
  );
}

function FlowArt() {
  const flow = sampleCashFlow(sampleRows());
  return (
    <div className="mt-print mt-flow" aria-hidden="true">
      <div className="mt-flow-sheet">
        <span>June cash flow</span>
        <strong>{formatMoney(flow.netCents, { signDisplay: 'exceptZero' })}</strong>
        <div className="mt-flow-track"><i style={{ width: '100%' }} /></div>
        <div className="mt-flow-track"><i style={{ width: `${flow.spendingCents / flow.incomeCents * 100}%` }} /></div>
        <div className="mt-flow-key"><span>Income</span><span>Spending</span></div>
      </div>
    </div>
  );
}

const steps = [
  {
    title: 'See your accounts', art: AccountArt, path: 'accounts', action: 'See sample accounts',
    body: 'See how checking, savings, investments, and debt add up to net worth.',
  },
  {
    title: 'Review a purchase', art: PurchaseArt, path: 'review', action: 'Categorize a purchase',
    body: 'Put a purchase in a category and see the budget update.',
  },
  {
    title: 'Follow the money', art: FlowArt, path: 'report', action: 'Explore cash flow',
    body: 'Compare June income and spending, then browse the sample transactions.',
  },
];

export function HowItWorks() {
  return (
    <section className="mt-shell mt-steps" id="how" tabIndex={-1} aria-labelledby="steps-title">
      <div className="mt-tour-heading">
        <h2 id="steps-title">Try a month in Mintea.</h2>
        <p>Explore a sample household.<br />No sign-up or bank login needed.</p>
      </div>
      <ol>
        {steps.map(({ title, art: Art, path, body, action }) => (
          <li key={path}>
            <LandingLink href={`/preview?section=${path}`} aria-labelledby={`tour-${path} tour-${path}-action`} aria-describedby={`tour-${path}-description`}>
              <Art />
              <h3 id={`tour-${path}`}>{title}</h3>
              <p id={`tour-${path}-description`}>{body}</p>
              <span className="mt-story-link" id={`tour-${path}-action`}>{action}<Arrow /></span>
            </LandingLink>
          </li>
        ))}
      </ol>
    </section>
  );
}
