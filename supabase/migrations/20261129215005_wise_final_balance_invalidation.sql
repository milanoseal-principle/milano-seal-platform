begin;

create or replace function public.confirm_wise_final_balance_from_provider_notification(
  p_deal_id uuid, p_payment_reference text, p_provider_resource_id text,
  p_gross_amount numeric, p_net_amount numeric, p_fee_amount numeric, p_currency text,
  p_settled_at timestamptz, p_evidence_locator text, p_actor text
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  d public.deals;
  instruction public.payments;
  evidence public.wise_provider_settlement_evidence;
  result jsonb;
  due numeric;
begin
  if p_provider_resource_id is null
    or p_provider_resource_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or p_settled_at is null or p_settled_at > clock_timestamp()
    or nullif(btrim(p_evidence_locator), '') is null or nullif(btrim(p_actor), '') is null
    or p_gross_amount is null or p_gross_amount <= 0 or p_gross_amount::text in ('NaN','Infinity','-Infinity')
    or p_net_amount is null or p_net_amount < 0 or p_net_amount::text in ('NaN','Infinity','-Infinity')
    or p_fee_amount is null or p_fee_amount < 0 or p_fee_amount::text in ('NaN','Infinity','-Infinity')
    or p_net_amount <> round(p_net_amount, 2) or p_fee_amount <> round(p_fee_amount, 2)
    or p_net_amount + p_fee_amount <> p_gross_amount then
    raise exception 'FINAL_BALANCE_EVIDENCE_INVALID' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('wise-resource:' || p_provider_resource_id, 0));
  select * into strict d from public.deals where id = p_deal_id for update;
  if d.deal_id is null or p_payment_reference is distinct from d.deal_id || '-F'
    or p_provider_resource_id is not distinct from d.wise_transaction_reference then
    raise exception 'FINAL_BALANCE_EVIDENCE_INVALID' using errcode = '22023';
  end if;
  select * into evidence from public.wise_provider_settlement_evidence
    where provider_resource_id = p_provider_resource_id;
  if found then
    if evidence.deal_id = d.id and evidence.payment_reference = p_payment_reference
      and evidence.currency = p_currency and evidence.gross_amount = p_gross_amount
      and evidence.net_amount = p_net_amount and evidence.fee_amount = p_fee_amount
      and evidence.settled_at = p_settled_at and evidence.evidence_locator = left(btrim(p_evidence_locator), 500)
      and evidence.confirmed_at is not null and evidence.confirmation_result->>'obligation' = 'final_balance' then
      if exists (
        select 1 from public.matter_evidence_ledger l
        where l.matter_id = d.id and l.source = 'wise-final-balance-invalidation'
          and l.source_reference = p_provider_resource_id
      ) then raise exception 'FINAL_BALANCE_SETTLEMENT_INVALIDATED' using errcode = '22023'; end if;
      return evidence.confirmation_result || '{"existing":true}'::jsonb;
    end if;
    raise exception 'WISE_SETTLEMENT_EVIDENCE_IMMUTABLE' using errcode = '22023';
  end if;

  due := public.accepted_final_balance_due(d);
  select * into strict instruction from public.payments p
    where p.matter_id = d.id and p.payment_type = 'final_balance' for update;
  if d.balance_payment_status is distinct from 'pending' or d.balance_paid_at is not null
    or instruction.payment_status is distinct from 'awaiting_payment'
    or instruction.payment_confirmed is distinct from false
    or instruction.wise_reference is distinct from p_payment_reference
    or instruction.payment_amount is distinct from due or p_gross_amount is distinct from due
    or instruction.payment_currency is distinct from d.currency or p_currency is distinct from d.currency
    or d.balance_payment_link is distinct from instruction.wise_payment_url
    or p_settled_at < instruction.created_at
    or exists (select 1 from public.matter_evidence_ledger e where e.source = 'wise-attempt-authority'
      and e.source_reference = p_provider_resource_id)
  then
    raise exception 'FINAL_BALANCE_EVIDENCE_MISMATCH' using errcode = '22023';
  end if;

  result := jsonb_build_object('ok', true, 'obligation', 'final_balance', 'existing', false);
  insert into public.wise_provider_settlement_evidence (
    deal_id, payment_reference, provider_resource_id, gross_amount, net_amount, fee_amount,
    currency, settled_at, evidence_locator, recorded_by, confirmation_result, confirmed_at
  ) values (
    d.id, p_payment_reference, p_provider_resource_id, p_gross_amount, p_net_amount, p_fee_amount,
    p_currency, p_settled_at, left(btrim(p_evidence_locator), 500), left(btrim(p_actor), 200), result, clock_timestamp()
  );
  -- Keep the provider resource bound across both obligations. The existing
  -- retainer authority refuses a resource claimed without its retainer attempt.
  insert into public.matter_evidence_ledger (matter_id,event_type,domain,actor_type,occurred_at,source,source_reference,metadata)
  values (d.id,'WISE_FINAL_BALANCE_SETTLEMENT_CONFIRMED','payment','provider',p_settled_at,'wise-attempt-authority',
    p_provider_resource_id,jsonb_build_object('payment_id',instruction.id,'amount',p_gross_amount,
      'currency',p_currency,'reference',p_payment_reference));
  update public.payments set payment_status = 'payment_confirmed', payment_confirmed = true, paid_at = p_settled_at where id = instruction.id;
  update public.deals set balance_payment_status = 'paid', balance_paid_at = p_settled_at,
    balance_amount_received = p_gross_amount where id = d.id;
  return result;
end;
$$;

-- Records an independently verified provider movement. It never initiates one.
create function public.invalidate_wise_final_balance(
  p_deal_id uuid, p_reference text, p_resource text, p_event_id text,
  p_kind text, p_currency text, p_amount numeric, p_occurred_at timestamptz,
  p_evidence_locator text, p_actor uuid
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  d public.deals;
  settlement public.wise_provider_settlement_evidence;
  instruction public.payments;
  prior public.matter_evidence_ledger;
  event_key text;
  facts jsonb;
  remaining numeric;
  next_status text;
begin
  if p_event_id is null or p_event_id !~ '^[A-Za-z0-9:_-]{1,150}$'
    or p_kind is null or p_kind not in ('refund','reversal')
    or p_amount is null or p_amount::text in ('NaN','Infinity','-Infinity')
    or p_amount <= 0 or p_amount <> round(p_amount,2)
    or p_occurred_at is null or not isfinite(p_occurred_at) or p_occurred_at > clock_timestamp()
    or nullif(btrim(p_evidence_locator),'') is null or length(p_evidence_locator) > 500
    or p_actor is null or nullif(p_resource,'') is null
  then raise exception 'FINAL_BALANCE_INVALIDATION_INVALID' using errcode = '22023'; end if;

  -- Acquire the same resource lock as settlement, then the Matter lock.
  perform pg_advisory_xact_lock(hashtextextended('wise-resource:' || p_resource, 0));
  select * into strict d from public.deals where id = p_deal_id for update;
  select * into settlement from public.wise_provider_settlement_evidence
    where provider_resource_id = p_resource and deal_id = d.id and payment_reference = p_reference
      and confirmed_at is not null and confirmation_result->>'obligation' = 'final_balance';
  if not found or p_reference is distinct from d.deal_id || '-F'
    or p_currency is distinct from settlement.currency or p_occurred_at < settlement.settled_at
  then raise exception 'FINAL_BALANCE_INVALIDATION_MISMATCH' using errcode = '22023'; end if;

  event_key := 'wise-final-balance-invalidation:' || p_event_id;
  facts := jsonb_build_object('kind',p_kind,'reference',p_reference,'currency',p_currency,'amount',p_amount);
  select * into prior from public.matter_evidence_ledger where provider_event_id = event_key;
  if found then
    if prior.matter_id is distinct from d.id or prior.source_reference is distinct from p_resource
      or prior.occurred_at is distinct from p_occurred_at or prior.metadata is distinct from facts
      or prior.evidence_reference is distinct from btrim(p_evidence_locator)
    then raise exception 'FINAL_BALANCE_INVALIDATION_CONFLICT' using errcode = '22023'; end if;
    return prior.new_value || '{"existing":true}'::jsonb;
  end if;

  select * into strict instruction from public.payments
    where matter_id = d.id and payment_type = 'final_balance' and wise_reference = p_reference for update;
  select settlement.gross_amount - coalesce(sum((l.metadata->>'amount')::numeric),0) into remaining
    from public.matter_evidence_ledger l where l.matter_id = d.id
      and l.source = 'wise-final-balance-invalidation' and l.source_reference = p_resource;
  if p_amount > remaining or (p_kind = 'reversal' and p_amount <> remaining)
    or d.balance_amount_received is distinct from remaining
    or instruction.paid_at is distinct from settlement.settled_at
  then raise exception 'FINAL_BALANCE_INVALIDATION_AMOUNT_MISMATCH' using errcode = '22023'; end if;

  remaining := remaining - p_amount;
  next_status := case when p_kind = 'reversal' then 'reversed'
    when remaining = 0 then 'refunded' else 'partially_refunded' end;
  insert into public.matter_evidence_ledger
    (matter_id,event_type,domain,actor_type,actor_id,occurred_at,source,source_reference,
     evidence_reference,provider_event_id,new_value,metadata)
  values
    (d.id,case when d.is_paid_and_released is true or d.status in ('delivered','completed')
       then 'WISE_FINAL_BALANCE_POST_RELEASE_EXCEPTION' else 'WISE_FINAL_BALANCE_INVALIDATED' end,
     'payment','operator',p_actor,p_occurred_at,'wise-final-balance-invalidation',p_resource,
     btrim(p_evidence_locator),event_key,jsonb_build_object('remaining',remaining,'status',next_status),facts);
  update public.payments set payment_status = 'refunded', payment_confirmed = false where id = instruction.id;
  update public.deals set balance_payment_status = next_status, balance_amount_received = remaining,
    balance_payment_link = null where id = d.id;
  return jsonb_build_object('remaining',remaining,'status',next_status,'existing',false);
end;
$$;

revoke all on function public.invalidate_wise_final_balance(uuid,text,text,text,text,text,numeric,timestamptz,text,uuid)
  from public, anon, authenticated;
grant execute on function public.invalidate_wise_final_balance(uuid,text,text,text,text,text,numeric,timestamptz,text,uuid)
  to service_role;

commit;
