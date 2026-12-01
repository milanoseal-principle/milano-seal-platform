-- Governed Matter closure (forward-only).
--
-- Courier evidence updates delivery fields only ("Final Matter close remains a governed operator
-- transition", 20261129161000), but no governed closure existed: /api/admin/close only sends an
-- SMS, and the founder status route moves delivered -> completed without evidence checks.
--
-- close_matter_governed() closes a Matter exactly once, founder authority only, and only when
-- every applicable obligation is evidenced in canonical records:
--   financial clearance   verified settlement, zero balance (same predicate as release)
--   authorized release    is_paid_and_released and a DOC_RELEASE_CONFIRMED custody event
--   incidents             no open release-frozen, HIGH or CRITICAL compliance incident
--   RON evidence          every completed RON session has verified statutory evidence
--   translation           every non-cancelled translation job passed independent QC
--   identifier            Italy-bound Matters hold an active exact-match codice fiscale lock
--   delivery / custody    every final shipment leg delivered, no other leg left in motion;
--                         without a final leg the basis must be DIGITAL_RELEASE
-- It walks the canonical lifecycle (in_execution/apostille_processing -> in_transit -> delivered
-- -> completed) only as far as persisted dispatch/delivery evidence allows, so every transition
-- trigger still applies. A replay returns the original receipt. Closure never deletes or
-- rewrites execution, release, payment or delivery history; a later refund or reversal is
-- recorded by the financial authority as an exception against the closed Matter.

begin;

create table if not exists public.matter_closures (
  matter_id      uuid        primary key references public.deals(id) on delete restrict,
  closed_by      uuid        not null,
  closed_at      timestamptz not null default now(),
  basis          text        not null check (basis in ('PHYSICAL_DELIVERY', 'DIGITAL_RELEASE')),
  reason         text        not null check (length(btrim(reason)) between 10 and 1000),
  evidence       jsonb       not null,
  custody_hash   text
);
alter table public.matter_closures enable row level security;
revoke all on public.matter_closures from public, anon, authenticated;
grant all on public.matter_closures to service_role;

create or replace function public.matter_closures_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'MATTER_CLOSURE_IMMUTABLE';
end $$;
drop trigger if exists matter_closures_immutable on public.matter_closures;
create trigger matter_closures_immutable before update or delete on public.matter_closures
  for each row execute function public.matter_closures_append_only();

create or replace function public.matter_closure_blockers(p_matter uuid, p_basis text default null)
returns text[] language plpgsql stable security definer set search_path = '' as $$
declare
  d public.deals%rowtype;
  blockers text[] := array[]::text[];
  final_legs int; undelivered_final int; moving_other int;
begin
  select * into d from public.deals where id = p_matter;
  if not found then return array['MATTER_NOT_FOUND']; end if;

  if d.payment_confirmed is distinct from true or d.payment_status is distinct from 'paid'
     or d.payment_settlement_status is distinct from 'cleared' or d.amount_due is null or d.amount_due <= 0
     or d.amount_paid is null or round(d.amount_paid * 100) <> round(d.amount_due * 100)
     or (d.final_total is not null and d.final_total > 0 and d.amount_paid + case when d.balance_payment_status = 'paid'
         and d.balance_paid_at is not null then coalesce(d.balance_amount_received, 0) else 0 end = d.final_total) is distinct from true then
    blockers := array_append(blockers, 'FINANCIAL_CLEARANCE_REQUIRED');
  end if;
  if d.is_paid_and_released is distinct from true
     or not exists (select 1 from public.custody_ledger c where c.deal_id = p_matter and c.event = 'DOC_RELEASE_CONFIRMED') then
    blockers := array_append(blockers, 'AUTHORIZED_RELEASE_REQUIRED');
  end if;
  if exists (select 1 from public.compliance_incidents i where i.matter_id = p_matter
             and i.status not in ('CLOSED', 'MATTER_RESTORED_OR_CLOSED') and (i.release_frozen or i.severity in ('HIGH', 'CRITICAL'))) then
    blockers := array_append(blockers, 'INCIDENT_RESOLUTION_REQUIRED');
  end if;
  if exists (select 1 from public.ron_sessions s where s.matter_id = p_matter and s.ron_lifecycle_state = 'COMPLETED'
             and not public.ron_statutory_evidence_verified(s.id))
     or exists (select 1 from public.ron_sessions s where s.matter_id = p_matter
             and s.ron_lifecycle_state not in ('COMPLETED', 'FAILED', 'CANCELLED')) then
    blockers := array_append(blockers, 'STATUTORY_EVIDENCE_REQUIRED');
  end if;
  if exists (select 1 from public.matter_translation_jobs t where t.matter_id = p_matter and t.status not in ('QC_PASSED', 'CANCELLED')) then
    blockers := array_append(blockers, 'TRANSLATION_QC_REQUIRED');
  end if;
  if lower(coalesce(d.destination_country, '')) like '%italy%' and not exists (
       select 1 from public.identifier_locks l where l.matter_id = p_matter::text and l.identifier_type = 'codice_fiscale'
       and l.status <> 'superseded' and l.match_status in ('confirmed', 'exact_match')) then
    blockers := array_append(blockers, 'IDENTIFIER_VERIFICATION_REQUIRED');
  end if;

  select count(*) filter (where leg_type in ('final_to_client', 'final_international') and custody_status <> 'exception'),
         count(*) filter (where leg_type in ('final_to_client', 'final_international') and custody_status not in ('delivered', 'exception')),
         count(*) filter (where leg_type not in ('final_to_client', 'final_international')
                          and custody_status in ('carrier_accepted', 'final_handoff', 'in_transit', 'return_in_transit'))
    into final_legs, undelivered_final, moving_other
    from public.matter_shipment_legs where matter_id = p_matter;
  if undelivered_final > 0 then blockers := array_append(blockers, 'DELIVERY_EVIDENCE_REQUIRED'); end if;
  if moving_other > 0 then blockers := array_append(blockers, 'CUSTODY_OBLIGATION_OPEN'); end if;
  if final_legs = 0 and coalesce(p_basis, '') <> 'DIGITAL_RELEASE' then blockers := array_append(blockers, 'DELIVERY_EVIDENCE_REQUIRED'); end if;
  if final_legs > 0 and p_basis = 'DIGITAL_RELEASE' then blockers := array_append(blockers, 'CLOSURE_BASIS_MISMATCH'); end if;
  return blockers;
end $$;

create or replace function public.close_matter_governed(p_actor uuid, p_matter uuid, p_basis text, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d public.deals%rowtype;
  existing public.matter_closures%rowtype;
  blockers text[];
  evidence jsonb;
  custody jsonb;
  step text;
begin
  perform public.governance_require_actor(p_actor, true);
  if p_basis not in ('PHYSICAL_DELIVERY', 'DIGITAL_RELEASE') then raise exception 'CLOSURE_BASIS_INVALID'; end if;
  if length(btrim(coalesce(p_reason, ''))) not between 10 and 1000 then raise exception 'CLOSURE_REASON_REQUIRED'; end if;
  select * into d from public.deals where id = p_matter for update;
  if not found then raise exception 'MATTER_NOT_FOUND'; end if;

  select * into existing from public.matter_closures where matter_id = p_matter;
  if found then
    return jsonb_build_object('matter_id', p_matter, 'closed_at', existing.closed_at, 'basis', existing.basis,
      'custody_hash', existing.custody_hash, 'duplicate', true);
  end if;

  blockers := public.matter_closure_blockers(p_matter, p_basis);
  if cardinality(blockers) > 0 then
    raise exception using errcode = 'P0001', message = 'MATTER_CLOSURE_BLOCKED', detail = array_to_string(blockers, ',');
  end if;

  -- Walk the canonical lifecycle using persisted courier evidence; each update is still checked by
  -- the transition and payment triggers.
  if d.status in ('in_execution', 'apostille_processing') then
    if p_basis = 'PHYSICAL_DELIVERY' and not exists (select 1 from public.matter_shipment_legs
        where matter_id = p_matter and leg_type in ('final_to_client', 'final_international') and shipped_at is not null) then
      raise exception using errcode = 'P0001', message = 'MATTER_CLOSURE_BLOCKED', detail = 'DISPATCH_EVIDENCE_REQUIRED';
    end if;
    update public.deals set status = 'in_transit', deal_status = 'in_transit' where id = p_matter;
    d.status := 'in_transit';
  end if;
  foreach step in array array['delivered', 'completed'] loop
    if d.status = 'in_transit' and step = 'delivered' then
      update public.deals set status = 'delivered', deal_status = 'delivered' where id = p_matter;
      d.status := 'delivered';
    elsif d.status = 'delivered' and step = 'completed' then
      update public.deals set status = 'completed', deal_status = 'completed', completed_at = now() where id = p_matter;
      d.status := 'completed';
    end if;
  end loop;
  if d.status is distinct from 'completed' then
    raise exception using errcode = 'P0001', message = 'MATTER_CLOSURE_BLOCKED', detail = 'LIFECYCLE_STATE_' || coalesce(d.status, 'UNKNOWN');
  end if;

  evidence := jsonb_build_object(
    'release_custody_event', (select c.hash from public.custody_ledger c where c.deal_id = p_matter and c.event = 'DOC_RELEASE_CONFIRMED' order by c.created_at desc limit 1),
    'delivered_legs', coalesce((select jsonb_agg(jsonb_build_object('leg_id', l.id, 'delivered_at', l.delivered_at)) from public.matter_shipment_legs l
                       where l.matter_id = p_matter and l.custody_status = 'delivered'), '[]'::jsonb),
    'translation_jobs_qc_passed', (select count(*) from public.matter_translation_jobs t where t.matter_id = p_matter and t.status = 'QC_PASSED'),
    'ron_sessions_completed', (select count(*) from public.ron_sessions s where s.matter_id = p_matter and s.ron_lifecycle_state = 'COMPLETED'));
  custody := public.append_custody_event(jsonb_build_object('deal_id', p_matter, 'event', 'MATTER_CLOSED', 'actor_type', 'operator',
    'actor_id', p_actor::text, 'location', null, 'method', null, 'status', 'closed',
    'notes', 'Matter closed after governed closure checks', 'metadata', jsonb_build_object('basis', p_basis, 'evidence', evidence)),
    encode(sha256(convert_to('matter-closed:' || p_matter::text, 'utf8')), 'hex'));
  insert into public.matter_closures (matter_id, closed_by, basis, reason, evidence, custody_hash)
  values (p_matter, p_actor, p_basis, btrim(p_reason), evidence, custody ->> 'hash');
  return jsonb_build_object('matter_id', p_matter, 'basis', p_basis, 'custody_hash', custody ->> 'hash', 'duplicate', false);
end $$;

revoke all on function public.matter_closure_blockers(uuid, text) from public, anon, authenticated;
revoke all on function public.close_matter_governed(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.matter_closure_blockers(uuid, text) to service_role;
grant execute on function public.close_matter_governed(uuid, uuid, text, text) to service_role;

commit;
