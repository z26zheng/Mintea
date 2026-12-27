-- A delayed choice must never displace a more recent move review. All
-- destinations in one preview see the same per-capture generation. The
-- generation is independent of the private ID used to execute the move.
alter table public.manual_transaction_requests
  add column move_review_generation integer not null default 0;

drop function public.preview_manual_transaction_move(uuid, timestamptz);
drop function public.prepare_manual_transaction_move(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz);

create function public.preview_manual_transaction_move(p_id uuid, p_revision timestamptz)
returns table (source_id uuid, source_revision timestamptz, destination_id uuid, destination_revision timestamptz,
  review_generation integer)
language sql stable security definer set search_path = '' as $$
  select source.id, source.updated_at, destination.id, destination.updated_at, capture.move_review_generation
  from public.manual_account_recovery_principal() reader
  join public.transactions entry on entry.id = p_id and entry.household_id = reader.household_id
  join public.accounts source on source.id = entry.account_id
  join public.accounts destination on destination.household_id = reader.household_id and destination.id <> source.id
  join public.manual_transaction_requests capture on capture.user_id = reader.owner_id
    and capture.household_id = reader.household_id and capture.transaction_id = entry.id and capture.counterpart_id is null
  where entry.updated_at = p_revision
    and public.manual_transaction_move_account(source, reader.owner_id, reader.household_id, entry.currency)
    and public.manual_transaction_move_account(destination, reader.owner_id, reader.household_id, entry.currency)
    and public.manual_transaction_move_entry(entry)
    and not public.manual_transaction_move_duplicate(entry, destination.id)
  order by destination.name, destination.id;
$$;

create function public.prepare_manual_transaction_move(
  p_id uuid, p_revision timestamptz, p_source_id uuid, p_source_revision timestamptz,
  p_destination_id uuid, p_destination_revision timestamptz, p_review_generation integer
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  issued uuid;
begin
  if p_review_generation is null or p_review_generation < 0 then
    raise exception 'Review the destination again.' using errcode = '40001';
  end if;

  -- Use the existing account, transaction and capture lock order. The worker
  -- holds the capture lock until commit. If another review won, raising here
  -- rolls back the tentative issue and leaves the winner and expiry untouched.
  issued := nullif(public.process_manual_transaction_move(p_id, p_revision, p_source_id, p_source_revision,
    p_destination_id, p_destination_revision, null, 'prepare'), 'retired')::uuid;
  if issued is null then return null; end if;

  update public.manual_transaction_requests
    set move_review_generation = move_review_generation + 1
    where user_id = auth.uid() and transaction_id = p_id and counterpart_id is null
      and move_review_generation = p_review_generation and pending_move_review->>0 = issued::text;
  if not found then
    raise exception 'A newer move review is available. Review the destination again.' using errcode = '40001';
  end if;
  return issued;
end;
$$;

revoke all on function
  public.preview_manual_transaction_move(uuid, timestamptz),
  public.prepare_manual_transaction_move(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, integer)
  from public, anon, authenticated, service_role;
grant execute on function
  public.preview_manual_transaction_move(uuid, timestamptz),
  public.prepare_manual_transaction_move(uuid, timestamptz, uuid, timestamptz, uuid, timestamptz, integer)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set revision = null
    where singleton and contract = '20261225141500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
