begin;

-- The retainer mirror remains authoritative for execution. Final balance owns
-- its existing payment row and the separate balance projection on the Matter.
create function public.accepted_final_balance_due(d public.deals)
returns numeric
language plpgsql set search_path = ''
as $$
begin
  if d.status not in ('in_execution', 'apostille_processing')
    or d.payment_disposition is distinct from 'standard_payment'
    or d.payment_confirmed is distinct from true
    or d.payment_status is distinct from 'paid'
    or d.payment_settlement_status is distinct from 'cleared'
    or d.payment_confirmed_at is null
    or d.payment_attempt_id is null
    or d.invoice_retainer is null or d.invoice_retainer <= 0
    or d.amount_due is distinct from d.invoice_retainer
    or d.amount_paid is distinct from d.invoice_retainer
    or d.final_total is null or d.final_total <= d.invoice_retainer
    or d.final_total::text in ('NaN', 'Infinity', '-Infinity')
    or d.invoice_balance is distinct from d.final_total - d.amount_paid
    or d.currency is distinct from 'USD'
    or d.quote_approved_by is not distinct from 'automatic-quote-policy'
    or not exists (
      select 1 from public.matter_evidence_ledger e
      where e.matter_id = d.id and e.event_type = 'WISE_ATTEMPT_SETTLEMENT_CONFIRMED'
        and e.source = 'wise-attempt-authority' and e.source_reference = d.wise_transaction_reference
        and e.metadata @> jsonb_build_object('amount', d.amount_paid, 'currency', d.currency, 'reference', d.wise_reference)
    )
    or not exists (
      select 1 from public.matter_evidence_ledger a
      join public.matter_evidence_ledger q
        on q.matter_id = a.matter_id and q.id::text = a.new_value->>'quote_id'
      where a.matter_id = d.id and a.event_type = 'canonical_quote_accepted'
        and a.source = 'client_quote_acceptance' and a.actor_type = 'client'
        and q.event_type = 'canonical_quote_approved' and q.source = 'operator_quote_builder'
        and q.occurred_at = d.quote_approved_at
        and a.new_value @> jsonb_build_object('currency', d.currency, 'total_cents', d.final_total * 100,
          'retainer_cents', d.invoice_retainer * 100, 'final_balance_cents', d.invoice_balance * 100)
    )
    or exists (
      select 1 from public.payments p where p.matter_id = d.id and (
        p.payment_type = 'refund'
        or (p.payment_type not in ('retainer', 'final_balance')
          and p.payment_status in ('awaiting_payment', 'payment_pending', 'payment_confirmed'))
        or (p.payment_type = 'retainer' and p.payment_status in ('awaiting_payment', 'payment_pending', 'payment_confirmed')
          and p.wise_reference is distinct from d.wise_reference)
      )
    )
  then
    raise exception 'FINAL_BALANCE_REVIEW_REQUIRED' using errcode = '22023';
  end if;
  return d.final_total - d.amount_paid;
end;
$$;

create function public.issue_final_balance_instruction(
  p_matter_id uuid, p_actor_id uuid, p_amount numeric, p_currency text, p_reference text,
  p_url text, p_description text
)
returns table(payment_url text, reference text, amount numeric, currency text,
              description text, payment_status text, existing boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  d public.deals;
  instruction public.payments;
  due numeric;
  actor_kind text;
begin
  select * into strict d from public.deals where id = p_matter_id for update;
  select case when u.raw_app_meta_data->>'role' in
    ('owner','founder','founder_admin','admin','admin_operator','operator','ops_manager',
     'execution_coordinator','apostille_coordinator','finance','finance_operator','client_support','compliance_reviewer')
    then 'operator' else 'client' end into actor_kind
  from auth.users u where u.id = p_actor_id
    and coalesce(u.raw_app_meta_data->>'disabled', 'false') <> 'true'
    and (u.banned_until is null or u.banned_until <= clock_timestamp())
    and (u.raw_app_meta_data->>'role' in
      ('owner','founder','founder_admin','admin','admin_operator','operator','ops_manager',
       'execution_coordinator','apostille_coordinator','finance','finance_operator','client_support','compliance_reviewer')
      or (u.email_confirmed_at is not null and lower(btrim(u.email)) = lower(btrim(d.email))));
  if actor_kind is null then
    raise exception 'FINAL_BALANCE_AUTHORIZATION_REQUIRED' using errcode = '42501';
  end if;
  due := public.accepted_final_balance_due(d);
  if d.balance_paid_at is not null or d.balance_payment_status = 'paid'
    or d.balance_amount_received is not null and d.balance_amount_received <> 0
    or p_amount is distinct from due or p_currency is distinct from d.currency
    or d.deal_id is null or p_reference is distinct from d.deal_id || '-F'
    or p_url is null or p_url !~ '^https://(www[.])?(wise[.]com|transferwise[.]com)/'
    or nullif(btrim(p_description), '') is null then
    raise exception 'FINAL_BALANCE_REVIEW_REQUIRED' using errcode = '22023';
  end if;

  select * into instruction from public.payments p
    where p.matter_id = d.id and p.payment_type = 'final_balance' for update;
  if found then
    if (select count(*) from public.payments p where p.matter_id = d.id and p.payment_type = 'final_balance') <> 1
      or instruction.payment_status is distinct from 'awaiting_payment'
      or instruction.payment_confirmed is distinct from false
      or instruction.payment_amount is distinct from due
      or instruction.payment_currency is distinct from d.currency
      or instruction.wise_reference is distinct from p_reference
      or instruction.wise_payment_url is distinct from p_url
      or d.balance_payment_link is distinct from instruction.wise_payment_url
      or d.balance_payment_status is distinct from 'pending' then
      raise exception 'FINAL_BALANCE_RECONCILIATION_REQUIRED' using errcode = '22023';
    end if;
    return query select instruction.wise_payment_url, instruction.wise_reference, instruction.payment_amount,
      instruction.payment_currency, instruction.payment_description, instruction.payment_status, true;
    return;
  end if;
  if d.balance_payment_link is not null or d.balance_payment_status is not null
    or exists (select 1 from public.payments p where p.wise_reference = p_reference) then
    raise exception 'FINAL_BALANCE_RECONCILIATION_REQUIRED' using errcode = '22023';
  end if;

  insert into public.payments (matter_id, wise_payment_url, wise_reference, payment_type, payment_amount,
    payment_currency, payment_description, payment_status, payer_name, payer_email)
  values (d.id, p_url, p_reference, 'final_balance', due, d.currency, p_description, 'awaiting_payment', d.client_name, d.email)
  returning * into instruction;
  update public.deals set balance_payment_link = p_url, balance_payment_status = 'pending' where id = d.id;
  insert into public.matter_evidence_ledger (matter_id,event_type,domain,actor_type,actor_id,source,source_reference,metadata)
  values (d.id,'FINAL_BALANCE_INSTRUCTION_ISSUED','payment',actor_kind,p_actor_id,'final-balance-authority',
    p_reference,jsonb_build_object('payment_id',instruction.id,'amount',due,'currency',d.currency));
  return query select instruction.wise_payment_url, instruction.wise_reference, instruction.payment_amount,
    instruction.payment_currency, instruction.payment_description, instruction.payment_status, false;
end;
$$;

create function public.confirm_wise_final_balance_from_provider_notification(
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

revoke all on function public.accepted_final_balance_due(public.deals) from public, anon, authenticated, service_role;
revoke all on function public.issue_final_balance_instruction(uuid,uuid,numeric,text,text,text,text),
  public.confirm_wise_final_balance_from_provider_notification(uuid,text,text,numeric,numeric,numeric,text,timestamptz,text,text)
  from public, anon, authenticated;
grant execute on function public.issue_final_balance_instruction(uuid,uuid,numeric,text,text,text,text),
  public.confirm_wise_final_balance_from_provider_notification(uuid,text,text,numeric,numeric,numeric,text,timestamptz,text,text)
  to service_role;

commit;
