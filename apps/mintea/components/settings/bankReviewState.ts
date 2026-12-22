import type { PlaidActivityReview } from '@mintea/core';

export type BankReviewAction = 'approve' | 'revoke' | 'sync' | 'restore';

export function bankReviewStatus(review: Pick<PlaidActivityReview, 'state' | 'kind' | 'can_restore' | 'applied_transaction_id'>) {
  const split = review.kind === 'split_currency';
  if (review.kind === 'transfer_removal') {
    switch (review.state) {
      case 'pending':
        return {
          label: 'Needs review',
          message: 'Approving removes this bank entry on the next refresh. Any remaining entry will be unlinked and flagged in Activity. It may count as income or spending. Mintea can restore the match if the exact bank entry returns and both entries and accounts still qualify.',
        };
      case 'approved':
        return {
          label: 'Approved',
          message: 'The removal will take effect on the next refresh. You can withdraw approval until then.',
        };
      case 'applied':
        // The review API only returns an ID for an entry the owner can still open.
        // A later manual match won't change this historical review's state.
        if (review.applied_transaction_id) return {
          label: 'Entry returned',
          message: 'The bank returned this entry. Mintea couldn’t restore the match automatically. Open the transaction to check the transfer.',
        };
        return {
          label: 'Applied',
          message: 'The bank entry was removed. Review any remaining entry in Activity.',
        };
      case 'restored':
        return {
          label: 'Transfer restored',
          message: 'The bank returned the original entry and Mintea restored the match.',
        };
    }
  }
  switch (review.state) {
    case 'pending':
      return {
        label: 'Needs review',
        message: split
          ? 'The currency changed. Approving replaces this split on the next refresh. The original amounts stay in history.'
          : 'The new amount no longer matches the transfer. Approving unlinks the pair on the next refresh.',
      };
    case 'approved':
      return {
        label: 'Approved',
        message: 'The change will take effect on the next refresh. You can withdraw approval until then.',
      };
    case 'applied':
      return {
        label: 'Applied',
        message: review.can_restore
          ? 'The original amount and currency now match again. You can put the saved split back on this transaction.'
          : split ? 'The original split is saved here. You can split the corrected amount in the transaction.'
            : 'The bank correction was applied and the transfer was unlinked.',
      };
    case 'restored':
      return { label: 'Split restored', message: 'The original allocations are back on this transaction.' };
  }
}
