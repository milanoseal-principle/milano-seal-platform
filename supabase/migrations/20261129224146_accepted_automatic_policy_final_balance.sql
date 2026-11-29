begin;

-- For an existing paid obligation, evaluate policy authority at retainer issuance.
create or replace function public.accepted_final_balance_due(d public.deals)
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
        and (
          (d.quote_approved_by is distinct from 'automatic-quote-policy'
            and q.event_type = 'canonical_quote_approved' and q.source = 'operator_quote_builder')
          or (
            d.quote_approved_by = 'automatic-quote-policy'
            and q.event_type = 'canonical_automatic_quote_approved'
            and q.source = 'automatic_quote_policy' and q.actor_type = 'system'
            and d.executed_at is not null
            and not exists (
              select 1 from public.wise_reconciliation_exceptions x
              where x.deal_id = d.id and x.status = 'open' and x.reason = 'payment_mismatch_review'
            )
            and a.new_value @> jsonb_build_object('matter_id', d.id, 'pricing_version', d.pricing_version)
            and nullif(a.new_value->>'terms_id', '') is not null
            and nullif(a.new_value->>'terms_sha256', '') is not null
            and q.new_value @> jsonb_build_object('currency', d.currency, 'pricingVersion', d.pricing_version,
              'totalCents', d.final_total * 100, 'retainerCents', d.invoice_retainer * 100,
              'finalBalanceCents', d.invoice_balance * 100)
            and exists (
              select 1 from public.matter_evidence_ledger policy
              join public.matter_evidence_ledger attestation
                on attestation.matter_id = policy.matter_id
                and attestation.provider_event_id = 'automatic-quote-amounts:' || policy.id
              join public.payments p
                on p.matter_id = policy.matter_id and p.payment_type = 'retainer'
                and p.wise_reference = d.wise_reference and p.payment_currency = d.currency
                and p.payment_amount = d.invoice_retainer
              where policy.id::text = q.metadata->>'policy_id' and policy.matter_id = d.id
                and policy.event_type = 'automatic_quote_policy_approved'
                and policy.source = 'automatic_quote_policy' and policy.actor_type = 'operator'
                and policy.actor_id::text = q.metadata->>'approving_founder_id'
                and policy.new_value->'evidence' = q.new_value->'evidence'
                and attestation.event_type = 'automatic_quote_amounts_attested'
                and attestation.source = 'automatic_quote_policy' and attestation.actor_type = 'operator'
                and attestation.actor_id = policy.actor_id and attestation.new_value = q.new_value
                and policy.occurred_at <= q.occurred_at and attestation.occurred_at <= q.occurred_at
                and q.occurred_at >= (policy.new_value->>'effective_at')::timestamptz
                and q.occurred_at <= a.occurred_at and a.occurred_at <= p.created_at
                and p.created_at <= d.payment_confirmed_at
                and p.created_at < (policy.new_value->>'expires_at')::timestamptz
                and not exists (
                  select 1 from public.matter_evidence_ledger revoked
                  where revoked.matter_id = d.id and revoked.source = 'automatic_quote_policy'
                    and revoked.provider_event_id = 'automatic-quote-policy-revoked:' || policy.id
                    and revoked.occurred_at <= p.created_at
                )
            )
          )
        )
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

commit;
