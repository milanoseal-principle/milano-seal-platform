-- Align the canonical deals schema with hosted timestamp columns (forward-only, additive).
--
-- The hosted metadata snapshot (docs/production/evidence/P12_HOSTED_METADATA_2026-11-09.json)
-- has deals.execution_at, deals.execution_date and deals.delivery_at (timestamptz, nullable,
-- no default), and application code writes them (BlueNotary webhook execution start,
-- /api/admin/move, the execute route), but no canonical migration created them. On a fresh
-- install every BlueNotary session_started event therefore failed to move a scheduled Matter
-- into execution (found by signed-in RON acceptance). Each statement is a no-op on hosted.

begin;

alter table public.deals
  add column if not exists execution_at timestamptz,
  add column if not exists execution_date timestamptz,
  add column if not exists delivery_at timestamptz;

commit;
