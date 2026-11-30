# 61-section execution directive — completion matrix

Branch `claude/milano-seal-execution-prompt-kqy02g`, stacked on PR #594 (draft PR #595).
Classifications: `IMPLEMENTED_AND_VERIFIED` (isolated disposable evidence below),
`IMPLEMENTED_ACCEPTANCE_PENDING`, `IMPLEMENTATION_REQUIRED`, `EXTERNAL_AUTHORITY_BLOCKED`,
`STAGED_ONLY`. "Verified" always means verified in a disposable loopback Supabase with all canonical
migrations applied and synthetic fixtures only. Nothing here is hosted, deployed or live verified.

Migrations: **172** (170 existing + `20261130090000_va_task_supervised_lifecycle.sql`
`38a6b722…ca023` + `20261130100000_alliance_operator_eligibility_capabilities.sql`
`f9d6a9fb…a6356`). The 11 protected hashes are unchanged and verified.

| § | Requirement | Classification | Evidence / remaining |
|---|---|---|---|
| 04 | P0 recovery validation | IMPLEMENTED_AND_VERIFIED | route map regenerated; typecheck, lint, tests; pins |
| 05 | Authenticated acceptance failure | IMPLEMENTED_AND_VERIFIED (production mode) | pre-hydration submit fixed; production-mode runner; sanitized diagnostics. Development cold-start can still exceed 90 s (dev only). |
| 06 | Activity UUID correlation | IMPLEMENTED_AND_VERIFIED | DB rows linked to `deals.id`; read path fixed; unresolved classification |
| 07 | Founder financial portfolio | IMPLEMENTED_AND_VERIFIED | concurrency recheck; aggregates; rendered metrics |
| 08 | Replacement review queue | IMPLEMENTED_AND_VERIFIED | pagination; API denials; founder/administrator race; browser submission |
| 09 | Replacement collection policy | EXTERNAL_AUTHORITY_BLOCKED | no approved commercial policy exists; review-required preserved |
| 10 | Cross-role financial projection | IMPLEMENTED_ACCEPTANCE_PENDING | client, founder, operator, administrator verified; professional invoice/payment view not exercised |
| 11/21 | Nine workspaces, persisted operations | IMPLEMENTED_ACCEPTANCE_PENDING | auth, navigation and denial 9/9 plus persisted operations for founder, operator, client, administrator, VA, VA management, Alliance management, Alliance partner and professional. Each still has gaps (rows below), so the aggregate is not certified. |
| 12 | Founder operations | IMPLEMENTED_ACCEPTANCE_PENDING | commercial policy management/approval/revocation not exercised |
| 13 | Administrator operations | IMPLEMENTED_ACCEPTANCE_PENDING | review queue, VA reassignment, partner binding verified; account/role/status management not exercised |
| 14 | Operator operations | IMPLEMENTED_ACCEPTANCE_PENDING | domestic synthetic journey verified; international steps pending |
| 15 | Alliance management | IMPLEMENTED_ACCEPTANCE_PENDING | registration, binding, approval, eligibility with real blockers (migration 172 restored the eligibility function on fresh installs), ineligible-dispatch denial verified. Credential/commission verification, capability approval, Partner Passport, expiration, suspension, revocation not exercised. |
| 16 | Alliance partner | IMPLEMENTED_ACCEPTANCE_PENDING | bound-profile resolution fixed; own-assignment visibility, accept → start → complete, isolation, authority denial verified. Document access, execution evidence, custody, messaging not exercised; progress/evidence/correction APIs do not exist (IMPLEMENTATION_REQUIRED). |
| 17 | VA management | IMPLEMENTED_AND_VERIFIED (except reporting) | assignment, supervisor review, correction request, reassignment verified (migration 171). Stagnation detection and performance reporting not exercised. |
| 18 | Virtual assistant | IMPLEMENTED_AND_VERIFIED against §18's list | assigned access, accept, progress, same-Matter evidence, submit, correction response, escalation, completion; denial of financial mutation, statutory evidence, release, closure, pricing, settlement; rendered `/va/tasks` at 390 px with reload. VA task notifications do not exist (IMPLEMENTATION_REQUIRED; Phase III §06). |
| 19 | Professional 360 | IMPLEMENTED_ACCEPTANCE_PENDING | submission fixed (428 handshake); registration, activation, profile maintenance, canonical submission with attribution, tracking with disclaimer, isolation, authority denial verified. Handoff links, document submission, invoice/payment visibility, execution/delivery updates not exercised. |
| 20 | Client Matter Control Portal | IMPLEMENTED_ACCEPTANCE_PENDING | domestic journey verified; international tracking pending |
| 22–27 | International fulfillment (RON, Italy apostille, non-Hague, translation, in-person) | IMPLEMENTED_ACCEPTANCE_PENDING | source and unit tests exist; no continuous synthetic Matter per pathway yet |
| 28 | Document integrity | IMPLEMENTED_ACCEPTANCE_PENDING | domestic custody/release verified; per-pathway denial matrix pending |
| 29–30 | Notification operations / coverage | IMPLEMENTED_ACCEPTANCE_PENDING | unit-tested; no isolated provider-fixture acceptance |
| 31 | Interruption recovery | IMPLEMENTED_ACCEPTANCE_PENDING | intake replay, Wise replay, delayed settlement verified; other classes pending |
| 32–38 | Intelligence, SEO, investor | IMPLEMENTED_ACCEPTANCE_PENDING | existing validators pass; not changed this session |
| 39–40 | UX / responsive | IMPLEMENTED_ACCEPTANCE_PENDING | login hydration, VA queue field mapping, 390 px review and VA pages; full sweep pending |
| 41 | Security conservation | IMPLEMENTED_AND_VERIFIED (review pending) | authoritative roles on 49 route files; in-route guards on 13 proxy-only admin routes; portal/counsel banned denial; revoked-account acceptance 36+ requests denied with unchanged tables |
| 42–44 | Disposable environment, migrations, full validation | IMPLEMENTED_AND_VERIFIED | fresh-schema assertions kept; cleanup; 172 migrations applied |
| 46–47 | Hosted CI, branch protection | EXTERNAL_AUTHORITY_BLOCKED | `HOSTED_CI_RUNNER_ALLOCATION_INVESTIGATION.md` |
| 48 | Independent protected-source review | EXTERNAL_AUTHORITY_BLOCKED | `INTAKE_ACCESS_REVIEW_REBIND_EVIDENCE.md`, `AUTHORITATIVE_ROLE_RESOLUTION_REVIEW.md` |
| 49–56 | Archive rehearsal, production SQL, deploy, live Wise/Resend, new customer | EXTERNAL_AUTHORITY_BLOCKED | gated on §46–48; migrations 171–172 must join the reviewed package |
| 57 | Tiffany historical exception | EXTERNAL_AUTHORITY_BLOCKED | no Wise provider access in this environment; not reopened |

## Milestones earned (isolated synthetic only)

`CANONICAL_ACTIVITY_CORRELATION_PASS`, `FOUNDER_DASHBOARD_BROWSER_ACCEPTANCE_PASS`,
`FOUNDER_FINANCIAL_AGGREGATES_PASS`, `FINANCIAL_EXCEPTION_REVIEW_WORKFLOW_PASS`.

Not earned: `VA_OPERATIONAL_ACCEPTANCE_PASS` (VA task notifications absent),
`ALLIANCE_MANAGEMENT_OPERATIONAL_ACCEPTANCE_PASS`, `ALLIANCE_PARTNER_OPERATIONAL_ACCEPTANCE_PASS`,
`PROFESSIONAL_WORKSPACE_OPERATIONAL_ACCEPTANCE_PASS`, `ALL_NINE_WORKSPACES_OPERATIONALLY_VERIFIED`,
and every international, notification, intelligence, hosted, deployment and live milestone.

## Disposable acceptance runs (Phase III)

| Run | SHA | Mode | Result | Stages |
|---|---|---|---|---|
| revoked1 | `c863bcdc` | production | PASS 9/9 | revoked-account denial 36/36, VA lifecycle, checkout gate closed |
| va1 | `4141439c` | production | PASS 9/9 | supervised VA lifecycle incl. rendered `/va/tasks`; 171 migrations |
| al1 | `2bb3f53c` | production | FAIL at Alliance qualification | found missing `evaluate_operator_eligibility` on fresh installs, fixed by migration 172 |
| al2 | `e2eb8469` | production | PASS 9/9 | Alliance operations; 172 migrations |
| pro1 | `7a3059d5` | production | FAIL at professional submission | found the 428 handshake defect, fixed in `da982769` |
| pro2 | `da982769` | production | PASS 9/9 | professional, Alliance, VA, revoked-account denial; checkout gate closed |
| devfinal | `da982769` | development | PASS 9/9 | full synthetic commercial journey through final-balance invalidation, replacement-review API + browser, founder portfolio metrics, professional, Alliance, VA, revoked-account denial |
