-- Alliance partner escalation and self-service profile maintenance (forward-only).
--
-- Partners could report progress, evidence and correction responses on their own assignments,
-- but could not escalate a problem: /api/dispatch/escalate is dispatcher-only. ESCALATION is
-- added as a partner assignment event through the same governed report function (own
-- assignment, good standing, active assignment, bounded note) and notifies the assigning
-- operator through the existing canonical notification trigger.
--
-- Partners also had no way to maintain their own contact details. partner_update_profile()
-- changes only contact fields (never territory, commission, capabilities or verification) and
-- appends every change to an immutable change log.

begin;

alter table public.operator_assignment_events drop constraint if exists operator_assignment_events_event_type_check;
alter table public.operator_assignment_events add constraint operator_assignment_events_event_type_check
  check (event_type in ('PROGRESS', 'EVIDENCE', 'CORRECTION_REQUESTED', 'CORRECTION_RESPONSE', 'REVIEWED', 'ESCALATION'));

create or replace function public.partner_assignment_report(
  p_assignment uuid, p_profile uuid, p_kind text, p_note text, p_evidence_file uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.operator_assignments%rowtype;
  standing text;
  note text := nullif(btrim(coalesce(p_note, '')), '');
  event_id uuid;
begin
  if p_assignment is null or p_profile is null or p_kind not in ('progress', 'evidence', 'correction_response', 'escalation') then
    raise exception 'INVALID_ASSIGNMENT_REPORT';
  end if;
  if note is null then raise exception 'ASSIGNMENT_NOTE_REQUIRED'; end if;
  if length(note) > 1000 then raise exception 'ASSIGNMENT_NOTE_TOO_LONG'; end if;
  select * into a from public.operator_assignments where id = p_assignment for update;
  if not found or a.operator_id is distinct from p_profile then raise exception 'ASSIGNMENT_NOT_FOUND'; end if;
  select onboarding_status into standing from public.operator_profiles where id = a.operator_id;
  if standing is distinct from 'approved' then raise exception 'PARTNER_NOT_IN_GOOD_STANDING'; end if;
  if a.assignment_status not in ('accepted', 'in_progress') then raise exception 'INVALID_ASSIGNMENT_TRANSITION'; end if;
  if p_kind = 'evidence' and p_evidence_file is null then raise exception 'ASSIGNMENT_EVIDENCE_INVALID'; end if;
  if p_evidence_file is not null and not exists (
    select 1 from public.files f where f.id = p_evidence_file and f.deal_id = a.deal_id
  ) then raise exception 'ASSIGNMENT_EVIDENCE_INVALID'; end if;
  if p_kind = 'correction_response' then
    if not a.correction_open then raise exception 'NO_OPEN_CORRECTION'; end if;
    update public.operator_assignments set correction_open = false, updated_at = now() where id = a.id;
  else
    update public.operator_assignments set updated_at = now() where id = a.id;
  end if;
  insert into public.operator_assignment_events (assignment_id, deal_id, operator_id, actor_type, actor_ref, event_type, note, evidence_file_id)
  values (a.id, a.deal_id, a.operator_id, 'partner', p_profile::text, upper(p_kind), note, p_evidence_file)
  returning id into event_id;
  return event_id;
end
$$;

create or replace function public.queue_alliance_assignment_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.operator_assignments%rowtype;
  recipient uuid;
  recipient_email text;
  matter_reference text;
  kind text;
  label text;
begin
  select * into a from public.operator_assignments where id = new.assignment_id;
  if new.actor_type = 'operator' then
    select o.user_id into recipient from public.operators o
      where o.profile_id = new.operator_id and coalesce(o.is_active, true) limit 1;
  else
    select u.id into recipient from auth.users u where lower(u.email) = lower(btrim(a.assigned_by)) limit 1;
  end if;
  if recipient is null then return new; end if;
  select lower(btrim(u.email)) into recipient_email from auth.users u
    where u.id = recipient and coalesce(u.raw_app_meta_data ->> 'disabled', 'false') <> 'true';
  if nullif(recipient_email, '') is null or recipient_email = lower(btrim(new.actor_ref)) then return new; end if;

  select d.deal_id into matter_reference from public.deals d where d.id = new.deal_id;
  label := case new.event_type
    when 'PROGRESS' then 'progress reported' when 'EVIDENCE' then 'evidence submitted'
    when 'CORRECTION_RESPONSE' then 'correction answered' when 'CORRECTION_REQUESTED' then 'correction requested'
    when 'REVIEWED' then 'work reviewed' when 'ESCALATION' then 'escalation raised by the partner' end;
  kind := 'alliance_assignment_' || lower(new.event_type) || '_' || new.id::text;
  insert into public.notifications (
    deal_id, recipient_email, channel, type, template_id, template_version, subject, message,
    status, provider, delivery_status, delivery_attempts, idempotency_key, correlation_id, queued_at, metadata
  ) values (
    new.deal_id, recipient_email, 'email', kind, 'alliance_assignment_v1', '1',
    left('Alliance assignment ' || label || coalesce(': ' || matter_reference, ''), 200),
    left('An Alliance assignment was updated (' || label || ')' || coalesce(' on Matter ' || matter_reference, '')
      || '. Open your workspace for details.', 2000),
    'pending', 'resend', 'pending', 0, new.deal_id::text || ':' || kind || ':' || recipient_email, new.deal_id, now(),
    jsonb_build_object('event', new.event_type, 'assignment_id', new.assignment_id, 'assignment_event_id', new.id,
      'recipient_user_id', recipient, 'evidence_scope', 'provider_acceptance_only', 'final_delivery_proven', false)
  ) on conflict (idempotency_key) where idempotency_key is not null do nothing;
  return new;
end
$$;

create table if not exists public.operator_profile_changes (
  id          uuid        primary key default gen_random_uuid(),
  operator_id uuid        not null references public.operator_profiles(id) on delete restrict,
  actor_user  uuid        not null,
  field       text        not null,
  prior_value text,
  new_value   text,
  created_at  timestamptz not null default now()
);
create index if not exists operator_profile_changes_operator on public.operator_profile_changes (operator_id, created_at);
alter table public.operator_profile_changes enable row level security;
revoke all on public.operator_profile_changes from public, anon, authenticated;
grant all on public.operator_profile_changes to service_role;
create or replace function public.operator_profile_changes_append_only() returns trigger
language plpgsql set search_path = '' as $$ begin raise exception 'PROFILE_CHANGE_HISTORY_IMMUTABLE'; end $$;
drop trigger if exists operator_profile_changes_immutable on public.operator_profile_changes;
create trigger operator_profile_changes_immutable before update or delete on public.operator_profile_changes
  for each row execute function public.operator_profile_changes_append_only();

create or replace function public.partner_update_profile(p_profile uuid, p_user uuid, p_changes jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p public.operator_profiles%rowtype;
  k text;
  v text;
  changed int := 0;
begin
  if p_profile is null or p_user is null or jsonb_typeof(p_changes) is distinct from 'object' then raise exception 'INVALID_PROFILE_CHANGE'; end if;
  if exists (select 1 from jsonb_object_keys(p_changes) key where key not in ('phone', 'firm_name', 'city', 'region')) then
    raise exception 'PROFILE_FIELD_NOT_SELF_SERVICE';
  end if;
  select * into p from public.operator_profiles where id = p_profile for update;
  if not found then raise exception 'PROFILE_NOT_FOUND'; end if;
  for k, v in select key, nullif(btrim(value), '') from jsonb_each_text(p_changes) loop
    if v is not null and length(v) > 200 then raise exception 'PROFILE_VALUE_TOO_LONG'; end if;
    if (to_jsonb(p) ->> k) is distinct from v then
      insert into public.operator_profile_changes (operator_id, actor_user, field, prior_value, new_value)
      values (p_profile, p_user, k, to_jsonb(p) ->> k, v);
      changed := changed + 1;
    end if;
  end loop;
  if changed > 0 then
    update public.operator_profiles set
      phone = case when p_changes ? 'phone' then nullif(btrim(p_changes ->> 'phone'), '') else phone end,
      firm_name = case when p_changes ? 'firm_name' then nullif(btrim(p_changes ->> 'firm_name'), '') else firm_name end,
      city = case when p_changes ? 'city' then nullif(btrim(p_changes ->> 'city'), '') else city end,
      region = case when p_changes ? 'region' then nullif(btrim(p_changes ->> 'region'), '') else region end,
      updated_at = now()
    where id = p_profile;
  end if;
  return jsonb_build_object('operator_id', p_profile, 'changed', changed);
end $$;

revoke all on function public.partner_update_profile(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.partner_update_profile(uuid, uuid, jsonb) to service_role;

commit;
