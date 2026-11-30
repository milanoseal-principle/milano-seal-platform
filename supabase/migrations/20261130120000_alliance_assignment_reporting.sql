-- Alliance assignment reporting, standing enforcement and notifications (forward-only).
--
-- The dispatch lifecycle (075) lets a partner accept, start and complete an assignment, but
-- there was no way to report progress, submit evidence, request or answer a correction, or
-- record an operator review, and a partner who was later suspended could keep accepting and
-- completing work. This adds:
--   * public.operator_assignment_events: append-only partner/operator reporting ledger
--   * public.partner_assignment_report(): progress | evidence | correction_response
--   * public.operator_assignment_review(): request_correction | acknowledge
--   * a guard trigger: only partners in good standing (onboarding_status = 'approved') may
--     accept, work or complete an assignment, and an open correction blocks completion
--   * a notification trigger on the ledger (canonical queue, template alliance_assignment_v1)
-- 075's transition_dispatch_assignment is not modified.

begin;

alter table public.operator_assignments add column if not exists correction_open boolean not null default false;

create table if not exists public.operator_assignment_events (
  id               uuid        primary key default gen_random_uuid(),
  assignment_id    uuid        not null references public.operator_assignments(id) on delete restrict,
  deal_id          uuid        not null references public.deals(id) on delete restrict,
  operator_id      uuid        not null references public.operator_profiles(id) on delete restrict,
  actor_type       text        not null check (actor_type in ('partner', 'operator')),
  actor_ref        text        not null,
  event_type       text        not null check (event_type in ('PROGRESS', 'EVIDENCE', 'CORRECTION_REQUESTED', 'CORRECTION_RESPONSE', 'REVIEWED')),
  note             text        not null check (length(note) between 1 and 1000),
  evidence_file_id uuid        references public.files(id) on delete restrict,
  created_at       timestamptz not null default now()
);
create index if not exists operator_assignment_events_assignment_idx on public.operator_assignment_events (assignment_id, created_at);
alter table public.operator_assignment_events enable row level security;
revoke all on public.operator_assignment_events from public, anon, authenticated;
grant all on public.operator_assignment_events to service_role;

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
  if p_assignment is null or p_profile is null or p_kind not in ('progress', 'evidence', 'correction_response') then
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

create or replace function public.operator_assignment_review(
  p_assignment uuid, p_actor text, p_action text, p_note text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.operator_assignments%rowtype;
  note text := nullif(btrim(coalesce(p_note, '')), '');
  event_id uuid;
begin
  if p_assignment is null or nullif(btrim(coalesce(p_actor, '')), '') is null
     or p_action not in ('request_correction', 'acknowledge') then
    raise exception 'INVALID_ASSIGNMENT_REVIEW';
  end if;
  if note is null then raise exception 'ASSIGNMENT_NOTE_REQUIRED'; end if;
  if length(note) > 1000 then raise exception 'ASSIGNMENT_NOTE_TOO_LONG'; end if;
  select * into a from public.operator_assignments where id = p_assignment for update;
  if not found then raise exception 'ASSIGNMENT_NOT_FOUND'; end if;
  if a.assignment_status not in ('accepted', 'in_progress') then raise exception 'INVALID_ASSIGNMENT_TRANSITION'; end if;
  if p_action = 'request_correction' then
    if a.correction_open then raise exception 'CORRECTION_ALREADY_OPEN'; end if;
    update public.operator_assignments set correction_open = true, updated_at = now() where id = a.id;
  end if;
  insert into public.operator_assignment_events (assignment_id, deal_id, operator_id, actor_type, actor_ref, event_type, note)
  values (a.id, a.deal_id, a.operator_id, 'operator', btrim(p_actor),
          case p_action when 'request_correction' then 'CORRECTION_REQUESTED' else 'REVIEWED' end, note)
  returning id into event_id;
  return event_id;
end
$$;

-- Standing and correction guard on every assignment progression, whichever path writes it.
create or replace function public.guard_operator_assignment_progress()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  standing text;
begin
  if new.assignment_status is distinct from old.assignment_status
     and new.assignment_status in ('accepted', 'in_progress', 'completed') then
    select onboarding_status into standing from public.operator_profiles where id = new.operator_id;
    if standing is distinct from 'approved' then raise exception 'PARTNER_NOT_IN_GOOD_STANDING'; end if;
    if new.assignment_status = 'completed' and old.correction_open then raise exception 'CORRECTION_OPEN'; end if;
  end if;
  return new;
end
$$;

drop trigger if exists operator_assignments_guard_progress on public.operator_assignments;
create trigger operator_assignments_guard_progress
  before update of assignment_status on public.operator_assignments
  for each row execute function public.guard_operator_assignment_progress();

-- Notifications: operator actions notify the bound, active partner account; partner reports
-- notify the operator who assigned the work. Internal copy only; canonical idempotency keys.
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
    when 'REVIEWED' then 'work reviewed' end;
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

drop trigger if exists operator_assignment_events_queue_notification on public.operator_assignment_events;
create trigger operator_assignment_events_queue_notification
  after insert on public.operator_assignment_events
  for each row execute function public.queue_alliance_assignment_notification();

revoke all on function public.partner_assignment_report(uuid, uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.operator_assignment_review(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.guard_operator_assignment_progress() from public, anon, authenticated;
revoke all on function public.queue_alliance_assignment_notification() from public, anon, authenticated;
grant execute on function public.partner_assignment_report(uuid, uuid, text, text, uuid) to service_role;
grant execute on function public.operator_assignment_review(uuid, text, text, text) to service_role;

commit;
