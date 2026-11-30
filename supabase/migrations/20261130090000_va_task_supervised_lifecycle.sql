-- VA task supervised lifecycle (forward-only).
--
-- 20261112120000_va_task_ledger.sql defined the in_progress and review statuses
-- but only the complete and escalate transitions, so a VA could not accept a
-- task, report progress, attach evidence or submit work for review, and a
-- supervisor could not approve, request a correction or reassign. This adds
-- those transitions without changing the existing ones.
--
-- Authority model (unchanged): the server calls these with the service role
-- after authoritative role resolution. The functions enforce ownership,
-- current state, same-Matter evidence and separation of duties, and append
-- the audit event in the same transaction as the state change.

begin;

-- Evidence reference on the event ledger: a files.id that belongs to the
-- task's own Matter. Nullable; no existing rows change.
alter table public.va_task_events add column if not exists evidence_file_id uuid;

do $$
declare
  c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public' and rel.relname = 'va_task_events' and con.contype = 'c'
      and pg_get_constraintdef(con.oid) like '%event_type%'
  loop
    execute format('alter table public.va_task_events drop constraint %I', c.conname);
  end loop;
end
$$;

alter table public.va_task_events add constraint va_task_events_event_type_check check (event_type in (
  'VA_TASK_CREATED', 'VA_TASK_ASSIGNED', 'VA_TASK_COMPLETED', 'VA_TASK_ESCALATED', 'VA_TASK_CANCELLED',
  'VA_TASK_ACCEPTED', 'VA_TASK_PROGRESS', 'VA_TASK_SUBMITTED_FOR_REVIEW',
  'VA_TASK_REVIEW_APPROVED', 'VA_TASK_CORRECTION_REQUESTED', 'VA_TASK_REASSIGNED'
));

-- VA-side work transitions. Only the assigned VA may act.
--   accept        pending      -> in_progress
--   progress      in_progress  -> in_progress  (note required)
--   submit_review in_progress  -> review       (note required; evidence optional)
create or replace function public.va_task_work(
  p_task uuid, p_actor uuid, p_action text, p_note text default null, p_evidence_file uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.va_tasks%rowtype;
  note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_task is null or p_actor is null or p_action not in ('accept', 'progress', 'submit_review') then
    raise exception 'VA_TASK_TRANSITION_INVALID';
  end if;
  if note is not null and length(note) > 1000 then raise exception 'VA_TASK_NOTE_TOO_LONG'; end if;
  select * into t from public.va_tasks where id = p_task for update;
  if not found then raise exception 'VA_TASK_NOT_FOUND'; end if;
  if t.assigned_to is distinct from p_actor then raise exception 'VA_TASK_NOT_ASSIGNED'; end if;
  if p_evidence_file is not null and not exists (
    select 1 from public.files f where f.id = p_evidence_file and f.deal_id = t.matter_id
  ) then
    raise exception 'VA_TASK_EVIDENCE_INVALID';
  end if;

  if p_action = 'accept' then
    if t.status <> 'pending' then raise exception 'VA_TASK_STATE_CONFLICT'; end if;
    update public.va_tasks set status = 'in_progress', updated_at = now() where id = t.id;
    insert into public.va_task_events (task_id, matter_id, actor_id, event_type, description, severity, evidence_file_id)
    values (t.id, t.matter_id, p_actor, 'VA_TASK_ACCEPTED', coalesce(note, 'Task accepted by VA'), 'info', p_evidence_file);
  elsif p_action = 'progress' then
    if t.status <> 'in_progress' then raise exception 'VA_TASK_STATE_CONFLICT'; end if;
    if note is null then raise exception 'VA_TASK_NOTE_REQUIRED'; end if;
    update public.va_tasks set updated_at = now() where id = t.id;
    insert into public.va_task_events (task_id, matter_id, actor_id, event_type, description, severity, evidence_file_id)
    values (t.id, t.matter_id, p_actor, 'VA_TASK_PROGRESS', note, 'info', p_evidence_file);
  else
    if t.status <> 'in_progress' then raise exception 'VA_TASK_STATE_CONFLICT'; end if;
    if note is null then raise exception 'VA_TASK_NOTE_REQUIRED'; end if;
    update public.va_tasks set status = 'review', updated_at = now() where id = t.id;
    insert into public.va_task_events (task_id, matter_id, actor_id, event_type, description, severity, evidence_file_id)
    values (t.id, t.matter_id, p_actor, 'VA_TASK_SUBMITTED_FOR_REVIEW', note, 'info', p_evidence_file);
  end if;
  return t.id;
end
$$;

-- Supervisor transitions. The caller's supervisory role is resolved by the
-- server; the function enforces state and separation of duties.
--   approve             review                         -> completed   (supervisor is not the assignee)
--   request_correction  review                         -> in_progress (note required)
--   reassign            pending|in_progress|escalated  -> pending     (new assignee, note required)
create or replace function public.va_task_supervise(
  p_task uuid, p_supervisor uuid, p_action text, p_note text default null, p_assignee uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.va_tasks%rowtype;
  note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_task is null or p_supervisor is null or p_action not in ('approve', 'request_correction', 'reassign') then
    raise exception 'VA_TASK_TRANSITION_INVALID';
  end if;
  if note is not null and length(note) > 1000 then raise exception 'VA_TASK_NOTE_TOO_LONG'; end if;
  select * into t from public.va_tasks where id = p_task for update;
  if not found then raise exception 'VA_TASK_NOT_FOUND'; end if;
  if t.assigned_to = p_supervisor then raise exception 'VA_TASK_SELF_REVIEW'; end if;

  if p_action = 'approve' then
    if t.status <> 'review' then raise exception 'VA_TASK_STATE_CONFLICT'; end if;
    update public.va_tasks set status = 'completed', completed_at = now(), updated_at = now() where id = t.id;
    insert into public.va_task_events (task_id, matter_id, actor_id, event_type, description, severity)
    values (t.id, t.matter_id, p_supervisor, 'VA_TASK_REVIEW_APPROVED', coalesce(note, 'Work approved by supervisor'), 'info');
  elsif p_action = 'request_correction' then
    if t.status <> 'review' then raise exception 'VA_TASK_STATE_CONFLICT'; end if;
    if note is null then raise exception 'VA_TASK_NOTE_REQUIRED'; end if;
    update public.va_tasks set status = 'in_progress', updated_at = now() where id = t.id;
    insert into public.va_task_events (task_id, matter_id, actor_id, event_type, description, severity)
    values (t.id, t.matter_id, p_supervisor, 'VA_TASK_CORRECTION_REQUESTED', note, 'warning');
  else
    if t.status not in ('pending', 'in_progress', 'escalated') then raise exception 'VA_TASK_STATE_CONFLICT'; end if;
    if p_assignee is null or p_assignee = t.assigned_to then raise exception 'VA_TASK_ASSIGNEE_INVALID'; end if;
    if note is null then raise exception 'VA_TASK_NOTE_REQUIRED'; end if;
    update public.va_tasks set status = 'pending', assigned_to = p_assignee, updated_at = now() where id = t.id;
    insert into public.va_task_events (task_id, matter_id, actor_id, event_type, description, severity)
    values (t.id, t.matter_id, p_supervisor, 'VA_TASK_REASSIGNED', note, 'info');
  end if;
  return t.id;
end
$$;

revoke all on function public.va_task_work(uuid, uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.va_task_supervise(uuid, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.va_task_work(uuid, uuid, text, text, uuid) to service_role;
grant execute on function public.va_task_supervise(uuid, uuid, text, text, uuid) to service_role;

commit;
