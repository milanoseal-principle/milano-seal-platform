begin;

create table public.sign_in_account_governance_history (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null,
  actor_id uuid not null,
  previous_role text not null,
  resulting_role text not null,
  previous_disabled boolean not null,
  resulting_disabled boolean not null,
  reason text not null check (char_length(reason) between 1 and 500),
  recorded_at timestamptz not null default clock_timestamp()
);
create index sign_in_account_governance_history_account_idx
  on public.sign_in_account_governance_history(account_id, recorded_at desc, id);
alter table public.sign_in_account_governance_history enable row level security;
revoke all on public.sign_in_account_governance_history from public, anon, authenticated, service_role;

create function public.review_sign_in_accounts(p_actor uuid, p_after uuid, p_account uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_role text;
  accounts jsonb;
  history jsonb;
begin
  select trim(u.raw_app_meta_data->>'role') into actor_role
  from auth.users u
  where u.id = p_actor and u.deleted_at is null
    and (u.banned_until is null or u.banned_until <= clock_timestamp())
    and (u.raw_app_meta_data->'disabled') is distinct from 'true'::jsonb
  for share;

  if actor_role is null or actor_role not in ('founder', 'founder_admin', 'owner', 'admin') then
    raise exception 'ACCOUNT_GOVERNANCE_FORBIDDEN' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(to_jsonb(account) order by account.id), '[]'::jsonb)
  into accounts
  from (
    select u.id, u.email, coalesce(trim(u.raw_app_meta_data->>'role'), '') as role,
      (u.raw_app_meta_data->'disabled') is not distinct from 'true'::jsonb as disabled,
      coalesce(u.banned_until > clock_timestamp(), false) as banned
    from auth.users u
    where u.deleted_at is null and (p_after is null or u.id > p_after)
      and (p_account is null or u.id = p_account)
    order by u.id
    limit 50
  ) account;

  if p_account is not null then
    if jsonb_array_length(accounts) = 0 then
      raise exception 'ACCOUNT_NOT_FOUND';
    end if;
    select coalesce(jsonb_agg(to_jsonb(entry) order by entry.recorded_at desc, entry.id), '[]'::jsonb)
    into history
    from (
      select * from public.sign_in_account_governance_history
      where account_id = p_account order by recorded_at desc, id limit 50
    ) entry;
  end if;

  return jsonb_build_object('accounts', accounts, 'history', history, 'actorId', p_actor, 'actorRole', actor_role);
end;
$$;

create function public.govern_sign_in_account(
  p_actor uuid, p_account uuid, p_expected_role text, p_expected_disabled boolean,
  p_role text, p_disabled boolean, p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  founder_roles constant text[] := array['founder', 'founder_admin', 'owner'];
  staff_roles constant text[] := array['operator', 'admin_operator', 'va', 'virtual_assistant'];
  actor_role text;
  target auth.users%rowtype;
  target_role text;
  target_disabled boolean;
  audit_id uuid;
begin
  if p_actor is null or p_account is null or p_actor = p_account then
    raise exception 'ACCOUNT_GOVERNANCE_FORBIDDEN' using errcode = '42501';
  end if;
  if p_role is null or p_disabled is null or p_expected_role is null or p_expected_disabled is null
      or coalesce(char_length(trim(p_reason)), 0) not between 1 and 500 then
    raise exception 'INVALID_ACCOUNT_CHANGE';
  end if;

  -- Serialize governance decisions, including changes to disjoint accounts that
  -- could otherwise both pass the founder quorum check.
  perform pg_advisory_xact_lock(188, 1);
  perform 1 from auth.users where id in (p_actor, p_account) order by id for update;

  select trim(u.raw_app_meta_data->>'role') into actor_role
  from auth.users u
  where u.id = p_actor and u.deleted_at is null
    and (u.banned_until is null or u.banned_until <= clock_timestamp())
    and (u.raw_app_meta_data->'disabled') is distinct from 'true'::jsonb;
  if actor_role is null or not (actor_role = any(founder_roles) or actor_role = 'admin') then
    raise exception 'ACCOUNT_GOVERNANCE_FORBIDDEN' using errcode = '42501';
  end if;

  select * into target from auth.users where id = p_account and deleted_at is null;
  if not found then
    raise exception 'ACCOUNT_NOT_FOUND';
  end if;
  target_role := coalesce(trim(target.raw_app_meta_data->>'role'), '');
  target_disabled := (target.raw_app_meta_data->'disabled') is not distinct from 'true'::jsonb;

  if actor_role = 'admin' and (target_role = any(founder_roles) or target_role in ('admin', 'admin_operator')) then
    raise exception 'ACCOUNT_GOVERNANCE_FORBIDDEN' using errcode = '42501';
  end if;
  if p_role <> target_role and (
    not (target_role = any(staff_roles) or target_role = any(founder_roles) or target_role = 'admin')
    or not (p_role = any(staff_roles) or (actor_role = any(founder_roles) and p_role in ('admin', 'founder_admin')))
    or (actor_role = 'admin' and p_role = 'admin_operator')
  ) then
    raise exception 'ACCOUNT_GOVERNANCE_FORBIDDEN' using errcode = '42501';
  end if;

  if target_role = p_role and target_disabled = p_disabled then
    return jsonb_build_object('changed', false);
  end if;
  if target_role <> p_expected_role or target_disabled <> p_expected_disabled then
    raise exception 'ACCOUNT_CHANGED';
  end if;

  if target_role = any(founder_roles) and (p_disabled or not (p_role = any(founder_roles)))
    and not exists (
      select 1 from auth.users u where u.id <> p_account and u.deleted_at is null
        and trim(u.raw_app_meta_data->>'role') = any(founder_roles)
        and (u.raw_app_meta_data->'disabled') is distinct from 'true'::jsonb
        and (u.banned_until is null or u.banned_until <= clock_timestamp())
    ) then
    raise exception 'LAST_FOUNDER';
  end if;

  update auth.users
  set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
       || jsonb_build_object('disabled', p_disabled)
       || case when p_role <> target_role then jsonb_build_object('role', p_role) else '{}'::jsonb end,
      updated_at = clock_timestamp()
  where id = p_account;

  insert into public.sign_in_account_governance_history (
    account_id, actor_id, previous_role, resulting_role, previous_disabled, resulting_disabled, reason
  ) values (
    p_account, p_actor, target_role, p_role, target_disabled, p_disabled, trim(p_reason)
  ) returning id into audit_id;
  return jsonb_build_object('changed', true, 'auditId', audit_id);
end;
$$;

revoke all on function public.review_sign_in_accounts(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.govern_sign_in_account(uuid, uuid, text, boolean, text, boolean, text) from public, anon, authenticated;
grant execute on function public.review_sign_in_accounts(uuid, uuid, uuid) to service_role;
grant execute on function public.govern_sign_in_account(uuid, uuid, text, boolean, text, boolean, text) to service_role;

commit;
