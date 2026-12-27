/**
 * The database prepares and revalidates the deletion scope. Plaid revocations
 * run between those transactions. GoTrue identity removal runs after the
 * database marks the confirmed deletion complete, so it can be retried.
 */
import {
  deletionBlockedMessage,
  isDeletionRevision,
  runAccountDeletion,
} from '../_shared/accountDeletion.ts';
import { handler, json, readJson, HttpError } from '../_shared/http.ts';
import { removePlaidAuthorization } from '../_shared/plaid.ts';
import { parsePlaidEnvironment } from '../_shared/plaidEnvironment.ts';
import { RECEIPT_BUCKET } from '../_shared/receiptStorage.ts';
import { requireUser } from '../_shared/supabase.ts';

type Body = {
  preview?: boolean;
  confirm?: boolean;
  recoverDevicePlanSaving?: boolean;
  reviewRevision?: unknown;
  receiptToken?: unknown;
};

Deno.serve(
  handler(async (req) => {
    const { userId, admin } = await requireUser(req);
    const body = await readJson<Body | null>(req);
    const args = { p_user_id: userId };

    if (body?.recoverDevicePlanSaving === true) {
      if (body.preview === true || body.confirm === true) {
        throw new HttpError(400, 'Use a separate request to check whether device plan saving can resume.');
      }
      const { data, error } = await admin.rpc('recover_native_account_deletion', args);
      if (error || !isDeletionRevision(data?.preview?.reviewRevision) ||
          typeof data.preview.inProgress !== 'boolean' || data.canResumeDevicePlanSaving !== !data.preview.inProgress) {
        throw new HttpError(503, 'Could not check whether device plan saving can resume. Try again.');
      }
      return json(data);
    }

    if (body?.preview === true) {
      const { data, error } = await admin.rpc('review_account_deletion', args);
      if (error || !isDeletionRevision(data?.reviewRevision)) {
        throw new HttpError(503, 'Could not check whether your account can be deleted.');
      }
      return json(data);
    }

    if (body?.confirm !== true) {
      throw new HttpError(400, 'Deletion must be confirmed');
    }
    const revision = body.reviewRevision;
    if (!isDeletionRevision(revision)) {
      throw new HttpError(400, 'Update Mintea and review your account before confirming deletion.');
    }

    let receiptDigest: string | undefined;
    if (body.receiptToken !== undefined) {
      if (typeof body.receiptToken !== 'string' || body.receiptToken.length !== 64 || !/^[a-f0-9]{64}$/.test(body.receiptToken)) {
        throw new HttpError(400, 'Invalid deletion receipt');
      }
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.receiptToken));
      receiptDigest = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    }

    const result = await runAccountDeletion({
      prepare: async () => {
        const reviewed = { ...args, p_review_revision: revision };
        const { data, error } = receiptDigest
          ? await admin.rpc('prepare_account_deletion_with_receipt', { ...reviewed, p_receipt_digest: receiptDigest })
          : await admin.rpc('prepare_reviewed_account_deletion', reviewed);
        if (error) throw new HttpError(503, 'Could not prepare deletion. Try again.');
        return data;
      },
      disconnect: async (itemId) => {
        const { data: item, error: itemError } = await admin.from('plaid_items')
          .select('id, plaid_environment').eq('id', itemId).maybeSingle();
        if (itemError) throw new HttpError(503, 'Could not check a bank connection. Retry deletion.');
        // A concurrent, successful disconnect may already have removed this Item.
        if (!item) return;

        const { data: secret, error: secretError } = await admin.from('plaid_item_secrets')
          .select('access_token').eq('item_id', itemId).maybeSingle();
        if (secretError || !secret?.access_token) {
          throw new HttpError(503, 'Could not verify a bank connection is disconnected. Retry deletion.');
        }

        try {
          await removePlaidAuthorization(secret.access_token,
            parsePlaidEnvironment(item.plaid_environment));
        } catch {
          throw new HttpError(502,
            'A bank connection could not be disconnected. Your account data is still here. Retry deletion.');
        }

        const { error } = await admin.rpc('record_account_deletion_disconnect', { ...args, p_item_id: itemId });
        if (error) throw new HttpError(503, 'Could not save the disconnection result. Retry deletion.');
      },
      finishDatabase: async () => {
        for (;;) {
          const { data: receipts, error: receiptError } = await admin.rpc('prepare_gallery_account_cleanup', args);
          if (receiptError) throw new HttpError(503, 'Could not check receipt cleanup. Retry deletion.');
          if (!receipts?.length) break;
          const { error: storageError } = await admin.storage.from(RECEIPT_BUCKET).remove(receipts);
          if (storageError) throw new HttpError(503, 'Receipt cleanup is pending. Retry deletion.');
          const { error: finishError } = await admin.rpc('finish_gallery_account_cleanup', { ...args, p_receipt_ids: receipts });
          if (finishError) throw new HttpError(503, 'Receipt cleanup is pending. Retry deletion.');
        }
        const { data, error } = await admin.rpc('finish_account_deletion', args);
        if (error || (data?.outcome !== 'household-deleted' && data?.outcome !== 'left-household') ||
            !Number.isSafeInteger(data.connectionsRemoved) || data.connectionsRemoved < 0) {
          throw new HttpError(409, 'Could not complete the household change. Retry deletion.');
        }
        return data;
      },
      deleteIdentity: async () => {
        const { error } = await admin.auth.admin.deleteUser(userId, false);
        if (error && error.code !== 'user_not_found') {
          throw new HttpError(503, 'Your financial data was removed. Retry to finish deleting your sign-in.');
        }
      },
    });

    if ('blockedReason' in result) {
      throw new HttpError(409, deletionBlockedMessage[result.blockedReason]);
    }
    const response = json(result);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }),
);
