-- VA task notifications through the canonical notification queue (forward-only).
--
-- Every VA task transition appends exactly one public.va_task_events row in the same
-- transaction as the state change (20261112120000, 20261130090000, and the assignment
-- route). This trigger queues the matching internal notification in that transaction, so
-- a notification exists if and only if the transition committed.
--
-- Recipients are internal and authorized by role in the task, never a client:
--   assignee  <- ASSIGNED, REASSIGNED, CORRECTION_REQUESTED, REVIEW_APPROVED, CANCELLED
--   assigner  <- ACCEPTED, PROGRESS, SUBMITTED_FOR_REVIEW, ESCALATED, COMPLETED
-- The actor is never notified about their own action, and disabled accounts are skipped.
-- Rows are queued as pending with the canonical idempotency key format
-- (<matter|corporate>:<type>:<email>), so replays never duplicate and the shared
-- claim/record path (send claim, bounded retry, provider_accepted vs delivered) applies.

begin;

create or replace function public.queue_va_task_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.va_tasks%rowtype;
  recipient uuid;
  recipient_email text;
  recipient_disabled boolean;
  matter_reference text;
  kind text;
  label text;
  subject text;
  body text;
begin
  select * into t from public.va_tasks where id = new.task_id;
  if not found then return new; end if;

  if new.event_type in ('VA_TASK_ASSIGNED', 'VA_TASK_REASSIGNED', 'VA_TASK_CORRECTION_REQUESTED',
                        'VA_TASK_REVIEW_APPROVED', 'VA_TASK_CANCELLED') then
    recipient := t.assigned_to;
  elsif new.event_type in ('VA_TASK_ACCEPTED', 'VA_TASK_PROGRESS', 'VA_TASK_SUBMITTED_FOR_REVIEW',
                           'VA_TASK_ESCALATED', 'VA_TASK_COMPLETED') then
    recipient := t.assigned_by;
  else
    return new;
  end if;
  if recipient is null or recipient = new.actor_id then return new; end if;

  select lower(btrim(u.email)), coalesce(u.raw_app_meta_data ->> 'disabled', 'false') = 'true'
    into recipient_email, recipient_disabled
  from auth.users u where u.id = recipient;
  if nullif(recipient_email, '') is null or recipient_disabled then return new; end if;

  select d.deal_id into matter_reference from public.deals d where d.id = t.matter_id;
  label := case new.event_type
    when 'VA_TASK_ASSIGNED' then 'assigned to you'
    when 'VA_TASK_REASSIGNED' then 'reassigned to you'
    when 'VA_TASK_CORRECTION_REQUESTED' then 'returned for correction'
    when 'VA_TASK_REVIEW_APPROVED' then 'approved'
    when 'VA_TASK_CANCELLED' then 'cancelled'
    when 'VA_TASK_ACCEPTED' then 'accepted'
    when 'VA_TASK_PROGRESS' then 'progress logged'
    when 'VA_TASK_SUBMITTED_FOR_REVIEW' then 'submitted for your review'
    when 'VA_TASK_ESCALATED' then 'escalated'
    when 'VA_TASK_COMPLETED' then 'completed'
  end;
  -- Internal copy only: task type and Matter reference, no client details or notes.
  subject := left('VA task ' || label || ': ' || replace(t.task_type, '_', ' '), 200);
  body := left('A VA task was ' || label || '. Task: ' || replace(t.task_type, '_', ' ')
    || coalesce('. Matter ' || matter_reference, '') || '. Open the VA workspace for details.', 2000);
  kind := 'va_task_' || lower(substr(new.event_type, 9)) || '_' || new.id::text;

  insert into public.notifications (
    deal_id, recipient_email, channel, type, template_id, template_version, subject, message,
    status, provider, delivery_status, delivery_attempts, idempotency_key, correlation_id, queued_at, metadata
  ) values (
    t.matter_id, recipient_email, 'email', kind, 'va_task_lifecycle_v1', '1', subject, body,
    'pending', 'resend', 'pending', 0,
    coalesce(t.matter_id::text, 'corporate') || ':' || kind || ':' || recipient_email,
    t.matter_id, now(),
    jsonb_build_object('event', new.event_type, 'va_task_id', t.id, 'va_task_event_id', new.id,
      'recipient_user_id', recipient, 'evidence_scope', 'provider_acceptance_only', 'final_delivery_proven', false)
  )
  on conflict (idempotency_key) where idempotency_key is not null do nothing;
  return new;
end
$$;

revoke all on function public.queue_va_task_notification() from public, anon, authenticated;

drop trigger if exists va_task_events_queue_notification on public.va_task_events;
create trigger va_task_events_queue_notification
  after insert on public.va_task_events
  for each row execute function public.queue_va_task_notification();

commit;
