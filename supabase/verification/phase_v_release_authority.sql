-- Read-only catalog verification. Never invoke application RPCs.
-- A catalog match is not behavioral certification.
with expected(signature, service_expected, definer_expected, purpose) as (
  values
    ('public.persist_review_intake_receipt(text,text,jsonb,jsonb)', true, true, 'required_rpc'),
    ('public.claim_fenced_review_intake(text,text,uuid)', true, true, 'required_rpc'),
    ('public.persist_fenced_review_intake(text,text,uuid,jsonb,jsonb)', true, true, 'required_rpc'),
    ('public.complete_fenced_review_intake(text,text,uuid,integer,jsonb)', true, true, 'required_rpc'),
    ('public.issue_final_balance_instruction(uuid,uuid,numeric,text,text,text,text)', true, true, 'required_rpc'),
    ('public.confirm_wise_final_balance_from_provider_notification(uuid,text,text,numeric,numeric,numeric,text,timestamptz,text,text)', true, true, 'required_rpc'),
    ('public.invalidate_wise_final_balance(uuid,text,text,text,text,text,numeric,timestamptz,text,uuid)', true, true, 'required_rpc'),
    ('public.accepted_final_balance_due(public.deals)', false, false, 'internal_helper'),
    ('public.persist_review_intake_receipt_unleased(text,text,jsonb,jsonb)', false, true, 'internal_helper'),
    ('public.consume_review_intake_lease(text,text,uuid)', false, false, 'internal_helper'),
    ('public.lookup_intake_submission(text,text)', true, true, 'existing_dependency'),
    ('public.complete_intake_submission(text,text,integer,jsonb,text)', true, true, 'existing_dependency')
), resolved as (
  select expected.*, to_regprocedure(signature) as procedure_oid from expected
), facts as (
  select r.signature, r.purpose, r.service_expected, r.definer_expected,
    p.oid is not null as present,
    p.prosecdef as security_definer,
    case when p.oid is not null then exists (
      select 1 from unnest(p.proconfig) as setting(value)
      where setting.value in ('search_path=""','search_path=')
    ) end as empty_search_path,
    case when p.oid is not null then has_function_privilege('service_role',p.oid,'EXECUTE') end as service_execute,
    case when p.oid is not null then has_function_privilege('anon',p.oid,'EXECUTE') end as anon_execute,
    case when p.oid is not null then has_function_privilege('authenticated',p.oid,'EXECUTE') end as authenticated_execute,
    case when p.oid is not null then exists (
      select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      where a.grantee=0 and a.privilege_type='EXECUTE'
    ) end as public_execute,
    case when p.oid is not null then md5(pg_get_functiondef(p.oid)) end as definition_hash
  from resolved r left join pg_proc p on p.oid=r.procedure_oid
)
select *, case
    when not present then 'MISSING'
    when security_definer is distinct from definer_expected
      or empty_search_path is distinct from true
      or service_execute is distinct from service_expected
      or anon_execute is distinct from false
      or authenticated_execute is distinct from false
      or public_execute is distinct from false then 'REVIEW'
    else 'CATALOG_CAPABILITY_PRESENT'
  end as status, now() as observed_at
from facts order by signature;
