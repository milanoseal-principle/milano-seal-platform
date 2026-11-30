-- Canonical client-safe documents view (forward-only, guarded).
--
-- lib/vault.ts reads public.client_safe_documents_view for the client document list
-- (GET /api/portal/me/documents). The view exists on hosted (P12 hosted metadata, six columns)
-- but was created out of band from scripts/005_portal_safe_views.sql and never by a migration,
-- so on a fresh install every client document list failed with 500 (found by signed-in RON
-- acceptance). The view is created with exactly the hosted columns when absent; an existing
-- hosted view is left as it is.
--
-- Hosted metadata also lists SELECT for anon and authenticated on this view. A plain view runs
-- with its owner's rights, so those grants could expose every Matter's document labels through
-- the public API. The application reads it only with the service role, so both are revoked.

begin;

do $$
begin
  if to_regclass('public.client_safe_documents_view') is null then
    execute $view$
      create view public.client_safe_documents_view as
      select
        f.id as document_id,
        f.deal_id as matter_id,
        coalesce(f.name, f.filename, 'Document') as document_label,
        f.created_at as uploaded_at,
        case
          when d.status in ('completed', 'shipped', 'delivered') then 'released'
          when d.payment_status = 'paid' then 'processing'
          else 'pending'
        end as verification_status,
        false as is_internal_only
      from public.files f
      join public.deals d on d.id = f.deal_id
      where coalesce(f.is_internal, false) = false
    $view$;
  end if;
end
$$;

revoke all on public.client_safe_documents_view from public, anon, authenticated;
grant select on public.client_safe_documents_view to service_role;

commit;
