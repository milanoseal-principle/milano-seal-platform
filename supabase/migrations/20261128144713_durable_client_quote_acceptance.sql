begin;

-- Lock the quote and terms until the caller commits its evidence or instruction.
create function public.current_client_quote_snapshot(p_matter_id uuid)
returns jsonb
language plpgsql set search_path = ''
as $$
declare
  d public.deals;
  terms public.policy_versions;
  quote_id uuid;
begin
  select * into d from public.deals where id = p_matter_id for update;
  if not found or d.status is distinct from 'awaiting_payment'
    or d.quote_review_required is distinct from false or d.quote_approved_at is null
    or nullif(btrim(d.pricing_version), '') is null
    or d.payment_disposition is distinct from 'standard_payment'
    or d.payment_status is distinct from 'unpaid' or d.payment_confirmed is distinct from false
    or coalesce(d.amount_paid, 0) <> 0 or d.payment_observed_at is not null
    or d.currency is distinct from 'USD'
    or d.final_total is null or d.final_total <= 0
    or d.final_total::text in ('NaN', 'Infinity', '-Infinity')
    or round(d.final_total, 2) is distinct from d.final_total
    or d.total_price is distinct from d.final_total
    or d.original_total is null or d.discount_amount is null or d.discount_amount < 0
    or round(d.discount_amount, 2) is distinct from d.discount_amount
    or d.original_total - d.discount_amount is distinct from d.final_total
    or d.invoice_retainer is distinct from round(d.final_total / 2, 2)
    or d.invoice_balance is distinct from d.final_total - d.invoice_retainer
    or d.amount_due is distinct from d.invoice_retainer then
    raise exception 'CLIENT_QUOTE_UNAVAILABLE' using errcode = '22023';
  end if;

  select e.id into quote_id from public.matter_evidence_ledger e
  where e.matter_id = d.id and e.event_type = 'canonical_quote_approved'
    and e.source = 'operator_quote_builder' and e.occurred_at = d.quote_approved_at
  order by e.id limit 1;
  if quote_id is null then
    raise exception 'CLIENT_QUOTE_UNAVAILABLE' using errcode = '22023';
  end if;

  select * into terms from public.policy_versions
  where policy_type = 'TERMS_OF_SERVICE' and status = 'active' and effective_at <= clock_timestamp()
  for share;
  if not found then
    raise exception 'QUOTE_TERMS_UNAVAILABLE' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'matter_id', d.id, 'quote_id', quote_id, 'quote_version', d.quote_approved_at,
    'pricing_version', d.pricing_version, 'currency', d.currency,
    'total_cents', d.final_total * 100, 'discount_cents', d.discount_amount * 100,
    'retainer_cents', d.invoice_retainer * 100, 'final_balance_cents', d.invoice_balance * 100,
    'terms_id', terms.id, 'terms_version', terms.version, 'terms_sha256', terms.content_sha256,
    'terms_content_reference', terms.content_reference
  );
end;
$$;

create function public.read_client_quote_offer(p_matter_id uuid, p_actor_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  -- Take the same row lock used by quote modification before checking ownership.
  perform 1 from public.deals where id = p_matter_id for update;
  perform 1 from auth.users u join public.deals d on d.id = p_matter_id
  where u.id = p_actor_id and u.email_confirmed_at is not null
    and nullif(btrim(u.email), '') is not null and lower(btrim(u.email)) = lower(btrim(d.email))
    and u.raw_app_meta_data->>'role' = 'client'
    and coalesce(u.raw_app_meta_data->>'disabled', 'false') <> 'true'
    and (u.banned_until is null or u.banned_until <= clock_timestamp())
  for share of u;
  if not found then
    raise exception 'CLIENT_MATTER_REQUIRED' using errcode = '42501';
  end if;
  return public.current_client_quote_snapshot(p_matter_id);
end;
$$;

create function public.accept_client_quote_offer(p_matter_id uuid, p_actor_id uuid, p_offer jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  offer jsonb;
  receipt public.matter_evidence_ledger;
  operation text;
begin
  offer := public.read_client_quote_offer(p_matter_id, p_actor_id);
  if offer is distinct from p_offer then
    raise exception 'CLIENT_QUOTE_CHANGED' using errcode = '22023';
  end if;
  operation := 'client-quote-accepted:' || p_matter_id::text || ':' || (offer->>'quote_id');

  select * into receipt from public.matter_evidence_ledger where provider_event_id = operation;
  if found then
    if receipt.matter_id is distinct from p_matter_id or receipt.actor_id is distinct from p_actor_id
      or receipt.source is distinct from 'client_quote_acceptance' or receipt.new_value is distinct from offer then
      raise exception 'CLIENT_QUOTE_ACCEPTANCE_CONFLICT' using errcode = '22023';
    end if;
  else
    insert into public.matter_evidence_ledger(
      matter_id, event_type, domain, actor_type, actor_id, source, provider_event_id, new_value, occurred_at
    ) values (
      p_matter_id, 'canonical_quote_accepted', 'pricing', 'client', p_actor_id,
      'client_quote_acceptance', operation, offer, clock_timestamp()
    ) returning * into receipt;
  end if;

  return jsonb_build_object('acceptance_id', receipt.id, 'accepted_at', receipt.occurred_at, 'offer', offer);
end;
$$;

create function public.issue_accepted_retainer_instruction(
  p_matter_id uuid, p_quote_approved_at timestamptz, p_amount numeric,
  p_reference text, p_url text, p_description text
)
returns table(payment_url text, reference text, amount numeric, currency text,
              description text, payment_status text, existing boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  offer jsonb := public.current_client_quote_snapshot(p_matter_id);
  accepted_by uuid;
begin
  select e.actor_id into accepted_by from public.matter_evidence_ledger e
  where e.matter_id = p_matter_id and e.event_type = 'canonical_quote_accepted'
    and e.source = 'client_quote_acceptance' and e.actor_type = 'client' and e.new_value = offer;
  if accepted_by is null then
    raise exception 'CLIENT_QUOTE_ACCEPTANCE_REQUIRED' using errcode = '22023';
  end if;
  perform public.read_client_quote_offer(p_matter_id, accepted_by);
  return query select * from public.issue_approved_retainer_instruction(
    p_matter_id, p_quote_approved_at, p_amount, p_reference, p_url, p_description
  );
end;
$$;

revoke all on function public.current_client_quote_snapshot(uuid) from public, anon, authenticated, service_role;
revoke all on function public.read_client_quote_offer(uuid,uuid), public.accept_client_quote_offer(uuid,uuid,jsonb),
  public.issue_accepted_retainer_instruction(uuid,timestamptz,numeric,text,text,text) from public, anon, authenticated;
grant execute on function public.read_client_quote_offer(uuid,uuid), public.accept_client_quote_offer(uuid,uuid,jsonb),
  public.issue_accepted_retainer_instruction(uuid,timestamptz,numeric,text,text,text) to service_role;
-- Once this migration is installed, privileged API callers must use the
-- acceptance-guarded writer. Its definer may still invoke the original writer.
revoke execute on function public.issue_approved_retainer_instruction(uuid,timestamptz,numeric,text,text,text)
  from service_role;

commit;
