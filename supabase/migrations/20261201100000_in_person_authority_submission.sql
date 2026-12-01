-- Governed authority submission for in-person / mobile apostille Matters (forward-only).
--
-- record_document_release refuses an apostille-required Matter in in_execution
-- (NO_AUTHENTICATION_ROUTE_REQUIRED); it must be in apostille_processing. The only governed path
-- into apostille_processing was the RON Apostille QA action, and the founder status route reserves
-- that transition for it, so an in-person or mobile apostille Matter could never be released
-- (found by the signed-in Italy journey).
--
-- record_authority_submission() moves such a Matter from in_execution to apostille_processing
-- once, only on canonical evidence: in-person or mobile execution truth with apostille required,
-- verified settlement (the payment trigger still applies), a current founder-approved executed
-- version, a dispatch-approved authority packet, and an approved apostille_packet version bound to
-- authority evidence (bind_authority_document_evidence). RON Matters keep their own QA path.

begin;

create or replace function public.record_authority_submission(p_actor uuid, p_matter uuid, p_submission_version uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d public.deals%rowtype;
  v public.document_versions%rowtype;
  custody jsonb;
begin
  perform public.governance_require_actor(p_actor, false);
  if length(btrim(coalesce(p_reason, ''))) not between 10 and 1000 then raise exception 'SUBMISSION_REASON_REQUIRED'; end if;
  select * into d from public.deals where id = p_matter for update;
  if not found then raise exception 'MATTER_NOT_FOUND'; end if;
  if d.status = 'apostille_processing' then
    return jsonb_build_object('matter_id', p_matter, 'status', d.status, 'duplicate', true);
  end if;
  if d.status is distinct from 'in_execution' then raise exception 'AUTHORITY_SUBMISSION_STATE_INVALID'; end if;
  if d.apostille_required is distinct from true or d.execution_truth->>'execution_method' not in ('in_person', 'mobile') then
    raise exception 'AUTHORITY_SUBMISSION_ROUTE_INVALID';
  end if;
  if not exists (select 1 from public.document_versions e where e.matter_id = p_matter and e.stage = 'executed'
                 and e.approval_status = 'approved' and e.superseded_by is null) then
    raise exception 'APPROVED_EXECUTED_VERSION_REQUIRED';
  end if;
  if nullif(d.execution_truth->'authority_packet'->>'dispatch_ready_at', '') is null
     or nullif(d.execution_truth->'authority_packet'->>'dispatch_approved_by', '') is null then
    raise exception 'GOVERNED_AUTHORITY_PACKET_REQUIRED';
  end if;
  select * into v from public.document_versions where id = p_submission_version and matter_id = p_matter;
  if not found or v.stage <> 'apostille_packet' or v.approval_status <> 'approved' or v.superseded_by is not null
     or jsonb_typeof(v.metadata->'authority_evidence') is distinct from 'object' then
    raise exception 'APPROVED_AUTHORITY_SUBMISSION_VERSION_REQUIRED';
  end if;
  update public.deals set status = 'apostille_processing', deal_status = 'apostille_processing' where id = p_matter;
  custody := public.append_custody_event(jsonb_build_object('deal_id', p_matter, 'event', 'AUTHORITY_SUBMITTED', 'actor_type', 'operator',
    'actor_id', p_actor::text, 'location', null, 'method', 'authority_submission', 'status', 'apostille_processing',
    'notes', btrim(p_reason), 'metadata', jsonb_build_object('submission_version_id', v.id, 'sha256', v.file_hash,
      'submission_reference', v.metadata->'authority_evidence'->>'submission_reference')),
    encode(sha256(convert_to('authority-submitted:' || p_matter::text, 'utf8')), 'hex'));
  return jsonb_build_object('matter_id', p_matter, 'status', 'apostille_processing', 'custody_hash', custody->>'hash', 'duplicate', false);
end $$;

revoke all on function public.record_authority_submission(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.record_authority_submission(uuid, uuid, uuid, text) to service_role;

commit;
