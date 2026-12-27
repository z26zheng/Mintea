-- Import receipts stay internal and belong to the importer as well as the
-- account. Delete them with the identity even if ownership was reassigned.
create index investment_holding_import_receipts_owner_idx
  on public.investment_holding_import_receipts(owner_user_id);

delete from public.investment_holding_import_receipts receipt
  where not exists (select 1 from auth.users importer where importer.id = receipt.owner_user_id);

alter table public.investment_holding_import_receipts
  add constraint investment_holding_import_receipts_owner_fk foreign key (owner_user_id)
    references auth.users(id) on delete cascade;

create policy financial_mfa_gate on public.investment_holding_import_receipts as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));
