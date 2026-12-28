export const ASSISTED_BILL_CONSENT_VERSION = 1;

export type AssistedBillKind = 'cancel' | 'negotiate';
export type AssistedBillProvider = {
  id: string;
  name: string;
  market: string;
  url: string;
  channel: 'online' | 'support' | 'app_store';
  scope_version?: string;
};

export type AssistedBillQuote = {
  type: 'quote';
  monthly_cents: number;
  intro_cents: number | null;
  intro_months: number;
  setup_cents: number;
  exit_cents: number;
  commitment_months: number;
  expires_on: string;
  renewal: 'month_to_month' | 'ends';
  service: 'same' | 'reduced' | 'bundle';
  verified_terms: true;
};

export type AssistedBillResult = AssistedBillQuote
  | { type: 'cancellation_steps'; next_step: 'cancel_online' | 'contact_support' | 'store_subscription' }
  | { type: 'unavailable'; reason: 'provider_declined' | 'owner_required' | 'no_eligible_offer' | 'terms_unverified' };
export type AssistedBillResolution = 'withdrawn' | 'closed_without_change' | 'confirmed_cancelled' | 'confirmed_offer';
type AssistedBillAction = AssistedBillResolution | 'submitted' | 'claim' | 'release' | 'provider_contacted' | AssistedBillResult['type'];

export type AssistedBillCase = {
  id: string;
  bill_id: string | null;
  schedule_review_revision?: string | null;
  provider: AssistedBillProvider;
  reference: string;
  kind: AssistedBillKind;
  currency: string;
  baseline_monthly_cents: number | null;
  consent_version: number;
  created_at: string;
  expires_at: string;
  status: 'queued' | 'working' | 'ready' | 'withdrawn' | 'closed';
  revision: number;
  authorized: boolean;
  service_paused?: boolean;
  result: AssistedBillResult | null;
  resolution: { action: AssistedBillResolution; date: string | null } | null;
  history: { revision: number; action: AssistedBillAction; occurred_at: string }[];
};

export const ASSISTED_BILL_EVENT_LABELS: Record<AssistedBillAction, string> = {
  submitted: 'You authorized this request',
  claim: 'A concierge picked up your request',
  release: 'Request returned to the queue',
  provider_contacted: 'Concierge recorded contact with the provider',
  cancellation_steps: 'Concierge posted cancellation steps',
  quote: 'Concierge posted a provider offer',
  unavailable: 'Concierge reported a limitation',
  withdrawn: 'You withdrew permission',
  closed_without_change: 'You closed the request without a change',
  confirmed_cancelled: 'You recorded provider-confirmed cancellation',
  confirmed_offer: 'You recorded accepting the offer with the provider',
};

export function assistedBillStatus(item: AssistedBillCase, now = new Date()) {
  if (item.status === 'closed') return 'Closed';
  if (item.status === 'withdrawn') return 'Withdrawn';
  if (item.status === 'ready') return 'Ready for your review';
  if (Date.parse(item.expires_at) <= now.getTime()) return 'Permission expired';
  if (!item.authorized) return 'Permission ended';
  if (item.service_paused) return 'Concierge desk paused';
  return item.status === 'queued' ? 'In the concierge queue' : 'Assigned to a concierge';
}

export function assistedQuoteCost(quote: AssistedBillQuote, baselineMonthlyCents: number | null) {
  const months = quote.renewal === 'ends' ? quote.commitment_months : Math.max(12, quote.commitment_months);
  const introMonths = Math.min(months, quote.intro_months);
  const totalCents = quote.setup_cents + introMonths * (quote.intro_cents ?? quote.monthly_cents) +
    (months - introMonths) * quote.monthly_cents;
  const baselineCents = baselineMonthlyCents !== null && quote.service === 'same' ? baselineMonthlyCents * months : null;
  return { months, totalCents, baselineCents, differenceCents: baselineCents !== null ? baselineCents - totalCents : null };
}

const CANCEL_REQUEST = [
  'Please cancel this subscription at the end of the period I’ve already paid for and turn off renewal. Please confirm the effective date, my final charge and any cancellation fee before making a change that costs extra or ends service sooner.',
  'Please send written confirmation with the effective date and any support reference. Let me know if I need to return equipment or follow another step.',
];

const NEGOTIATE_REQUEST = [
  'I’d like to keep my current service at a lower price. Please send a written quote before making any changes to my plan.',
  'Please list the full price per charge including tax and mandatory fees, how often I’ll be billed, the promotion length and ongoing price, one-time charges, the term and any early exit fee. Please include what changes in my service, what happens when the term ends and when the offer expires.',
];

export function assistedBillRequest(kind: AssistedBillKind) {
  return (kind === 'cancel' ? CANCEL_REQUEST : NEGOTIATE_REQUEST).join('\n\n');
}

export function assistedBillEvidenceGuide(kind: AssistedBillKind) {
  return kind === 'cancel'
    ? 'Keep the provider’s confirmation, effective date, final charge, and any support reference in a private folder. Check your next statement for any unexpected charges.'
    : 'Keep the written offer, expiration date, terms, and any support reference privately. If you accept with the provider, compare their confirmation and first bill to the offer.';
}

export function assistedBillRequestFile(kind: AssistedBillKind) {
  const title = kind === 'cancel' ? 'Cancellation request' : 'Lower price request';
  return [title, assistedBillRequest(kind), 'Private evidence checklist', assistedBillEvidenceGuide(kind)].join('\n\n') + '\n';
}
