-- Alliance operator eligibility capabilities (forward-only, create-if-absent).
--
-- The hosted database has public.evaluate_operator_eligibility(uuid),
-- public.provision_operator_toolbelt(uuid), public.operator_current_availability,
-- public.operator_toolbelt_summary and toolbelt_item_definitions (read-only P12 catalog,
-- docs/production/evidence/P12_HOSTED_METADATA_2026-11-09.json), created out-of-band from
-- scripts/004_alliance_operator_schema.sql. No canonical migration created them, so a fresh
-- install could not evaluate routing eligibility, provision a Tool Belt or read current
-- availability (POST /api/admin/operators/[id]/eligibility failed; dispatch assignment
-- always saw OFFLINE).
--
-- Every object is created only when absent. On the hosted database each guard finds the
-- existing object and changes nothing: definitions, definition hashes and grants are kept.
-- Fresh installs get the same definitions with security-invoker semantics (as hosted),
-- search_path = public, pg_temp (as hosted), and service-role-only access.

begin;

create table if not exists public.toolbelt_item_definitions (
  id              uuid    primary key default gen_random_uuid(),
  tool_name       text    unique not null,
  tool_category   text    not null,
  required        boolean not null default true,
  compliance_gate boolean not null default false,
  sort_order      integer default 0
);

insert into public.toolbelt_item_definitions (tool_name, tool_category, required, compliance_gate, sort_order) values
  ('Remote Online Notarization (RON) Platform', 'Core Execution Tools',      true,  true,  10),
  ('Digital Signature Platform',                'Core Execution Tools',      true,  true,  20),
  ('Identity Verification (KBA/ID Check)',      'Core Execution Tools',      true,  true,  30),
  ('Secure Document Storage & Delivery',        'Core Infrastructure Tools', true,  true,  40),
  ('Payment Processing Integration',            'Core Infrastructure Tools', true,  true,  50),
  ('International Courier API',                 'Core Infrastructure Tools', false, false, 60),
  ('White-Label Client Intake Widget',          'Growth / Ops Tools',        false, false, 70),
  ('CRM / Client Management Integration',       'Growth / Ops Tools',        false, false, 80),
  ('Alliance Portal Access',                    'Milano Internal Systems',   true,  true,  90),
  ('Secure Messaging with Milano Seal',         'Milano Internal Systems',   true,  true,  100)
on conflict (tool_name) do nothing;

do $$
begin
  if to_regclass('public.operator_current_availability') is null then
    execute $v$
      create view public.operator_current_availability as
        select distinct on (operator_id) operator_id, availability, set_by, reason, created_at
        from public.operator_availability_log
        order by operator_id, created_at desc
    $v$;
    execute 'revoke all on public.operator_current_availability from public, anon, authenticated';
    execute 'grant select on public.operator_current_availability to service_role';
  end if;

  if to_regclass('public.operator_toolbelt_summary') is null then
    execute $v$
      create view public.operator_toolbelt_summary as
        select
          operator_id,
          count(*) as total_tools,
          count(*) filter (where status = 'verified') as verified_tools,
          count(*) filter (where required = true) as required_tools,
          count(*) filter (where required = true and status = 'verified') as required_verified,
          case when count(*) = 0 then 0
            else round((count(*) filter (where status = 'verified')::numeric / count(*)) * 100) end as completion_pct,
          case when count(*) filter (where required = true and compliance_gate = true and status <> 'verified') > 0
            then false else true end as compliance_gates_met
        from public.operator_toolbelt_status
        group by operator_id
    $v$;
    execute 'revoke all on public.operator_toolbelt_summary from public, anon, authenticated';
    execute 'grant select on public.operator_toolbelt_summary to service_role';
  end if;

  if to_regprocedure('public.provision_operator_toolbelt(uuid)') is null then
    execute $f$
      create function public.provision_operator_toolbelt(p_operator_id uuid)
      returns void
      language plpgsql
      set search_path = public, pg_temp
      as $body$
      begin
        insert into public.operator_toolbelt_status (operator_id, tool_name, tool_category, required, compliance_gate)
        select p_operator_id, tool_name, tool_category, required, compliance_gate
        from public.toolbelt_item_definitions
        on conflict (operator_id, tool_name) do nothing;
      end;
      $body$
    $f$;
    execute 'revoke all on function public.provision_operator_toolbelt(uuid) from public, anon, authenticated';
    execute 'grant execute on function public.provision_operator_toolbelt(uuid) to service_role';
  end if;

  if to_regprocedure('public.evaluate_operator_eligibility(uuid)') is null then
    execute $f$
      create function public.evaluate_operator_eligibility(p_operator_id uuid)
      returns boolean
      language plpgsql
      set search_path = public, pg_temp
      as $body$
      declare
        v_profile      public.operator_profiles%rowtype;
        v_compliance   public.operator_compliance_status%rowtype;
        v_toolbelt_pct integer := 0;
        v_availability text := 'OFFLINE';
        v_blockers     text[] := array[]::text[];
        v_eligible     boolean;
      begin
        select * into v_profile from public.operator_profiles where id = p_operator_id;
        if not found then raise exception 'Operator % not found', p_operator_id; end if;
        select * into v_compliance from public.operator_compliance_status where operator_id = p_operator_id;
        select completion_pct into v_toolbelt_pct from public.operator_toolbelt_summary where operator_id = p_operator_id;
        select availability into v_availability from public.operator_current_availability where operator_id = p_operator_id;

        if v_profile.onboarding_status is distinct from 'approved' then
          v_blockers := array_append(v_blockers, 'Onboarding not complete'); end if;
        if not coalesce(v_profile.identity_verified, false) then
          v_blockers := array_append(v_blockers, 'Identity not verified'); end if;
        if not coalesce(v_compliance.compliance_ready, false) then
          v_blockers := array_append(v_blockers, 'Compliance review incomplete'); end if;
        if coalesce(v_toolbelt_pct, 0) < 80 then
          v_blockers := array_append(v_blockers, format('Tool Belt at %s%% — 80%% required', coalesce(v_toolbelt_pct, 0))); end if;
        if v_profile.state is null or trim(v_profile.state) = '' then
          v_blockers := array_append(v_blockers, 'Territory / state not defined'); end if;
        if not coalesce(v_profile.admin_approved, false) then
          v_blockers := array_append(v_blockers, 'Admin approval pending'); end if;
        if coalesce(v_availability, 'OFFLINE') not in ('AVAILABLE', 'AFTER_HOURS', 'RUSH_ONLY') then
          v_blockers := array_append(v_blockers, format('Availability state: %s', coalesce(v_availability, 'OFFLINE'))); end if;

        v_eligible := coalesce(array_length(v_blockers, 1), 0) = 0;
        insert into public.operator_routing_eligibility (operator_id, eligible, toolbelt_score, blockers, last_evaluated_at, updated_at)
        values (p_operator_id, v_eligible, coalesce(v_toolbelt_pct, 0), v_blockers, now(), now())
        on conflict (operator_id) do update
          set eligible = excluded.eligible, toolbelt_score = excluded.toolbelt_score, blockers = excluded.blockers,
              last_evaluated_at = excluded.last_evaluated_at, updated_at = excluded.updated_at;
        return v_eligible;
      end;
      $body$
    $f$;
    execute 'revoke all on function public.evaluate_operator_eligibility(uuid) from public, anon, authenticated';
    execute 'grant execute on function public.evaluate_operator_eligibility(uuid) to service_role';
  end if;
end
$$;

commit;
