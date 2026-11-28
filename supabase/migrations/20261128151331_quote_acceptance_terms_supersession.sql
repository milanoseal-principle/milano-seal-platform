begin;

-- Keep historical acceptance evidence and permit explicit acceptance of new terms.
create or replace function public.accept_client_quote_offer(p_matter_id uuid, p_actor_id uuid, p_offer jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  offer jsonb;
  receipt public.matter_evidence_ledger;
  operation text;
  legacy_operation text;
begin
  offer := public.read_client_quote_offer(p_matter_id, p_actor_id);
  if offer is distinct from p_offer then
    raise exception 'CLIENT_QUOTE_CHANGED' using errcode = '22023';
  end if;
  legacy_operation := 'client-quote-accepted:' || p_matter_id::text || ':' || (offer->>'quote_id');
  operation := legacy_operation || ':' || (offer->>'terms_id');

  select * into receipt from public.matter_evidence_ledger where provider_event_id = operation;
  if not found then
    -- The original key remains authoritative for the terms it captured.
    select * into receipt from public.matter_evidence_ledger
    where provider_event_id = legacy_operation and new_value->>'terms_id' = offer->>'terms_id';
  end if;
  if found then
    if receipt.event_type is distinct from 'canonical_quote_accepted'
      or receipt.actor_type is distinct from 'client'
      or receipt.matter_id is distinct from p_matter_id or receipt.actor_id is distinct from p_actor_id
      or receipt.source is distinct from 'client_quote_acceptance' or receipt.new_value is distinct from offer then
      raise exception 'CLIENT_QUOTE_ACCEPTANCE_CONFLICT' using errcode = '22023';
    end if;
  else
    insert into public.matter_evidence_ledger(
      matter_id, event_type, domain, actor_type, actor_id, source, provider_event_id, new_value, occurred_at
    ) values (
      p_matter_id, 'canonical_quote_accepted', 'pricing', 'client', p_actor_id,
      'client_quote_acceptance', operation, offer, clock_timestamp()
    ) returning * into receipt;
  end if;

  return jsonb_build_object('acceptance_id', receipt.id, 'accepted_at', receipt.occurred_at, 'offer', offer);
end;
$$;

commit;
