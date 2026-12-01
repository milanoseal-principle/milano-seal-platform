-- Alliance assignment coverage at the database authority boundary (forward-only).
--
-- Coverage (licensed territory includes the Matter's execution state), standing (approved) and
-- notarial commission currency were enforced only in /api/dispatch/assign. /api/dispatch/reassign
-- calls the same assign_dispatch_request() RPC without that check, so a reassignment could place
-- a Matter with a partner outside its territory or with an expired commission, and the route-level
-- check could race a concurrent suspension or commission change.
--
-- assign_dispatch_request() now locks the operator profile and the Matter and refuses with
-- OPERATOR_COVERAGE_REQUIRED:<blockers> using the same rules as lib/alliance/assignmentCoverage.ts.
-- Nothing is inferred: an unresolved execution jurisdiction or an unrecorded commission refuses.

begin;

create or replace function public.us_state_code(p_value text)
returns text language sql immutable set search_path = '' as $$
  with states(code, name) as (values
    ('AL','alabama'), ('AK','alaska'), ('AZ','arizona'), ('AR','arkansas'), ('CA','california'), ('CO','colorado'),
    ('CT','connecticut'), ('DE','delaware'), ('DC','district of columbia'), ('FL','florida'), ('GA','georgia'), ('HI','hawaii'),
    ('ID','idaho'), ('IL','illinois'), ('IN','indiana'), ('IA','iowa'), ('KS','kansas'), ('KY','kentucky'),
    ('LA','louisiana'), ('ME','maine'), ('MD','maryland'), ('MA','massachusetts'), ('MI','michigan'), ('MN','minnesota'),
    ('MS','mississippi'), ('MO','missouri'), ('MT','montana'), ('NE','nebraska'), ('NV','nevada'), ('NH','new hampshire'),
    ('NJ','new jersey'), ('NM','new mexico'), ('NY','new york'), ('NC','north carolina'), ('ND','north dakota'), ('OH','ohio'),
    ('OK','oklahoma'), ('OR','oregon'), ('PA','pennsylvania'), ('RI','rhode island'), ('SC','south carolina'), ('SD','south dakota'),
    ('TN','tennessee'), ('TX','texas'), ('UT','utah'), ('VT','vermont'), ('VA','virginia'), ('WA','washington'),
    ('WV','west virginia'), ('WI','wisconsin'), ('WY','wyoming')),
  raw as (select btrim(coalesce(p_value, '')) v),
  candidates(ord, v) as (
    select 1, v from raw
    union all select 2, regexp_replace(v, '^US-', '', 'i') from raw
    union all select 3, btrim(regexp_replace(v, '^.*,', '')) from raw)
  select s.code from candidates c join states s
    on s.code = upper(c.v) or s.name = lower(regexp_replace(c.v, '\s+', ' ', 'g'))
  where c.v <> '' order by c.ord limit 1
$$;

create or replace function public.alliance_assignment_coverage_blockers(p_profile public.operator_profiles, p_truth jsonb, p_now timestamptz)
returns text[] language plpgsql stable set search_path = '' as $$
declare
  truth jsonb := coalesce(p_truth, '{}'::jsonb);
  exec_state text := coalesce(public.us_state_code(truth->>'notary_jurisdiction'), public.us_state_code(truth->>'execution_location'),
                              public.us_state_code(truth->>'signer_location'));
  covered text[];
  blockers text[] := '{}';
begin
  select coalesce(array_agg(code), '{}') into covered
    from (select public.us_state_code(s) code from unnest(array_prepend(p_profile.state, coalesce(p_profile.secondary_states, '{}'::text[]))) s) x
   where code is not null;
  if p_profile.onboarding_status is distinct from 'approved' then blockers := array_append(blockers, 'PARTNER_NOT_IN_GOOD_STANDING'); end if;
  if exec_state is null then blockers := array_append(blockers, 'EXECUTION_JURISDICTION_UNRESOLVED');
  elsif not exec_state = any(covered) then blockers := array_append(blockers, 'OUTSIDE_OPERATOR_COVERAGE'); end if;
  if truth->>'notarization_requirement' = 'required' then
    if p_profile.notary_commission_expires is null then blockers := array_append(blockers, 'COMMISSION_EXPIRATION_UNVERIFIED');
    elsif p_profile.notary_commission_expires <= p_now then blockers := array_append(blockers, 'COMMISSION_EXPIRED'); end if;
  end if;
  return blockers;
end $$;

revoke all on function public.us_state_code(text) from public, anon, authenticated;
revoke all on function public.alliance_assignment_coverage_blockers(public.operator_profiles, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.us_state_code(text) to service_role;
grant execute on function public.alliance_assignment_coverage_blockers(public.operator_profiles, jsonb, timestamptz) to service_role;

create or replace function public.assign_dispatch_request(
  p_dispatch_id uuid,
  p_operator_id uuid,
  p_assigned_by text
)
returns public.dispatch_requests
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_dispatch public.dispatch_requests;
  v_assignment public.operator_assignments;
  v_key text;
  v_profile public.operator_profiles;
  v_deal public.deals;
  v_blockers text[];
begin
  select * into v_dispatch
  from public.dispatch_requests
  where id = p_dispatch_id
  for update;

  if not found then raise exception 'DISPATCH_NOT_FOUND'; end if;
  if v_dispatch.status not in ('requested','declined','reassigned','escalated','offered') then
    raise exception 'DISPATCH_STATE_CONFLICT';
  end if;

  -- Coverage, standing and commission currency at the authority boundary. The profile and Matter
  -- rows are locked so a concurrent suspension, territory or commission change serializes with
  -- this assignment instead of racing the route-level check.
  select * into v_profile from public.operator_profiles where id = p_operator_id for share;
  if not found then raise exception 'OPERATOR_NOT_FOUND'; end if;
  select * into v_deal from public.deals where id = v_dispatch.matter_id for share;
  if not found then raise exception 'MATTER_NOT_FOUND'; end if;
  v_blockers := public.alliance_assignment_coverage_blockers(v_profile, v_deal.execution_truth, now());
  if cardinality(v_blockers) > 0 then
    raise exception 'OPERATOR_COVERAGE_REQUIRED:%', array_to_string(v_blockers, ',');
  end if;

  if v_dispatch.assignment_id is not null and v_dispatch.assigned_operator_id = p_operator_id and v_dispatch.status = 'offered' then
    return v_dispatch;
  end if;

  if v_dispatch.assignment_id is not null then
    update public.operator_assignments
    set assignment_status = 'reassigned', updated_at = now()
    where id = v_dispatch.assignment_id
      and assignment_status in ('offered','accepted','in_progress');
  end if;

  v_key := 'dispatch:' || p_dispatch_id::text || ':operator:' || p_operator_id::text;

  insert into public.operator_assignments(
    operator_id, deal_id, assigned_by, assignment_status,
    dispatch_confirmed, idempotency_key
  ) values (
    p_operator_id, v_dispatch.matter_id, coalesce(nullif(trim(p_assigned_by),''),'system'),
    'offered', false, v_key
  )
  on conflict (idempotency_key) do update
    set updated_at = now()
  returning * into v_assignment;

  update public.dispatch_requests
  set status = 'offered',
      assigned_operator_id = p_operator_id,
      assignment_id = v_assignment.id,
      offered_at = now(),
      updated_at = now()
  where id = p_dispatch_id
  returning * into v_dispatch;

  insert into public.matter_events(matter_id, event_type, actor, client_visible, metadata)
  values (
    v_dispatch.matter_id,
    'DISPATCH_ASSIGNED',
    coalesce(nullif(trim(p_assigned_by),''),'system'),
    false,
    jsonb_build_object(
      'dispatch_request_id', v_dispatch.id,
      'assignment_id', v_assignment.id,
      'operator_id', p_operator_id
    )
  );

  return v_dispatch;
end;
$$;

revoke all on function public.assign_dispatch_request(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.assign_dispatch_request(uuid,uuid,text) to service_role;

commit;
