-- API-role exposure hardening for tables from early repository migrations (forward-only).
--
-- A schema-wide sweep of a disposable Supabase stack built from the canonical migrations found
-- 20 public tables reachable with the public anon key: no row level security, or a policy
-- FOR ALL TO public USING (true). Among them identifier_locks (codice fiscale and other locked
-- identifier values), clients, signers, payment_records, terms_acceptances and
-- legacy_client_credits; verified directly (anon GET 200, anon INSERT 201).
-- Most come from 020/031/032, which the hosted project never applied (P12 hosted metadata,
-- 2026-11-09); the tables that do exist on hosted already have RLS and no open policy there.
-- These statements make every install match that, and keep the exposure out of production if
-- those tables are ever created there.
--
-- Every application read/write of these tables uses the service role, which bypasses RLS.
-- Deliberately unchanged: compliance_rules public SELECT (reference data, same on hosted) and
-- the insert-only ux_learning_events telemetry policy used by lib/intelligence/ux-events.ts.

begin;

drop policy if exists "ops_full_access_identifier_locks" on public.identifier_locks;
drop policy if exists "ops_full_access_safety_checks" on public.execution_safety_checks;
drop policy if exists "ops_full_access_final_reviews" on public.final_release_reviews;
drop policy if exists "ops_full_access_credits" on public.legacy_client_credits;
-- Partner messages are written by /api/alliance/messages with the service role only.
drop policy if exists "partner_messages_insert" on public.partner_messages;

do $$
declare
  t text;
begin
  foreach t in array array[
    'apostille_records', 'clients', 'document_approval_events', 'document_identifier_checks',
    'event_ledger', 'execution_records', 'execution_safety_checks', 'final_release_reviews',
    'identifier_confirmation_events', 'identifier_locks', 'legacy_client_credits', 'matter_documents',
    'matters', 'partner_messages', 'payment_records', 'relationship_sources', 'shipment_records',
    'signers', 'terms_acceptances', 'toolbelt_item_definitions'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('revoke all on public.%I from public, anon, authenticated', t);
      execute format('grant all on public.%I to service_role', t);
    end if;
  end loop;
end
$$;

commit;
