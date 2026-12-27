-- A changed approval returns a new review. Bind its linked-account evidence
-- before returning so the next approval can use the same request ID.
do $patch$
declare
  definition text := pg_get_functiondef(
    'public.import_reviewed_simplefin_statement(uuid,text,jsonb,uuid,uuid,jsonb,uuid,integer[],integer[],integer[],integer[],uuid)'::regprocedure
  );
  old_amount text := $old_amount$      coalesce(observation.amount_cents, pending_observation.amount_cents, tx.amount_cents) as amount_cents,$old_amount$;
  bank_amount text := $bank_amount$      coalesce(observation.amount_cents, pending_observation.amount_cents,
        case when tx.is_pending or not tx.amount_overridden then tx.amount_cents end) as amount_cents,$bank_amount$;
  old_account_scope text := $old_account_scope$      and account.type in ('depository', 'credit') and not account.is_hidden
      and account.deleted_at is null and account.merged_into_account_id is null and account.merged_at is null
      and account.plaid_item_id is not null and account.plaid_account_id is not null
      and tx.plaid_transaction_id is not null and tx.parent_id is null and facts.currency = account.currency$old_account_scope$;
  bank_account_scope text := $bank_account_scope$      and account.type in ('depository', 'credit') and not account.is_hidden
      and account.deleted_at is null and account.merged_into_account_id is null and account.merged_at is null
      and account.plaid_item_id is not null and account.plaid_account_id is not null
      and tx.plaid_transaction_id is not null and tx.parent_id is null and facts.currency = account.currency
      and (not tx.is_pending or account.type = destination.type)$bank_account_scope$;
  old_preview text := $old_preview$  if p_approved_lines is null then
    if linked_evidence = '{}' then
      delete from mintea_bridge.linked_overlap_previews
        where review_id = review.id and request_id = p_request_id;
    else
      insert into mintea_bridge.linked_overlap_previews (review_id, request_id, input_digest, evidence)
      values (review.id, p_request_id, input_hash, linked_evidence)
      on conflict (review_id, request_id) do update
        set input_digest = excluded.input_digest, evidence = excluded.evidence;
    end if;
  elsif cardinality(p_override_lines) > 0
    and p_reviewed_possible_lines is not distinct from possible and p_reviewed_pending_lines is not distinct from pending then
    -- A destination match can already make a line possible. Require a
    -- fresh preview if linked evidence changed for a row chosen anyway.
    select preview.evidence into reviewed_linked_evidence from mintea_bridge.linked_overlap_previews preview
      where preview.review_id = review.id and preview.request_id = p_request_id and preview.input_digest = input_hash;
    if exists (select 1 from unnest(p_override_lines) choice(line)
      where (linked_evidence->(choice.line::text)) is distinct from (reviewed_linked_evidence->(choice.line::text))) then
      raise exception 'Linked account matches changed. Preview SimpleFIN again.' using errcode = '40001';
    end if;
  end if;

  available := array(select unnest(requested_lines) as line except select unnest(exact || changed || possible || pending) order by line);
  if review.expires_at <= clock_timestamp() then raise exception 'Refresh the SimpleFIN preview.' using errcode = '40001'; end if;
  perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', review.connection_id, null, review.calendar);
  if p_approved_lines is null then
    return query select available, exact, possible, changed, pending, deadlines, 0, false, false;
    return;
  end if;
  approved := array(select distinct line from unnest(available || p_override_lines) entry(line) order by line);
  if p_override_lines is null or p_approved_lines is distinct from approved or cardinality(approved) = 0
    or p_reviewed_possible_lines is distinct from possible or p_reviewed_pending_lines is distinct from pending
    or not (p_override_lines <@ possible)
    or cardinality(p_override_lines) <> (select count(distinct line) from unnest(p_override_lines) entry(line)) then
    return query select available, exact, possible, changed, pending, deadlines, 0, true, false;
    return;
  end if;$old_preview$;
  current_preview text := $current_preview$  available := array(select unnest(requested_lines) as line except select unnest(exact || changed || possible || pending) order by line);
  approved := array(select distinct line from unnest(available || p_override_lines) entry(line) order by line);
  if p_approved_lines is null or p_override_lines is null or p_approved_lines is distinct from approved or cardinality(approved) = 0
    or p_reviewed_possible_lines is distinct from possible or p_reviewed_pending_lines is distinct from pending
    or not (p_override_lines <@ possible)
    or cardinality(p_override_lines) <> (select count(distinct line) from unnest(p_override_lines) entry(line)) then
    if review.expires_at <= clock_timestamp() then raise exception 'Refresh the SimpleFIN preview.' using errcode = '40001'; end if;
    perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', review.connection_id, null, review.calendar);

    if linked_evidence = '{}' then
      delete from mintea_bridge.linked_overlap_previews
        where review_id = review.id and request_id = p_request_id;
    else
      insert into mintea_bridge.linked_overlap_previews (review_id, request_id, input_digest, evidence)
      values (review.id, p_request_id, input_hash, linked_evidence)
      on conflict (review_id, request_id) do update
        set input_digest = excluded.input_digest, evidence = excluded.evidence;
    end if;
    return query select available, exact, possible, changed, pending, deadlines, 0, p_approved_lines is not null, false;
    return;
  end if;

  if cardinality(p_override_lines) > 0 then
    -- A destination match can already make a line possible. Require a
    -- fresh preview if linked evidence changed for a row chosen anyway.
    select preview.evidence into reviewed_linked_evidence from mintea_bridge.linked_overlap_previews preview
      where preview.review_id = review.id and preview.request_id = p_request_id and preview.input_digest = input_hash;
    if exists (select 1 from unnest(p_override_lines) choice(line)
      where (linked_evidence->(choice.line::text)) is distinct from (reviewed_linked_evidence->(choice.line::text))) then
      raise exception 'Linked account matches changed. Preview SimpleFIN again.' using errcode = '40001';
    end if;
  end if;$current_preview$;
begin
  if array_length(string_to_array(definition, old_amount), 1) is distinct from 2
    or array_length(string_to_array(definition, old_account_scope), 1) is distinct from 2
    or array_length(string_to_array(definition, old_preview), 1) is distinct from 2 then
    raise exception 'Could not identify the SimpleFIN overlap review and approval branches';
  end if;
  execute replace(replace(replace(definition, old_amount, bank_amount),
    old_account_scope, bank_account_scope), old_preview, current_preview);
end
$patch$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227021000', revision = null
    where singleton and contract = '20261227010000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
