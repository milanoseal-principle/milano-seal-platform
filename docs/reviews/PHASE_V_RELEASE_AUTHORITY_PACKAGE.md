# Phase V — final balance and fenced intake release package

STAGED ONLY. NOT AUTHORIZED FOR HOSTED APPLICATION.

Checkpoint: `03de4bc7afc7d7735fc23d35f76125f7177239a4`. Target: `ehqdzfopsrbwewtddiwq`.
Read-only observation: 2026-12-01 08:54:31.203151+00. 7/7 required RPC signatures missing.
No hosted DDL or application RPC was executed.

## Canonical migration dependency map

| File | SHA-256 (existing inventory pin; recheck actual bytes before rehearsal) |
|---|---|
| `20261127225503_persist_review_intake_receipt.sql` | `0b25bf3a852492fd1025779da98757f5e295850ff9a0fb6d6add835459d0efe1` |
| `20261128044258_fence_abandoned_review_intake.sql` | `a629d5a92223983822b6a9849d6c23970d6ad262621b81659d5a7c11fb96f70e` |
| `20261129160000_atomic_final_balance_authority.sql` | `81b83354fd6530582f01be2957468dbd43ae6b423c849c1b936b12e5c2512a4e` |
| `20261129215005_wise_final_balance_invalidation.sql` | `4bc43027a7bd6a12eaeef6d82d94d8016f788a7d0ad5eabe6988f10e24254667` |
| `20261129224146_accepted_automatic_policy_final_balance.sql` | `ee5abc8bb93729bb1f066c9e018601f4656bf27ef66badce4db5a7fbdade94cf` |

Keep the intake pair ordered: atomic receipt writer, then lease fencing and private helper rename. Plain CREATE and ALTER statements cannot be blindly retried on partially migrated schemas.

Keep the financial trio ordered: issuance/settlement, then invalidation/replay hardening, then the accepted automatic-policy due evaluator. The first migration alone is not the final canonical behavior.

Reconcile the existing intake idempotency authority, deals and referral columns, lease columns and lease constraint. For financial authority, reconcile deals, payments, immutable evidence ledger, provider evidence, reconciliation exceptions, Auth actor authority and the five intervening quote/retainer migrations (inventory rows 162–166) before determining actual application order. Do not activate automatic quote policy. Exact history mismatch alone is not a deployment list. Use the existing P12/B01 comparison; preserve hosted-only authority helpers.

## Exact-signature read-only verification

Run [phase_v_release_authority.sql](../../supabase/verification/phase_v_release_authority.sql) against the intended project. It checks effective privileges, PUBLIC ACL, SECURITY DEFINER, empty search path, and returns definition hashes. Compare definition hashes with a final disposable canonical replay; catalog capability is not behavioral equivalence. MISSING or REVIEW blocks readiness.

| Signature | Observed status |
|---|---|
| `public.accepted_final_balance_due(public.deals)` | MISSING |
| `public.claim_fenced_review_intake(text,text,uuid)` | MISSING |
| `public.complete_fenced_review_intake(text,text,uuid,integer,jsonb)` | MISSING |
| `public.complete_intake_submission(text,text,integer,jsonb,text)` | CATALOG_CAPABILITY_PRESENT |
| `public.confirm_wise_final_balance_from_provider_notification(uuid,text,text,numeric,numeric,numeric,text,timestamptz,text,text)` | MISSING |
| `public.consume_review_intake_lease(text,text,uuid)` | MISSING |
| `public.invalidate_wise_final_balance(uuid,text,text,text,text,text,numeric,timestamptz,text,uuid)` | MISSING |
| `public.issue_final_balance_instruction(uuid,uuid,numeric,text,text,text,text)` | MISSING |
| `public.lookup_intake_submission(text,text)` | CATALOG_CAPABILITY_PRESENT |
| `public.persist_fenced_review_intake(text,text,uuid,jsonb,jsonb)` | MISSING |
| `public.persist_review_intake_receipt_unleased(text,text,jsonb,jsonb)` | MISSING |
| `public.persist_review_intake_receipt(text,text,jsonb,jsonb)` | MISSING |

## Release sequence (not executed)

1. Verify exact candidate, actual target, protected hashes and recoverable backup.
2. Reconcile every required migration and prerequisite against a fresh hosted catalog; obtain independent review of exact bytes and order. Resolve partial/drifted objects with reviewed forward-only changes. Never reset production.
3. Rehearse the approved sequence against a disposable hosted-baseline schema with noncustomer fixtures. Prove lease expiry/reclaim, stale worker denial, atomic rollback, replay and exactly-once intake; quote/settlement mismatch denial, unauthorized actor, duplicate resource, invalidation replay and post-release historical preservation. Run P20/P23, fresh replay, upgrade-path and signed-in acceptance.
4. Obtain separate owner approval of exact SQL, target, order, lock/timeout plan and recovery before any hosted migration. No money movement, provider request, live policy activation or checkout authorization.
5. Re-run catalog, definition/grant comparison, production preflight and release verification. Deployment remains separately gated.
6. On withdrawal, preserve all financial/intake evidence and use a reviewed forward-only correction. Do not drop history or undo verified settlement.

Other Phase V drift, backup recoverability, independent intake re-attestation, commercial and jurisdiction policy decisions and Tiffany's Wise settlement remain unresolved. This is not a complete migration application manifest. Production NO-GO.
