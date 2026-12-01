-- Shipment-leg custody hashing without pgcrypto's schema (forward-only).
--
-- append_shipment_leg_custody (086) hashes with pgcrypto digest() under search_path = public.
-- Supabase installs pgcrypto in the extensions schema, so every governed shipment-leg custody
-- append failed with "function digest(text, unknown) does not exist": label persistence,
-- dispatch and leg tracking all call it (found by the signed-in Italy journey: a purchased
-- label could not be recorded and the leg was left for reconciliation). 20261129161000 fixed
-- the same defect in record_courier_delivery_transition; this applies the identical,
-- byte-equivalent built-in SHA-256 (UTF-8 text) here. Signature, grants and behavior unchanged.

begin;

create or replace function public.append_shipment_leg_custody(
  p_matter_id uuid,
  p_event text,
  p_actor_type text,
  p_status text,
  p_notes text,
  p_metadata jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_previous_hash text;
  v_hash text;
  v_ledger_id uuid;
  v_created_at timestamptz := clock_timestamp();
begin
  select hash into v_previous_hash
  from public.custody_ledger
  where deal_id = p_matter_id and hash is not null
  order by created_at desc limit 1;
  v_previous_hash := coalesce(v_previous_hash, 'GENESIS');
  v_hash := encode(pg_catalog.sha256(convert_to(concat_ws('|', p_matter_id::text, p_event, p_actor_type, p_status,
    coalesce(p_notes, ''), coalesce(p_metadata, '{}'::jsonb)::text, v_previous_hash, v_created_at::text), 'UTF8')), 'hex');
  insert into public.custody_ledger (
    deal_id, event, actor_type, location, method, status, notes, metadata, prev_hash, hash, created_at
  ) values (
    p_matter_id, p_event, p_actor_type, null, 'shipment_leg', p_status, p_notes,
    coalesce(p_metadata, '{}'::jsonb), v_previous_hash, v_hash, v_created_at
  ) returning id into v_ledger_id;
  return v_ledger_id;
end;
$$;

revoke all on function public.append_shipment_leg_custody(uuid, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.append_shipment_leg_custody(uuid, text, text, text, text, jsonb) to service_role;

commit;
