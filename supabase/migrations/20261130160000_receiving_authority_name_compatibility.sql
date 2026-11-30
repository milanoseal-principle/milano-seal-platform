-- Receiving-authority name compatibility (forward-only, guarded).
--
-- 021 created receiving_authorities.name NOT NULL. 053 added authority_name, which the
-- dashboard API writes, and backfilled it from name, but nothing populated name on new rows:
-- POST /api/dashboard/receiving-authorities therefore failed with a NOT NULL violation
-- (found by disposable acceptance; the hosted metadata snapshot of 2026-11-09 also shows
-- name NOT NULL). Both columns are kept and mirrored on write, so readers of either column
-- see the same value. The NOT NULL constraint is preserved: a row with neither name is still
-- refused.

begin;

create or replace function public.mirror_receiving_authority_name()
returns trigger language plpgsql set search_path = '' as $$
begin
  if nullif(btrim(coalesce(new.authority_name, '')), '') is null then
    new.authority_name := new.name;
  elsif nullif(btrim(coalesce(new.name, '')), '') is null
     or (tg_op = 'UPDATE' and new.authority_name is distinct from old.authority_name and new.name is not distinct from old.name) then
    new.name := new.authority_name;
  end if;
  return new;
end
$$;
revoke all on function public.mirror_receiving_authority_name() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'receiving_authorities' and column_name = 'name')
     and exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'receiving_authorities' and column_name = 'authority_name') then
    execute 'drop trigger if exists receiving_authorities_mirror_name on public.receiving_authorities';
    execute 'create trigger receiving_authorities_mirror_name before insert or update on public.receiving_authorities
             for each row execute function public.mirror_receiving_authority_name()';
    update public.receiving_authorities set authority_name = name
      where nullif(btrim(coalesce(authority_name, '')), '') is null and name is not null;
  end if;
end
$$;

commit;
