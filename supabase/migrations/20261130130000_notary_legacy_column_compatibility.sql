-- Notary legacy column compatibility (forward-only, guarded).
--
-- 036 created notary_applications and notary_credentials with state_of_commission NOT NULL.
-- 059 introduced the canonical state_commissioned (backfilled, NOT NULL), and the application
-- writes only state_commissioned. On a fresh install the legacy NOT NULL column therefore
-- rejected every public notary application (POST /api/notary/apply -> 503), found by
-- disposable acceptance. The hosted database never had state_of_commission (P12 catalog), so
-- every statement below is a no-op there.
--
-- The legacy column is kept (no data loss) and mirrored from the canonical column on write,
-- so readers of either column see the same value.

begin;

do $$
declare
  t text;
begin
  foreach t in array array['notary_applications', 'notary_credentials'] loop
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = t and column_name = 'state_of_commission'
    ) and exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = t and column_name = 'state_commissioned'
    ) then
      execute $f$
        create or replace function public.mirror_notary_state_of_commission()
        returns trigger language plpgsql set search_path = '' as $body$
        begin
          new.state_of_commission := new.state_commissioned;
          return new;
        end
        $body$
      $f$;
      execute 'revoke all on function public.mirror_notary_state_of_commission() from public, anon, authenticated';
      execute format('alter table public.%I alter column state_of_commission drop not null', t);
      execute format('update public.%I set state_of_commission = state_commissioned where state_of_commission is null', t);
      execute format('drop trigger if exists %I on public.%I', t || '_mirror_state_of_commission', t);
      execute format(
        'create trigger %I before insert or update of state_commissioned on public.%I '
        || 'for each row execute function public.mirror_notary_state_of_commission()',
        t || '_mirror_state_of_commission', t);
    end if;
  end loop;
end
$$;

commit;
