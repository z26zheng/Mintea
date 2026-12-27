-- Account-scoped references are in place. Ordinary merchant edits now use the
-- standard transaction revision trigger alone.
drop trigger zz_preserve_pending_merchant_rescope_revision on public.transactions;
drop function public.preserve_pending_merchant_rescope_revision();
