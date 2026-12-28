import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export const receiptBudgetFixtureSql = `
  create trigger qa_pause_receipt_reservation after update of used_bytes on mintea_receipt_budget.policy
    for each row when (old.used_bytes is distinct from new.used_bytes)
    execute function public.qa_pause_capture_visibility_change();

  create function public.qa_receipt_budget_limit(p_limit bigint) returns void
  language sql security definer set search_path = '' as $$
    update mintea_receipt_budget.policy set activated = true, privacy_hold = false, lifetime_limit_bytes = p_limit where singleton;
  $$;

  create function public.qa_receipt_budget_usage() returns bigint
  language sql stable security definer set search_path = '' as $$
    select used_bytes from mintea_receipt_budget.policy where singleton;
  $$;

  revoke all on function public.qa_receipt_budget_limit(bigint), public.qa_receipt_budget_usage()
    from public, anon, authenticated, service_role;
  grant execute on function public.qa_receipt_budget_limit(bigint), public.qa_receipt_budget_usage() to service_role;
`;

function data(result) {
  assert.ifError(result.error);
  return result.data;
}

export async function checkReceiptBudget({ service, householdId, userId, transactionIds, signal, setGate, waitForLock }) {
  const [galleryTransaction, legacyTransaction] = transactionIds;
  const rpc = (name, args) => service.rpc(name, args).abortSignal(signal);
  const scope = {
    p_user_id: userId, p_household_id: householdId, p_content_type: 'image/png', p_size_bytes: 37,
  };
  const galleryRequest = {
    ...scope, p_transaction_id: galleryTransaction, p_upload_request_id: randomUUID(), p_sha256: 'a'.repeat(64),
  };
  const reserveGallery = () => rpc('reserve_transaction_receipt_upload_v2', galleryRequest).single();
  const reserveLegacy = () => rpc('reserve_transaction_receipt', { ...scope, p_transaction_id: legacyTransaction });
  const usage = () => rpc('qa_receipt_budget_usage').then(data);
  assert.equal(await usage(), 0);
  assert.equal(data(await rpc('read_receipt_attachment_intake')), false);
  assert.equal((await reserveGallery()).error?.code, 'MTR02');
  assert.equal((await reserveLegacy()).error?.code, 'MTR02');
  assert.equal(await usage(), 0);
  data(await rpc('qa_receipt_budget_limit', { p_limit: scope.p_size_bytes }));

  await setGate(true);
  const first = reserveGallery().then((reply) => reply);
  let second;
  try {
    await waitForLock('held', 'The gallery reservation did not hold its uncommitted debit');
    // The reservation RPCs lock different ledger transactions.
    second = reserveLegacy().then((reply) => reply);
    await waitForLock('rowBlocked', 'The legacy reservation did not wait for the receipt allowance');
  } finally {
    if (!signal.aborted) await setGate(false);
  }

  const reservation = data(await first);
  assert.equal(reservation.phase, 'reserved');
  assert.equal((await second).error?.code, 'MTR02');
  assert.equal(await usage(), scope.p_size_bytes);
  assert.deepEqual(data(await reserveGallery()), { receipt_id: reservation.receipt_id, phase: 'uploading' });

  data(await rpc('mark_transaction_receipt_for_removal', { p_user_id: userId, p_receipt_id: reservation.receipt_id }));
  data(await rpc('finish_transaction_receipt_removal', { p_receipt_id: reservation.receipt_id }));
  assert.equal((await reserveGallery()).error?.code, 'MTR01');
  assert.equal((await reserveLegacy()).error?.code, 'MTR02');
  assert.equal(await usage(), scope.p_size_bytes);
  console.log('Passed receipt allowance contention across gallery and legacy reservations, exact retry, and deletion without a refund.');
}
