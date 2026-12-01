-- Governed document-version rejection (forward-only).
--
-- approve_document_version was the only review decision for a pending document version; an
-- operator had no governed way to reject an unusable submission (for example a professional
-- upload of the wrong document), so a corrected submission could not be distinguished from a
-- parallel one. reject_document_version is the counterpart: operator governance authority,
-- bound to the exact reviewed bytes (hash), pending versions only, reason required, audited.
-- Rejected versions stay immutable history; a corrected submission is a new version whose
-- parent is the rejected one. Release still requires approved, release-ready versions only.

begin;

create or replace function public.reject_document_version(p_actor uuid, p_version uuid, p_expected_hash text, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.document_versions%rowtype;
begin
  perform public.governance_require_actor(p_actor, false);
  select * into v from public.document_versions where id = p_version;
  if not found then raise exception 'VERSION_NOT_FOUND'; end if;
  perform 1 from public.deals where id = v.matter_id for update;
  select * into v from public.document_versions where id = p_version for update;
  if v.file_hash is distinct from p_expected_hash or v.approval_status <> 'pending_review'
     or length(btrim(coalesce(p_reason, ''))) < 10 then
    raise exception 'VERSION_REVIEW_TARGET_MISMATCH';
  end if;
  update public.document_versions set approval_status = 'rejected', notes = btrim(p_reason) where id = v.id;
  insert into public.audit_events(actor_id, event_type, route, metadata)
  values (p_actor, 'SECURITY_DOCUMENT_VERSION_REJECTED', v.matter_id::text,
    jsonb_build_object('visibility', 'AUDIT', 'version_id', v.id, 'sha256', v.file_hash, 'reason', btrim(p_reason)));
  return v.id;
end $$;

revoke all on function public.reject_document_version(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.reject_document_version(uuid, uuid, text, text) to service_role;

commit;
