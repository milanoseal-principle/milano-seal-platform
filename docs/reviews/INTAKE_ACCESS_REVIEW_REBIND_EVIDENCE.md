# Intake access review — rebind evidence package

Status: **INDEPENDENT REVIEW PENDING.** This package was prepared by the
change author (Claude Code). It does not approve anything. The
`api:/api/intake` entry in `lib/routes/routeAccessReviews.json` has been left
unchanged on purpose, so the route stays fail-closed (`access: UNKNOWN`,
`routeInventoryCertification` failing) until a reviewer rebinds it.

## What the reviewer is asked to decide

Whether the change to `app/api/intake/core.ts` since the reviewed version
changes the route's access posture. If it does not, update the hash for
`app/api/intake/core.ts` in the `api:/api/intake` review, set `reviewedBy` /
`reviewedAt` to the reviewer, then run:

```bash
node scripts/generate-route-map.mjs
```

```bash
node --import tsx --test tests/unit/routeInventoryCertification.test.ts
```

## Hashes

| Version | Commit | SHA-256 of `app/api/intake/core.ts` |
|---|---|---|
| Reviewed (bound in `routeAccessReviews.json`) | `origin/main` `aa84d27f` | `6eaaf3f706c4acd4fc34dca9bc35ce1c14038a547ef2f6b4507d25b719d8fc8a` |
| PR #594 only | `7e5f08da` | `4cddeee21dad3f55ab34de0addb08931256a94a94400fc40835811d56fd9e643` |
| Current candidate (PR #595 branch) | `a4a323df` through `da982769` (file unchanged since `a4a323df`) | `8d9b88a4ffc091668a076fa83b588f95ac64a4ffbe52caa6f858676559efa6eb` |

The other nine files bound to this review still match their reviewed hashes.
PR #594 on its own already makes the review stale.

## Changed files in scope

Only `app/api/intake/core.ts`: 12 lines added and 2 removed against `aa84d27f`.
The diff touches two `logActivity(...)` calls and one diagnostic branch:

1. Review intake path: `deal_id: deal_id` (readable `MS-YYYY-NNNN`) becomes
   `deal_id: reviewRowId ?? null` (canonical `deals.id`), and adds
   `meta.matter_reference: persistedDealId ?? deal_id`.
2. Standard intake path: `deal_id: deal_id` becomes `deal_id: deal?.id ?? null`,
   with the same `meta.matter_reference`.
3. New `else` branch: when the persisted review Matter returns no `id`, logs
   `console.error("[intake] persisted review Matter returned no canonical id", { correlationId, stage, dealId })`.
   It holds no client PII, credentials or tokens; `dealId` is the readable
   Matter reference that existing intake failure logs already include.

## Impact analysis

| Area | Impact | Basis |
|---|---|---|
| Authorization / role resolution | None | No change to `isAuthorizedOperator`, `guardIntakeSubmission`, source handling or any auth call. |
| Same-origin / abuse controls | None | `lib/intake/intakeSubmissionGuard.ts` unchanged (hash matches). |
| Rate limiting | None | `lib/security/publicRequestLimit.ts` unchanged; no change to the call order in `route.ts` (hash matches). |
| Persistence | None | No change to the `deals` insert, `persistReview`, payloads, pricing or the response body. |
| Idempotency / replay | None | `route.ts` and `durableSubmissionIdempotency.ts` unchanged. A replay returns the stored response before `core.ts` runs, so no second activity row is written. |
| Audit correlation | Corrected | Activity rows now carry the canonical UUID that the `activity_logs.deal_id` FK requires. Previously the insert was rejected (`invalid input syntax for type uuid`). |
| Response / client-visible behavior | None | The activity write is not part of the response; failures are reported, never thrown. |

`lib/activity.ts` also changed in PR #595: it resolves readable references to
the canonical UUID, flags unresolvable ones as `meta.correlation.status = "unresolved"`,
and returns a result object instead of `void`. It is not bound to this review.
A source-level test asserts that no caller branches on that result.

## Regression evidence (candidate `c7aaa60e` and parents)

- `npm run typecheck`: pass. `npm run lint`: pass. `node scripts/generate-route-map.mjs --check`: pass.
- `npm test`: 1774/1775 pass. The single failure is this fail-closed review.
- `tests/unit/activityCanonicalCorrelation.test.ts`: 14/14 (both intake call sites, UUID resolution, unresolved flagging, read path, no transition gating).
- `tests/intakeSubmissionIdempotency.test.ts`, `tests/unit/publicRequestLimits.test.ts`, `tests/unit/intakeIndicativeQuote.test.ts`: pass, inside the full suite.
- Disposable loopback Supabase, all 170 migrations applied, `scripts/acceptance/workspace-auth.mjs` at `8dd06034`: PASS 9/9 roles, `intakeReplayPersistedOnce: true`.
- DB inspection after that run: every lifecycle activity row linked to the canonical `deals.id` with a matching `meta.matter_reference`; one `created` row despite the replay; zero unlinked rows.

## Open findings carried by the existing review (unchanged)

The three `openFindings` already recorded on `api:/api/intake` (hosted
public-request-limit migration, crash-window recovery and production
acceptance, independent approval of the conflict response) are not affected
by this change and remain open.
