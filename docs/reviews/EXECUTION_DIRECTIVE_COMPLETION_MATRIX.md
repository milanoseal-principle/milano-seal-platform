# 61-section execution directive — completion matrix

Branch `claude/milano-seal-execution-prompt-kqy02g`, stacked on PR #594
(draft PR #595). Statuses use the directive's own vocabulary. "Isolated
verified" means a disposable loopback Supabase with all 170 canonical
migrations applied and synthetic fixtures only. Nothing here is hosted,
deployed or live verified.

| § | Requirement | Status | Evidence / location | Remaining |
|---|---|---|---|---|
| 04 | P0 recovery validation | Isolated verified | route map regenerated; typecheck, lint, tests; 11/11 migration pins | — |
| 05 | Authenticated acceptance failure | Root cause fixed; isolated verified | `app/login/page.tsx` pre-hydration submit (`86090e8f`); sanitized failure context in `scripts/acceptance/workspace-auth.mjs`; production-mode runner | hosted re-run |
| 06 | Activity UUID correlation | Isolated verified | `lib/activity.ts`, intake, `/api/deals/[id]/activity`; DB rows linked to `deals.id` | intake access-review re-attestation |
| 07 | Founder financial portfolio | Isolated verified | `lib/financial/readPortfolio.ts` (concurrency recheck), aggregate tests, rendered metrics in acceptance | — |
| 08 | Replacement review queue | Isolated + browser verified | keyset pagination; API denials, race, browser submission, reload | — |
| 09 | Replacement collection policy | Preserved (review-required) | `FINAL_BALANCE_REPLACEMENT_REVIEW_REQUIRED` asserted in acceptance | no approved policy exists; none invented |
| 10 | Cross-role financial projection | Partial | client, founder, operator and admin paths in commercial acceptance | professional financial view not exercised |
| 11–21 | Nine workspaces: persisted operations | Partial | auth + navigation + denial 9/9; persisted ops: founder, operator, client (commercial journey), administrator (review), VA + VA-management (task lifecycle) | alliance management/partner and professional persisted operations not yet exercised |
| 22–27 | International fulfillment (RON, Italy apostille, non-Hague, translation, in-person) | Implemented in source, unit-tested; not isolated-accepted | P4B RON migrations/tests, authority shipment legs, federal non-Hague routing tests | continuous synthetic Matters per pathway |
| 28 | Document integrity | Partially isolated verified | content-addressed custody + release in commercial acceptance | per-pathway denial matrix |
| 29–30 | Notification operations / coverage | Implemented, unit-tested | notification queue, send claim, Resend correlation tests | isolated provider-fixture acceptance |
| 31 | Interruption recovery | Partial | intake replay, Wise replay and delayed settlement denial verified | other interruption classes |
| 32–38 | Intelligence, SEO, investor | Not changed in this session | existing validators pass | — |
| 39–40 | UX / responsive | Partial | login hydration fix; 390px review page without overflow | full responsive sweep |
| 41 | Security conservation | Strengthened | authoritative role resolution on 48 API handlers; disabled VA denied end-to-end | independent review |
| 42–44 | Disposable environment, migrations, full validation | Verified locally | 170 migrations applied, fresh-schema assertions kept, cleanup | — |
| 45 | Durable implementation | Done | all work pushed; PR #595 | — |
| 46–47 | Hosted CI, branch protection | External blocker | `HOSTED_CI_RUNNER_ALLOCATION_INVESTIGATION.md` | owner action |
| 48 | Independent protected-source review | Pending | `INTAKE_ACCESS_REVIEW_REBIND_EVIDENCE.md` | reviewer |
| 49–56 | Archive rehearsal, production SQL, deploy, live Wise/Resend, new customer | Not started (gated) | — | requires §46–48 first |
| 57 | Tiffany historical exception | Preserved, not reopened | — | provider evidence access |

Milestones earned (isolated only): `CANONICAL_ACTIVITY_CORRELATION_PASS`,
`FOUNDER_DASHBOARD_BROWSER_ACCEPTANCE_PASS`, `FOUNDER_FINANCIAL_AGGREGATES_PASS`,
`FINANCIAL_EXCEPTION_REVIEW_WORKFLOW_PASS`.
Not earned: `VA_OPERATIONAL_ACCEPTANCE_PASS`. The VA lifecycle covers assigned
access, escalation, completion, replay conflict, attribution, financial denial
and disabled-account denial, but not task acceptance, progress updates,
evidence, correction response, or statutory/release denial.
Each is awarded only if the final runs recorded below pass.

Final runs at the recorded candidate: _to be filled from evidence files_.
