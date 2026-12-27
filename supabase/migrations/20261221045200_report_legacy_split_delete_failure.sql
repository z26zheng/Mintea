-- Legacy clients directly delete the children before replacing a split and
-- also use that DELETE on its own to remove a split. A false DELETE policy
-- silently succeeded without deleting anything. Keep the same protection
-- with an actionable error and leave the reviewed split RPC available.
create function public.reject_direct_split_child_delete()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = 'authenticated' then
    raise exception 'To remove or replace a split, update or reopen Mintea.' using errcode = '42501';
  end if;
  return old;
end;
$$;

revoke all on function public.reject_direct_split_child_delete() from public, anon, authenticated;
create trigger transactions_reject_direct_split_child_delete
before delete on public.transactions for each row when (old.parent_id is not null)
execute function public.reject_direct_split_child_delete();

drop policy transaction_split_delete on public.transactions;
