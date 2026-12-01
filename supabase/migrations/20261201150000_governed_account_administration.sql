-- Governed account administration (forward-only).
--
-- Internal account role and status were changed only outside the application (dashboard or
-- service-role scripts), with no reason, no history and no protection for privileged or last
-- founder accounts. govern_account() is the single governed path:
--   * actor must be an active, enabled, unbanned founder (founder, founder_admin, owner) or
--     administrator (admin, admin_operator, ops_manager);
--   * no actor may change its own account;
--   * founder/administrator roles (and accounts that hold them) are founder-only;
--   * roles come from a closed allowlist; unknown roles are refused, never stored;
--   * the last active founder cannot be demoted or disabled (founder rows are locked first so
--     concurrent demotions serialize);
--   * the change, prior state, actor and reason are appended to an immutable history and the
--     audit log in the same transaction; disabling also ends the target's sessions.
-- Authorization keeps reading app_metadata through resolveServerRole, which re-reads the user on
-- every request, so a change takes effect on the next request.

begin;

create table if not exists public.account_governance_events (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  target_id uuid not null,
  action text not null check (action in ('ROLE_CHANGED', 'DISABLED', 'ENABLED', 'ROLE_CHANGED_AND_DISABLED', 'ROLE_CHANGED_AND_ENABLED')),
  prior_role text,
  new_role text,
  prior_disabled boolean not null,
  new_disabled boolean not null,
  reason text not null check (length(btrim(reason)) between 10 and 1000),
  sessions_ended integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists account_governance_events_target_idx on public.account_governance_events (target_id, created_at);

alter table public.account_governance_events enable row level security;
revoke all on public.account_governance_events from public, anon, authenticated;
grant select, insert on public.account_governance_events to service_role;

create or replace function public.account_governance_events_immutable()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'ACCOUNT_GOVERNANCE_HISTORY_IMMUTABLE';
end $$;
drop trigger if exists account_governance_events_immutable on public.account_governance_events;
create trigger account_governance_events_immutable before update or delete on public.account_governance_events
  for each row execute function public.account_governance_events_immutable();

create or replace function public.governable_account_roles()
returns text[] language sql immutable set search_path = '' as $$
  select array[
    'founder_admin', 'admin', 'admin_operator', 'ops_manager',
    'execution_coordinator', 'apostille_coordinator', 'finance_operator', 'client_support', 'compliance_reviewer',
    'va_manager', 'virtual_assistant', 'intake_assistant', 'scheduling_assistant', 'document_coordinator',
    'translation_coordinator', 'courier_assistant', 'followup_coordinator', 'alliance_support_assistant', 'escalation_assistant',
    'alliance_partner', 'professional', 'client'
  ]
$$;

create or replace function public.govern_account(p_actor uuid, p_target uuid, p_role text, p_disabled boolean, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor_role text;
  founder_actor boolean;
  privileged constant text[] := array['founder', 'founder_admin', 'owner', 'admin', 'admin_operator', 'ops_manager'];
  founders constant text[] := array['founder', 'founder_admin', 'owner'];
  governors constant text[] := array['founder', 'founder_admin', 'owner', 'admin', 'admin_operator', 'ops_manager'];
  target auth.users%rowtype;
  prior_role text;
  prior_disabled boolean;
  next_role text;
  next_disabled boolean;
  other_founders integer;
  ended integer := 0;
  act text;
  event_id uuid;
begin
  if length(btrim(coalesce(p_reason, ''))) not between 10 and 1000 then raise exception 'ACCOUNT_GOVERNANCE_REASON_REQUIRED'; end if;
  if p_target is null then raise exception 'ACCOUNT_NOT_FOUND'; end if;
  if p_target = p_actor then raise exception 'SELF_GOVERNANCE_FORBIDDEN'; end if;
  if p_role is not null and not (p_role = any(public.governable_account_roles())) then raise exception 'ACCOUNT_ROLE_NOT_GOVERNABLE'; end if;

  -- Lock every founder row first (stable order), then read the actor under lock, then lock the
  -- target. Concurrent changes to founders serialize, and an actor demoted or disabled by a
  -- concurrent transaction is re-read after that transaction commits.
  perform 1 from auth.users u where u.raw_app_meta_data->>'role' = any(founders) order by u.id for update;
  select u.raw_app_meta_data->>'role' into actor_role from auth.users u
   where u.id = p_actor and coalesce(u.raw_app_meta_data->>'disabled', 'false') <> 'true'
     and (u.banned_until is null or u.banned_until <= now())
   for share;
  if actor_role is null or not (actor_role = any(governors)) then
    raise exception using errcode = '42501', message = 'GOVERNANCE_FORBIDDEN';
  end if;
  founder_actor := actor_role = any(founders);
  select * into target from auth.users where id = p_target for update;
  if not found then raise exception 'ACCOUNT_NOT_FOUND'; end if;

  prior_role := nullif(btrim(coalesce(target.raw_app_meta_data->>'role', '')), '');
  prior_disabled := coalesce(target.raw_app_meta_data->>'disabled', 'false') = 'true';
  next_role := coalesce(p_role, prior_role);
  next_disabled := coalesce(p_disabled, prior_disabled);

  if (prior_role = any(privileged) or next_role = any(privileged)) and not founder_actor then
    raise exception 'PRIVILEGED_ACCOUNT_REQUIRES_FOUNDER';
  end if;
  if next_role is not distinct from prior_role and next_disabled = prior_disabled then
    return jsonb_build_object('target_id', p_target, 'role', prior_role, 'disabled', prior_disabled, 'changed', false);
  end if;
  if prior_role = any(founders) and not prior_disabled
     and (not (next_role = any(founders)) or next_disabled) then
    select count(*) into other_founders from auth.users u
     where u.id <> p_target and u.raw_app_meta_data->>'role' = any(founders)
       and coalesce(u.raw_app_meta_data->>'disabled', 'false') <> 'true'
       and (u.banned_until is null or u.banned_until <= now());
    if other_founders = 0 then raise exception 'LAST_FOUNDER_PROTECTED'; end if;
  end if;

  update auth.users
     set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
           || jsonb_build_object('role', next_role, 'disabled', next_disabled)
   where id = p_target;

  if next_disabled and not prior_disabled and to_regclass('auth.sessions') is not null then
    execute 'delete from auth.sessions where user_id = $1' using p_target;
    get diagnostics ended = row_count;
  end if;

  act := case
    when next_role is distinct from prior_role and next_disabled <> prior_disabled
      then case when next_disabled then 'ROLE_CHANGED_AND_DISABLED' else 'ROLE_CHANGED_AND_ENABLED' end
    when next_role is distinct from prior_role then 'ROLE_CHANGED'
    when next_disabled then 'DISABLED' else 'ENABLED' end;
  insert into public.account_governance_events (actor_id, target_id, action, prior_role, new_role, prior_disabled, new_disabled, reason, sessions_ended)
  values (p_actor, p_target, act, prior_role, next_role, prior_disabled, next_disabled, btrim(p_reason), ended)
  returning id into event_id;
  insert into public.audit_events (actor_id, event_type, route, metadata)
  values (p_actor, 'ACCOUNT_GOVERNANCE_' || act, 'govern_account',
          jsonb_build_object('target_id', p_target, 'event_id', event_id, 'prior_role', prior_role, 'new_role', next_role,
                             'prior_disabled', prior_disabled, 'new_disabled', next_disabled, 'sessions_ended', ended));
  return jsonb_build_object('target_id', p_target, 'role', next_role, 'disabled', next_disabled, 'changed', true,
                            'action', act, 'event_id', event_id, 'sessions_ended', ended);
end $$;

revoke all on function public.governable_account_roles() from public, anon, authenticated;
revoke all on function public.govern_account(uuid, uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.governable_account_roles() to service_role;
grant execute on function public.govern_account(uuid, uuid, text, boolean, text) to service_role;

commit;
