begin;

-- The Matter ledger remains the append-only authority for approvals and
-- revocations. No quote or payment is created by these functions.
create function public.automatic_quote_approver(p_actor uuid)
returns boolean
language plpgsql set search_path = ''
as $$
begin
  perform 1 from auth.users u where u.id = p_actor
    and u.email_confirmed_at is not null
    and u.raw_app_meta_data->>'role' in ('founder', 'founder_admin')
    and coalesce(u.raw_app_meta_data->>'disabled', 'false') <> 'true'
    and (u.banned_until is null or u.banned_until <= clock_timestamp())
  for share;
  return found;
end;
$$;

create function public.snapshot_automatic_quote_evidence(p_matter uuid, p_shipment uuid)
returns jsonb
language plpgsql set search_path = ''
as $$
declare
  d public.deals;
  review public.matter_evidence_ledger;
  rate public.shippo_shipments;
begin
  select * into d from public.deals where id = p_matter for update;
  if not found or d.status is distinct from 'under_review'
    or d.payment_status is distinct from 'unpaid' or coalesce(d.amount_paid, 0) <> 0
    or d.payment_confirmed is distinct from false or d.payment_observed_at is not null
    or d.payment_attempt_id is not null or d.quote_approved_at is not null
    or nullif(btrim(d.document_type), '') is null or nullif(btrim(d.origin_state), '') is null
    or nullif(btrim(d.destination_country), '') is null
    or coalesce(d.docs_count, 0) < 1 or coalesce(d.signers, 0) < 1 or d.witnesses is null
    or d.execution_tier is null or lower(d.execution_tier) not in ('signature', 'priority', 'executive')
    -- Extra commercial requirements need verified offer evidence of their own.
    or d.translation is distinct from false or d.after_hours is distinct from false
    or d.urgency is distinct from 'standard'
    or nullif(btrim(d.discount_code), '') is not null or coalesce(d.discount_amount, 0) <> 0
    or d.execution_truth->>'review_confirmed_by' is null
    or d.execution_truth->>'review_confirmed_at' is null then
    return null;
  end if;

  select * into review from public.matter_evidence_ledger e
  where e.matter_id = p_matter and e.event_type = 'EXECUTION_REVIEW_CONFIRMED'
    and e.source = 'operator_execution_review' and e.actor_type = 'operator'
  order by e.occurred_at desc, e.id desc limit 1;
  if not found or review.new_value is distinct from d.execution_truth
    or review.actor_id::text is distinct from d.execution_truth->>'review_confirmed_by'
    or review.metadata->>'document_type' is distinct from d.document_type
    or review.metadata->>'origin_state' is distinct from d.origin_state
    or review.metadata->>'destination_country' is distinct from d.destination_country
    or review.metadata->>'document_count' is distinct from d.docs_count::text
    or review.metadata->>'signer_count' is distinct from d.signers::text
    or review.metadata->>'witness_count' is distinct from d.witnesses::text then
    return null;
  end if;

  select * into rate from public.shippo_shipments where id = p_shipment and matter_id = p_matter for share;
  if not found or rate.rate_status is distinct from 'SHIPPING_RATE_SELECTED'
    or rate.rate_currency is distinct from 'USD' or rate.rate_selected_at is null
    or rate.rate_selected_at > clock_timestamp() or rate.rate_expires_at is null
    or rate.rate_expires_at <= clock_timestamp() or rate.selected_by is null
    or nullif(rate.shippo_rate_id, '') is null or nullif(rate.shippo_shipment_id, '') is null
    or rate.pricing_snapshot_hash is null or rate.pricing_snapshot_hash !~ '^[0-9a-f]{64}$'
    or rate.provider_rate_amount is null or rate.tier_courier_credit is null
    or rate.client_courier_charge is null or rate.client_courier_charge < 0
    or rate.tier_courier_credit < 0
    or rate.provider_rate_amount - rate.tier_courier_credit is distinct from rate.client_courier_charge then
    return null;
  end if;

  return jsonb_build_object(
    'scope', jsonb_build_object(
      'documentType', d.document_type, 'originState', d.origin_state, 'destinationCountry', d.destination_country,
      'tier', lower(d.execution_tier), 'executionReviewId', review.id, 'clientRequirementsEvidenceId', review.id,
      'addOnEvidenceId', review.id, 'courier', jsonb_build_object(
        'disposition', 'verified', 'evidenceId', rate.id, 'clientChargeCents', rate.client_courier_charge * 100
      ),
      'facts', jsonb_build_object(
        'execution_truth', review.new_value, 'document_count', d.docs_count, 'signer_count', d.signers,
        'witnesses', d.witnesses, 'witness_type', d.witness_type, 'translation', d.translation,
        'after_hours', d.after_hours, 'urgency', d.urgency, 'miles', d.miles
      )
    ),
    'courier', jsonb_build_object('rate_id', rate.shippo_rate_id, 'snapshot_hash', rate.pricing_snapshot_hash,
      'selected_at', rate.rate_selected_at, 'expires_at', rate.rate_expires_at,
      'provider_rate_amount', rate.provider_rate_amount::text, 'tier_credit', rate.tier_courier_credit * 100),
    'matter_version', d.updated_at
  );
end;
$$;

create function public.approve_automatic_quote_policy(
  p_matter uuid, p_actor uuid, p_version text, p_pricing_version text,
  p_effective_at timestamptz, p_expires_at timestamptz, p_shipment uuid, p_approval_reference text,
  p_expected_updated_at timestamptz
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  snapshot jsonb;
  approval_id uuid;
begin
  snapshot := public.snapshot_automatic_quote_evidence(p_matter, p_shipment);
  if not public.automatic_quote_approver(p_actor) then
    raise exception 'QUOTE_POLICY_APPROVER_REQUIRED' using errcode = '42501';
  end if;
  if snapshot is null or p_expected_updated_at is null
    or (snapshot->>'matter_version')::timestamptz is distinct from p_expected_updated_at
    or p_version is null or p_version !~ '^[A-Za-z0-9._-]{1,40}$'
    or nullif(btrim(p_pricing_version), '') is null or nullif(btrim(p_approval_reference), '') is null
    or p_effective_at is null or p_expires_at is null or not isfinite(p_effective_at) or not isfinite(p_expires_at)
    or p_expires_at <= greatest(p_effective_at, clock_timestamp())
    or p_expires_at > (snapshot->'courier'->>'expires_at')::timestamptz then
    raise exception 'QUOTE_POLICY_EVIDENCE_REQUIRED' using errcode = '22023';
  end if;
  insert into public.matter_evidence_ledger(
    matter_id, event_type, domain, actor_type, actor_id, source, source_reference, provider_event_id, occurred_at, new_value
  ) values (
    p_matter, 'automatic_quote_policy_approved', 'pricing', 'operator', p_actor,
    'automatic_quote_policy', p_approval_reference, 'automatic-quote-policy:' || p_matter || ':' || p_version, clock_timestamp(),
    jsonb_build_object('version', p_version, 'pricing_version', p_pricing_version, 'effective_at', p_effective_at,
      'expires_at', p_expires_at, 'shipment_id', p_shipment, 'discount_authority', 'none', 'evidence', snapshot)
  ) returning id into approval_id;
  return approval_id;
end;
$$;

create function public.revoke_automatic_quote_policy(p_matter uuid, p_actor uuid, p_policy uuid, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.deals where id = p_matter for update;
  if not public.automatic_quote_approver(p_actor) then
    raise exception 'QUOTE_POLICY_APPROVER_REQUIRED' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null or not exists (
    select 1 from public.matter_evidence_ledger where id = p_policy and matter_id = p_matter
      and event_type = 'automatic_quote_policy_approved' and source = 'automatic_quote_policy'
  ) then
    raise exception 'QUOTE_POLICY_NOT_FOUND' using errcode = '22023';
  end if;
  insert into public.matter_evidence_ledger(
    matter_id, event_type, domain, actor_type, actor_id, source, provider_event_id, reason, occurred_at
  ) values (p_matter, 'automatic_quote_policy_revoked', 'pricing', 'operator', p_actor,
    'automatic_quote_policy', 'automatic-quote-policy-revoked:' || p_policy, p_reason, clock_timestamp())
  on conflict (provider_event_id) where provider_event_id is not null do nothing;
end;
$$;

create function public.read_automatic_quote_policy(p_matter uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  approved public.matter_evidence_ledger;
  evidence jsonb;
begin
  perform 1 from public.deals where id = p_matter for update;
  select * into approved from public.matter_evidence_ledger
  where matter_id = p_matter and event_type = 'automatic_quote_policy_approved' and source = 'automatic_quote_policy'
  order by occurred_at desc, id desc limit 1;
  if not found or (approved.new_value->>'effective_at')::timestamptz > clock_timestamp()
    or (approved.new_value->>'expires_at')::timestamptz <= clock_timestamp()
    or exists (select 1 from public.matter_evidence_ledger
      where provider_event_id = 'automatic-quote-policy-revoked:' || approved.id) then
    return null;
  end if;
  evidence := public.snapshot_automatic_quote_evidence(p_matter, (approved.new_value->>'shipment_id')::uuid);
  if not public.automatic_quote_approver(approved.actor_id)
    or evidence is null or evidence is distinct from approved.new_value->'evidence' then
    return null;
  end if;
  return approved.new_value || jsonb_build_object('id', approved.id, 'approved_by', approved.actor_id);
end;
$$;

revoke all on function public.automatic_quote_approver(uuid), public.snapshot_automatic_quote_evidence(uuid,uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.approve_automatic_quote_policy(uuid,uuid,text,text,timestamptz,timestamptz,uuid,text,timestamptz),
  public.revoke_automatic_quote_policy(uuid,uuid,uuid,text), public.read_automatic_quote_policy(uuid)
  from public, anon, authenticated;
grant execute on function public.approve_automatic_quote_policy(uuid,uuid,text,text,timestamptz,timestamptz,uuid,text,timestamptz),
  public.revoke_automatic_quote_policy(uuid,uuid,uuid,text), public.read_automatic_quote_policy(uuid) to service_role;

commit;
