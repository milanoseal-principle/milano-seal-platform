begin;

-- Preserve byte-equivalent SHA-256 custody hashing without relying on the
-- schema hosting pgcrypto. The existing service-only grants are retained.
create or replace function public.record_courier_delivery_transition(
  p_matter_id uuid,
  p_updates jsonb,
  p_event text,
  p_status text,
  p_notes text,
  p_metadata jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_previous_hash text;
  v_hash text;
  v_ledger_id uuid;
  v_created_at timestamptz := now();
begin
  perform 1 from public.deals where id = p_matter_id for update;
  if not found then raise exception using errcode = 'P0002', message = 'MATTER_NOT_FOUND'; end if;

  -- Courier evidence may update delivery fields only. Final Matter close remains a governed operator transition.
  update public.deals
  set delivery_status = p_updates ->> 'delivery_status',
      delivery_eta = case when p_updates ? 'delivery_eta' then (p_updates ->> 'delivery_eta')::timestamptz else delivery_eta end,
      delivery_timestamp = case when p_updates ? 'delivery_timestamp' then (p_updates ->> 'delivery_timestamp')::timestamptz else delivery_timestamp end,
      updated_at = coalesce((p_updates ->> 'updated_at')::timestamptz, now())
  where id = p_matter_id;

  select hash into v_previous_hash
  from public.custody_ledger
  where deal_id = p_matter_id and hash is not null
  order by created_at desc limit 1;
  v_previous_hash := coalesce(v_previous_hash, 'GENESIS');
  v_hash := encode(sha256(convert_to(concat_ws('|', p_matter_id::text, p_event, 'courier', p_status,
    coalesce(p_notes, ''), coalesce(p_metadata, '{}'::jsonb)::text, v_previous_hash, v_created_at::text), 'UTF8')), 'hex');

  insert into public.custody_ledger (
    deal_id, event, actor_type, location, method, status, notes, metadata,
    prev_hash, hash, created_at
  ) values (
    p_matter_id, p_event, 'courier', null, 'shipment', p_status, p_notes,
    coalesce(p_metadata, '{}'::jsonb), v_previous_hash, v_hash, v_created_at
  ) returning id into v_ledger_id;
  return v_ledger_id;
end;
$$;

commit;
