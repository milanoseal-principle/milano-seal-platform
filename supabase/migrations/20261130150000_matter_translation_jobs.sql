-- Governed document translation for international Matters (forward-only).
--
-- A translation is a distinct, immutable document version (new stage 'translation') whose
-- parent is the exact source version it translates. A translation job records why the
-- translation is needed (a sourced receiving-authority requirement, a client request or an
-- operator review), who translated it (opaque reference only), and an independent QC
-- decision: the QC reviewer can never be the person who submitted the translation.
--
-- RELEASE POLICY IS UNCHANGED: record_document_release is not modified. Translation readiness
-- is exposed through matter_translation_readiness() for operator review and release
-- readiness; making it a release gate requires separate approval.

begin;

alter table public.document_versions drop constraint if exists document_versions_stage_check;
alter table public.document_versions add constraint document_versions_stage_check check (stage in (
  'intake_upload', 'draft', 'client_approved', 'ron_ready', 'executed', 'scan_back',
  'apostille_packet', 'apostilled', 'final_packet', 'released', 'archived', 'translation'));

create table if not exists public.matter_translation_jobs (
  id                    uuid        primary key default gen_random_uuid(),
  matter_id             uuid        not null references public.deals(id) on delete restrict,
  source_version_id     uuid        not null references public.document_versions(id) on delete restrict,
  source_sha256         text        not null check (source_sha256 ~ '^[a-f0-9]{64}$'),
  source_language       text        not null check (source_language ~ '^[a-z]{2}$'),
  target_language       text        not null check (target_language ~ '^[a-z]{2}$'),
  translation_type      text        not null check (translation_type in ('certified', 'sworn', 'simple')),
  requirement_basis     text        not null check (requirement_basis in ('RECEIVING_AUTHORITY_REQUIREMENT', 'CLIENT_REQUEST', 'OPERATOR_REVIEW')),
  requirement_rule_id   uuid        references public.receiving_authority_requirements(id) on delete restrict,
  status                text        not null default 'REQUESTED'
                          check (status in ('REQUESTED', 'ASSIGNED', 'SUBMITTED', 'QC_PASSED', 'QC_FAILED', 'CANCELLED')),
  translator_reference  text        check (translator_reference is null or translator_reference ~ '^[A-Za-z0-9][A-Za-z0-9:_/.-]{0,199}$'),
  translated_version_id uuid        references public.document_versions(id) on delete restrict,
  translated_sha256     text        check (translated_sha256 is null or translated_sha256 ~ '^[a-f0-9]{64}$'),
  requested_by          uuid        not null,
  assigned_by           uuid,
  assigned_at           timestamptz,
  submitted_by          uuid,
  submitted_at          timestamptz,
  qc_by                 uuid,
  qc_at                 timestamptz,
  qc_reason             text,
  cancelled_reason      text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint translation_languages_differ check (source_language <> target_language),
  constraint translation_requirement_source check (requirement_basis <> 'RECEIVING_AUTHORITY_REQUIREMENT' or requirement_rule_id is not null),
  constraint translation_submission_complete check (status not in ('SUBMITTED', 'QC_PASSED')
    or (translated_version_id is not null and translated_sha256 is not null and submitted_by is not null)),
  constraint translation_qc_separation check (qc_by is null or submitted_by is null or qc_by <> submitted_by)
);
create unique index if not exists matter_translation_jobs_one_active
  on public.matter_translation_jobs (source_version_id, target_language) where status <> 'CANCELLED';
create index if not exists matter_translation_jobs_matter on public.matter_translation_jobs (matter_id, status);

create table if not exists public.matter_translation_events (
  id          uuid        primary key default gen_random_uuid(),
  job_id      uuid        not null references public.matter_translation_jobs(id) on delete restrict,
  matter_id   uuid        not null references public.deals(id) on delete restrict,
  action      text        not null,
  from_status text,
  to_status   text        not null,
  actor_id    uuid        not null,
  reason      text,
  metadata    jsonb       not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists matter_translation_events_job on public.matter_translation_events (job_id, created_at);

create or replace function public.matter_translation_events_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'TRANSLATION_EVENTS_APPEND_ONLY';
end $$;
drop trigger if exists matter_translation_events_immutable on public.matter_translation_events;
create trigger matter_translation_events_immutable before update or delete on public.matter_translation_events
  for each row execute function public.matter_translation_events_append_only();

alter table public.matter_translation_jobs enable row level security;
alter table public.matter_translation_events enable row level security;
revoke all on public.matter_translation_jobs, public.matter_translation_events from public, anon, authenticated;
grant all on public.matter_translation_jobs, public.matter_translation_events to service_role;

-- Opens a job for an exact source version of the Matter. Idempotent on (source, target language).
create or replace function public.open_matter_translation(
  p_actor uuid, p_matter uuid, p_source_version uuid, p_source_language text, p_target_language text,
  p_translation_type text, p_requirement_basis text, p_requirement_rule uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.document_versions%rowtype; j public.matter_translation_jobs%rowtype; rule_authority uuid;
begin
  if p_actor is null then raise exception 'TRANSLATION_ACTOR_REQUIRED'; end if;
  -- Validate the request itself before any idempotent replay can answer it.
  if p_requirement_basis = 'RECEIVING_AUTHORITY_REQUIREMENT' and p_requirement_rule is null then
    raise exception 'TRANSLATION_REQUIREMENT_RULE_REQUIRED'; end if;
  select * into v from public.document_versions where id = p_source_version and matter_id = p_matter;
  if not found then raise exception 'TRANSLATION_SOURCE_NOT_IN_MATTER'; end if;
  if v.stage = 'translation' then raise exception 'TRANSLATION_SOURCE_IS_TRANSLATION'; end if;
  if p_requirement_rule is not null then
    select authority_id into rule_authority from public.receiving_authority_requirements
      where id = p_requirement_rule and requirement = 'TRANSLATION' and superseded_at is null;
    if not found then raise exception 'TRANSLATION_REQUIREMENT_RULE_INVALID'; end if;
  end if;
  select * into j from public.matter_translation_jobs
    where source_version_id = p_source_version and target_language = p_target_language and status <> 'CANCELLED';
  if found then
    return jsonb_build_object('job_id', j.id, 'status', j.status, 'duplicate', true);
  end if;
  insert into public.matter_translation_jobs (matter_id, source_version_id, source_sha256, source_language, target_language,
    translation_type, requirement_basis, requirement_rule_id, requested_by)
  values (p_matter, p_source_version, v.file_hash, p_source_language, p_target_language,
    p_translation_type, p_requirement_basis, p_requirement_rule, p_actor)
  returning * into j;
  insert into public.matter_translation_events (job_id, matter_id, action, from_status, to_status, actor_id, metadata)
  values (j.id, p_matter, 'open', null, 'REQUESTED', p_actor,
    jsonb_build_object('source_sha256', v.file_hash, 'target_language', p_target_language, 'requirement_basis', p_requirement_basis));
  return jsonb_build_object('job_id', j.id, 'status', j.status, 'duplicate', false);
end $$;

-- Single governed transition. p_expected_status is the caller's view; a stale view is refused.
create or replace function public.transition_matter_translation(
  p_job uuid, p_actor uuid, p_action text, p_expected_status text,
  p_translator_reference text default null, p_translated_version uuid default null, p_reason text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare j public.matter_translation_jobs%rowtype; t public.document_versions%rowtype; target text; reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if p_actor is null then raise exception 'TRANSLATION_ACTOR_REQUIRED'; end if;
  select * into j from public.matter_translation_jobs where id = p_job for update;
  if not found then raise exception 'TRANSLATION_JOB_NOT_FOUND'; end if;
  target := case p_action when 'assign' then 'ASSIGNED' when 'submit' then 'SUBMITTED' when 'qc_pass' then 'QC_PASSED'
    when 'qc_fail' then 'QC_FAILED' when 'cancel' then 'CANCELLED' else null end;
  if target is null then raise exception 'TRANSLATION_ACTION_INVALID'; end if;
  if j.status = target and p_expected_status = target then
    return jsonb_build_object('job_id', j.id, 'status', j.status, 'duplicate', true);
  end if;
  if j.status is distinct from p_expected_status then raise exception 'STALE_TRANSLATION_JOB'; end if;

  if p_action = 'assign' then
    if j.status not in ('REQUESTED', 'QC_FAILED') then raise exception 'INVALID_TRANSLATION_TRANSITION'; end if;
    if p_translator_reference is null or p_translator_reference !~ '^[A-Za-z0-9][A-Za-z0-9:_/.-]{0,199}$' then
      raise exception 'TRANSLATOR_REFERENCE_REQUIRED'; end if;
    update public.matter_translation_jobs set status = 'ASSIGNED', translator_reference = p_translator_reference,
      assigned_by = p_actor, assigned_at = now(), translated_version_id = null, translated_sha256 = null,
      submitted_by = null, submitted_at = null, qc_by = null, qc_at = null, qc_reason = null, updated_at = now()
      where id = j.id;
  elsif p_action = 'submit' then
    if j.status <> 'ASSIGNED' then raise exception 'INVALID_TRANSLATION_TRANSITION'; end if;
    select * into t from public.document_versions where id = p_translated_version and matter_id = j.matter_id;
    if not found then raise exception 'TRANSLATION_VERSION_NOT_IN_MATTER'; end if;
    if t.stage <> 'translation' or t.parent_version_id is distinct from j.source_version_id then
      raise exception 'TRANSLATION_LINEAGE_REQUIRED'; end if;
    if t.file_hash = j.source_sha256 then raise exception 'TRANSLATION_IDENTICAL_TO_SOURCE'; end if;
    update public.matter_translation_jobs set status = 'SUBMITTED', translated_version_id = t.id, translated_sha256 = t.file_hash,
      submitted_by = p_actor, submitted_at = now(), updated_at = now() where id = j.id;
  elsif p_action in ('qc_pass', 'qc_fail') then
    if j.status <> 'SUBMITTED' then raise exception 'INVALID_TRANSLATION_TRANSITION'; end if;
    if reason is null then raise exception 'TRANSLATION_QC_REASON_REQUIRED'; end if;
    if p_actor = j.submitted_by then raise exception 'TRANSLATION_QC_SEPARATION_REQUIRED'; end if;
    if not exists (select 1 from public.document_versions where id = j.translated_version_id and file_hash = j.translated_sha256) then
      raise exception 'TRANSLATION_VERSION_CHANGED'; end if;
    update public.matter_translation_jobs set status = target, qc_by = p_actor, qc_at = now(), qc_reason = reason, updated_at = now()
      where id = j.id;
  else
    if j.status in ('QC_PASSED', 'CANCELLED') then raise exception 'INVALID_TRANSLATION_TRANSITION'; end if;
    if reason is null then raise exception 'TRANSLATION_CANCEL_REASON_REQUIRED'; end if;
    update public.matter_translation_jobs set status = 'CANCELLED', cancelled_reason = reason, updated_at = now() where id = j.id;
  end if;

  insert into public.matter_translation_events (job_id, matter_id, action, from_status, to_status, actor_id, reason, metadata)
  values (j.id, j.matter_id, p_action, j.status, target, p_actor, reason,
    jsonb_strip_nulls(jsonb_build_object('translator_reference', p_translator_reference, 'translated_version_id', p_translated_version)));
  return jsonb_build_object('job_id', j.id, 'status', target, 'duplicate', false);
end $$;

-- Readiness projection: every non-cancelled job must have passed independent QC.
create or replace function public.matter_translation_readiness(p_matter uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'matter_id', p_matter,
    'jobs', count(*) filter (where status <> 'CANCELLED'),
    'qc_passed', count(*) filter (where status = 'QC_PASSED'),
    'outstanding', count(*) filter (where status not in ('QC_PASSED', 'CANCELLED')),
    'ready', count(*) filter (where status not in ('QC_PASSED', 'CANCELLED')) = 0,
    'release_gate', 'NOT_ENFORCED_PENDING_APPROVAL')
  from public.matter_translation_jobs where matter_id = p_matter
$$;

revoke all on function public.open_matter_translation(uuid, uuid, uuid, text, text, text, text, uuid) from public, anon, authenticated;
revoke all on function public.transition_matter_translation(uuid, uuid, text, text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.matter_translation_readiness(uuid) from public, anon, authenticated;
grant execute on function public.open_matter_translation(uuid, uuid, uuid, text, text, text, text, uuid) to service_role;
grant execute on function public.transition_matter_translation(uuid, uuid, text, text, text, uuid, text) to service_role;
grant execute on function public.matter_translation_readiness(uuid) to service_role;

commit;
