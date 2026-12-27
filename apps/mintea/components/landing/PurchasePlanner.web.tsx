import { useCallback, useId, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { formatMoney, isPlanningAmount, MAX_PLAN_CENTS, parseMoney, reviewPurchasePlan } from '@mintea/core';

const fields = [
  { key: 'income', label: 'Monthly take-home pay' },
  { key: 'costs', label: 'Usual monthly costs' },
  { key: 'price', label: 'Purchase price' },
] as const;
const blank = { income: '', costs: '', price: '' };
const example = { income: '4,200', costs: '3,650', price: '1,200' };
const durations = [1, 3, 6, 12];
type FieldKey = keyof typeof blank;
const money = (cents: number) => formatMoney(cents, { hideCents: cents % 100 === 0 });

function amount(input: string, key: FieldKey) {
  const cents = parseMoney(input);
  return cents !== null && isPlanningAmount(cents) && (key !== 'price' || cents > 0) ? cents : null;
}

function explain(plan: NonNullable<ReturnType<typeof reviewPurchasePlan>>, months: number) {
  if (plan.earliestMonths === null) {
    return plan.baselineCents < 0
      ? 'Your usual costs already exceed take-home pay. A longer timeline alone won’t close the gap.'
      : 'Your usual costs use all your take-home pay. You’d need to free up money to save for this purchase.';
  }
  if (plan.leftCents < 0) {
    return plan.earliestMonths > 12
      ? 'Even a year would leave a gap at this pace.'
      : 'Using all your spare cash would take ' + plan.earliestMonths + ' months.';
  }
  if (plan.leftCents === 0) return 'This uses all your spare cash in the first month, leaving no cushion.';
  if (months === 1) return 'This is what would remain from one month’s income after your costs and the purchase.';
  return 'This is the least you’d have left in any month while saving for the purchase.';
}

// Keep cents with their dollars when enlarged text must wrap.
function groupedAmount(value: string) {
  return value.split(',').flatMap((group, index) => index ? [',', <wbr key={index} />, group] : [group]);
}

function PlanResult({ draft, months }: { draft: typeof blank; months: number }) {
  const incomeCents = amount(draft.income, 'income');
  const spendingCents = amount(draft.costs, 'costs');
  const price = amount(draft.price, 'price');
  const plan = incomeCents !== null && spendingCents !== null && price !== null
    ? reviewPurchasePlan({ incomeCents, spendingCents }, price, months) : null;
  const short = plan && plan.leftCents < 0;
  const result = plan ? money(Math.abs(plan.leftCents)) : '—';
  const share = plan ? Math.min(1, plan.firstMonthCents / Math.max(1, plan.baselineCents)) : 0;
  return (
    <div className="mt-purchase-result" data-short={short || undefined}>
      <div role="status" aria-live="polite" aria-atomic="true">
        <span>{short ? 'First month shortfall' : 'Left in the first month'}</span>
        <strong data-long={result.length > 10 || undefined}>{groupedAmount(result)}</strong>
        <p>{plan ? explain(plan, months) : 'Enter all three amounts to see what would be left after setting money aside.'}</p>
      </div>
      <div className="mt-purchase-meter" aria-hidden="true">
        <span style={{ transform: 'scaleX(' + share + ')' }} />
      </div>
      <dl>
        <div><dt>{plan && plan.baselineCents < 0 ? 'Usual shortfall' : 'After usual costs'}</dt>
          <dd>{plan ? groupedAmount(money(Math.abs(plan.baselineCents))) : '—'}</dd></div>
        <div><dt>{plan?.lighterMonths ? 'First month’s deposit' : 'Set aside per month'}</dt>
          <dd>{plan ? groupedAmount(money(plan.firstMonthCents)) : '—'}</dd></div>
      </dl>
      {plan && plan.lighterMonths > 0 ? (
        <small>{plan.lighterMonths === 1 ? 'Set aside one cent less in the last month.'
          : 'Set aside one cent less in each of the last ' + plan.lighterMonths + ' months.'}</small>
      ) : null}
    </div>
  );
}

/** No account, URL parameters, form submission or storage. The demo has its own fictional data. */
export function PurchasePlanner() {
  const id = useId();
  const [draft, setDraft] = useState(blank);
  const [months, setMonths] = useState(3);
  const [visited, setVisited] = useState<Partial<Record<FieldKey, boolean>>>({});
  const [sample, setSample] = useState(false);
  const clear = useCallback(() => {
    setDraft(blank);
    setMonths(3);
    setVisited({});
    setSample(false);
  }, []);
  useFocusEffect(useCallback(() => {
    // Expo keeps earlier routes mounted. A return to Welcome should start fresh.
    const restore = (event: PageTransitionEvent) => { if (event.persisted) clear(); };
    window.addEventListener('pagehide', clear);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('pageshow', restore);
      clear();
    };
  }, [clear]));

  const empty = fields.every(({ key }) => !draft[key]);
  const source = !sample || empty ? 'Your amounts' : draft === example ? 'Example amounts' : 'Edited example';
  return (
    <section className="mt-shell mt-purchase" id="purchase" tabIndex={-1} aria-labelledby="purchase-title">
      <div className="mt-purchase-heading">
        <h2 id="purchase-title">Plan a purchase.</h2>
        <p>Compare a month of saving with a longer timeline. Include bills, everyday spending and existing savings in your usual costs.</p>
      </div>
      <div className="mt-purchase-panel">
        <div className="mt-purchase-editor">
          <div className="mt-purchase-tools">
            <span>{source} · USD</span>
            <button type="button" onClick={() => {
              if (empty) {
                setDraft(example);
                setSample(true);
                setVisited({});
              } else clear();
            }}>{empty ? 'Use example' : 'Clear amounts'}</button>
          </div>
          {fields.map(({ key, label }) => {
            const error = amount(draft[key], key) === null && visited[key] === true;
            const inputId = id + '-' + key;
            const errorId = inputId + '-error';
            return (
              <div className="mt-purchase-entry" key={key}>
                <label htmlFor={inputId}>
                  <span>{label}</span>
                  <input id={inputId} type="text" inputMode="decimal" autoComplete="off"
                    spellCheck={false} placeholder="0.00" value={draft[key]} aria-invalid={error}
                    aria-describedby={error ? errorId : undefined}
                    onFocus={() => setVisited((prior) => ({ ...prior, [key]: false }))}
                    onBlur={() => setVisited((prior) => ({ ...prior, [key]: true }))}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setDraft((prior) => ({ ...prior, [key]: value }));
                      if (!value && fields.every((field) => field.key === key || !draft[field.key])) setSample(false);
                    }} />
                </label>
                {error ? <span id={errorId} className="mt-purchase-error" role="status">
                  Enter {key === 'price' ? '$0.01' : '$0'} to {money(MAX_PLAN_CENTS)}, with up to two decimal places.
                </span> : null}
              </div>
            );
          })}
          <fieldset>
            <legend>Time to save</legend>
            <div>
              {durations.map((count) => (
                <label key={count}>
                  <input type="radio" name={id + '-months'} checked={months === count} onChange={() => setMonths(count)} />
                  <span>{count} {count === 1 ? 'month' : 'months'}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
        <PlanResult draft={draft} months={months} />
      </div>
      <p className="mt-purchase-note">Mintea keeps these numbers on this page only. Opening another page clears them. This estimate assumes steady income and costs, with no interest or transfers.</p>
    </section>
  );
}
