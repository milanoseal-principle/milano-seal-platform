# Phase V — independent review packet (migrations 186–188, protected paths, intake)

Status: **INDEPENDENT REVIEW PENDING.** Prepared by the change author (Claude Code). Nothing here is
approved. `scripts/validate-final-branch-salvage-audit.mjs` and the `api:/api/intake` access review
stay fail-closed until a reviewer records a decision. Evidence candidate: see the matrix's latest
exact-SHA section.

## What the reviewer is asked to decide

1. Whether migrations 186–188 may join the salvage validator's approved additive list (one entry
   per file, named by the reviewer), and in what order they may be applied to the hosted project.
2. Whether `app/api/dashboard/custody/[matterId]/route.ts` (protected path) may change as shown.
3. Whether the intake access review may be rebound (see `INTAKE_ACCESS_REVIEW_REBIND_EVIDENCE.md`;
   `app/api/intake/core.ts` is still `8d9b88a4ffc091668a076fa83b588f95ac64a4ffbe52caa6f858676559efa6eb`, so that package is current).

## Migrations

| # | File | SHA-256 | Objects | Grants |
|---|---|---|---|---|
| 186 | `20261201130000_document_version_rejection.sql` | `b368190cb93e77eff041ef08457411f123e23ee2dde1a7695ce5a4b24186ffa8` | `reject_document_version(uuid,uuid,text,text)` — operator actor via `governance_require_actor(p_actor,false)`; pending versions only; bound to the expected SHA-256; reason ≥ 10 chars; `SECURITY_DOCUMENT_VERSION_REJECTED` audit event | EXECUTE `service_role` only; revoked from `public`, `anon`, `authenticated` |
| 187 | `20261201140000_alliance_assignment_coverage_authority.sql` | `ae591b3b3b9cfb3dcc70e34392637144718b653e8e077aafaf8761c0799e8855` | `us_state_code(text)`, `alliance_assignment_coverage_blockers(operator_profiles,jsonb,timestamptz)`; replaces `assign_dispatch_request(uuid,uuid,text)` body: locks the operator profile and Matter (`FOR SHARE`) and refuses `OPERATOR_COVERAGE_REQUIRED:<standing,territory,commission>` | EXECUTE `service_role` only on all three |
| 188 | `20261201150000_account_governance.sql` (#606) | `4b05386d146be4bdd489948a125d36e030ed05fbbaeb8eee8906bc26e91a5706` | `sign_in_account_governance_history` (RLS on, no role grants); `review_sign_in_accounts(uuid,uuid,uuid)`; `govern_sign_in_account(uuid,uuid,text,boolean,text,boolean,text)` — actor re-read under lock, expected prior state (stale form refused), founder-only for founder/admin targets, last-founder protection, **updates `auth.users.raw_app_meta_data`** | EXECUTE `service_role` only |

All three are additive (no historical migration bytes change; all 41 pinned hashes, including the 11
protected ones, match). Hosted compatibility question for 188: the function owner must be able to
`UPDATE auth.users` on the hosted project. The disposable Supabase grants this to `postgres`; the
hosted grant must be confirmed read-only with:

```sql
select has_table_privilege(p.proowner::regrole::text, 'auth.users', 'UPDATE') as owner_can_update_auth_users
from pg_proc p where p.oid = 'public.govern_sign_in_account(uuid,uuid,text,boolean,text,boolean,text)'::regprocedure;
```

(Run only after 188 exists on the target; before that, check the intended owner role with
`select has_table_privilege('postgres','auth.users','UPDATE');`.)

## Behavioral evidence (disposable, exact SHA in the matrix)

- 186: professional submit → operator hash-bound reject → own correction with lineage → founder approve; wrong hash 409; professional cannot review.
- 187: direct reassignment previously bypassed coverage and is now refused by the database; P23 real PostgreSQL: duplicate ×10 → one assignment; uncommitted suspension blocks a concurrent assignment that is refused after commit; in-flight assignment serializes a commission expiry.
- 188: rendered desktop/mobile governance; stale session loses access; stale form refused; retry idempotent; P23 mutual founder demotion leaves one founder.

## Protected paths changed since `8c18c18a`

| Path | Change |
|---|---|
| `app/api/dashboard/custody/[matterId]/route.ts` | adds operator `action: 'reject'` (calls 186) beside founder `approve`; accepts the `translation` stage |
| the three migrations above | as listed |

## Not in scope of this packet

Hosted migration-history reconciliation (Supabase Preview reports remote versions missing locally),
production application order (see `PHASE_V_RELEASE_AUTHORITY_PACKAGE.md`), and policy decisions
(`PHASE_V_POLICY_DECISIONS.md`).
