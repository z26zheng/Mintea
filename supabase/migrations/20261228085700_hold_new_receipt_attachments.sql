alter table mintea_receipt_budget.policy add column privacy_hold boolean not null default true;

-- The Edge checks before it reads the file. The transactional checks below
-- cover older workers, pending reservations and a hold changed during upload.
create function public.read_receipt_attachment_intake()
returns boolean language sql stable security definer set search_path = '' as $$
  select to_regclass('storage.objects') is not null and exists (
    select 1 from mintea_receipt_budget.policy where singleton and not privacy_hold
  );
$$;
revoke all on function public.read_receipt_attachment_intake() from public, anon, authenticated;
grant execute on function public.read_receipt_attachment_intake() to service_role;

create function mintea_receipt_budget.require_receipt_intake()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  intake_open boolean;
begin
  -- Lock in the same mode as allowance charging to avoid lock upgrades
  -- between two reservations. A hold change and a write serialize here.
  select not privacy_hold into intake_open from mintea_receipt_budget.policy where singleton for update;
  if intake_open is distinct from true then
    raise exception 'New receipt uploads are unavailable' using errcode = 'MTR02';
  end if;
  return new;
end;
$$;
revoke all on function mintea_receipt_budget.require_receipt_intake() from public, anon, authenticated, service_role;

create trigger receipt_privacy_before_reservation before insert on public.transaction_receipts
  for each row execute function mintea_receipt_budget.require_receipt_intake();
create trigger receipt_privacy_before_activation before update of state on public.transaction_receipts
  for each row when (old.state = 'uploading' and new.state = 'available')
  execute function mintea_receipt_budget.require_receipt_intake();

do $$
begin
  if to_regclass('storage.objects') is not null then
    create trigger receipt_privacy_before_object_write before insert or update of name, bucket_id on storage.objects
      for each row when (new.bucket_id = 'transaction-receipts')
      execute function mintea_receipt_budget.require_receipt_intake();
  end if;
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228085700', revision = null
    where singleton and contract = '20261228085600';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
