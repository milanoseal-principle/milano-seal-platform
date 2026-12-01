# 61-section execution directive — completion matrix

Branch `claude/milano-seal-execution-prompt-kqy02g`, draft PR #602 targeting `main` (post-#601 continuation; `main` at `d60a86a7`). Earlier: #597–#601 merged (#601 from the Codex branch: jurisdiction discovery, courier address projection, current financial clearance for shipments, P22 Italy courier fixture).
Classifications: `IMPLEMENTED_AND_VERIFIED` (isolated disposable evidence below),
`IMPLEMENTED_ACCEPTANCE_PENDING`, `IMPLEMENTATION_REQUIRED`, `EXTERNAL_AUTHORITY_BLOCKED`,
`STAGED_ONLY`. "Verified" always means verified in a disposable loopback Supabase with all canonical
migrations applied and synthetic fixtures only. Nothing here is hosted, deployed or live verified.

Migrations: **184** (170 existing + 14 forward). The 11 protected hashes are unchanged and verified.

| # | Migration | SHA-256 |
|---|---|---|
| 171 | `20261130090000_va_task_supervised_lifecycle.sql` | `38a6b722ce1bc17f0b5717f57bd7f1afcb2d7631ba255c71621c8e4d683ca023` |
| 172 | `20261130100000_alliance_operator_eligibility_capabilities.sql` | `f9d6a9fbb99b87655cc7203c92cb1ba452d9133f42f1663c06d840bb485a6356` |
| 173 | `20261130110000_va_task_notifications.sql` | `15a9a68da6bb0461afde40691793063e66dd625dc099cd4dca3b1d6fc885d698` |
| 174 | `20261130120000_alliance_assignment_reporting.sql` | `5d5b26039a898780b8164c8f268897d0ba02e677f7aed00ac3fee95daa769b1a` |
| 175 | `20261130130000_notary_legacy_column_compatibility.sql` | `104849a5920d728b6b7708fe1ddeba521fbeaf26f134a32209eed1f6a8fb6e00` |
| 176 | `20261130140000_identifier_requirement_policies.sql` | `c8f1f3ff770403625284dff3e07735e122783ae47fa24465fb68a07e490f519e` |
| 177 | `20261130150000_matter_translation_jobs.sql` | `6dfe4169f9d356317bfa5c67c4c8ac314e4ad0a77546e11ea4ff56203f70a205` |
| 178 | `20261130160000_receiving_authority_name_compatibility.sql` | `d0a7bc9dfe874b674b8d30557a1f45b70296d7e14e1a6529322a65b2ceca9fe3` |
| 179 | `20261130170000_deals_hosted_timestamp_columns.sql` | `34fb612d2483d4461b32e47898c6882476daa39c2033dae6382e9acb94688769` |
| 180 | `20261130180000_client_safe_documents_view.sql` | `2b6c284dbf6adee3e87db87d833b555451ffa0993c9d90406f37c0068cf12a00` |
| 181 | `20261130190000_api_role_exposure_hardening.sql` | `ad2d44d588cb778029d70f1d5f018b79a1d2075f402bf44b1d38d755bccde450` |
| 182 | `20261201090000_governed_matter_closure.sql` | `2fc7ce06e495c69cb96c3af82a80f13e3c410c55ce0c18cf3d6c472de89f9b98` |
| 183 | `20261201100000_in_person_authority_submission.sql` | `28987f7bebf981c8aab8787f2fd4c2d158a52c1adb4b5255bd9233abedcbc87c` |
| 184 | `20261201110000_shipment_leg_custody_hash_compatibility.sql` | `cf2b3f9b3cd710eb5557563ac68c517e0b6d9082d5145e23aa3ff2ad358eb2dd` |

All fourteen are part of the protected release package (25 pending in total, not 11). 178–181 align fresh installs with hosted schema facts recorded in the P12 hosted metadata; 180 also revokes anon/authenticated SELECT on `client_safe_documents_view` (a tightening that needs production approval).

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
| 15 | Alliance management | IMPLEMENTED_ACCEPTANCE_PENDING | Verified: registration, binding, approval, compliance review route (new), Tool Belt and identity verification restricted to administrators, eligibility reached only through governed APIs, ineligible-dispatch denial, real assignment, decline, escalation, operator review/corrections (migration 174), suspension blocks acceptance, commission application review (migration 175 fixed fresh installs), revocation route (new), notifications, activity correlation. Not exercised: performance records, jurisdiction-coverage enforcement. |
| 16 | Alliance partner | IMPLEMENTED_ACCEPTANCE_PENDING | Verified: bound-profile resolution fix, own-assignment visibility without pricing/PII, progress, same-Matter evidence, correction response, persisted history, accept → start → complete, open correction blocks completion, isolation, revoked denial, authority denial. Not exercised: partner profile maintenance, partner-initiated escalation, rendered partner UI, jurisdiction restriction. |
| 17 | VA management | IMPLEMENTED_AND_VERIFIED (except reporting) | assignment, supervisor review, correction, reassignment, notifications (migration 173). Stagnation detection and performance reporting not exercised. |
| 18 | Virtual assistant | IMPLEMENTED_AND_VERIFIED | full lifecycle (migration 171), rendered `/va/tasks` at 390 px with reload, notifications queued atomically to authorized internal recipients and dispatched through the canonical path (migration 173), disabled and banned denial, authority denial. Task rejection is not a supported transition. |
| 19 | Professional 360 | IMPLEMENTED_ACCEPTANCE_PENDING | Verified: registration, activation, profile maintenance, canonical submission (428 fix), signed handoff links with attribution and tamper fail-closed, tracking with status visibility (stage, payment, execution, authentication, courier), isolation, no money fields, authority denial. Not implemented: professional document upload; approved-invoice amounts are intentionally not exposed (policy decision needed). |
| 20 | Client Matter Control Portal | IMPLEMENTED_ACCEPTANCE_PENDING | domestic journey verified; international tracking pending |
| 23 | Florida RON | IMPLEMENTED_AND_VERIFIED (isolated P21 + signed-in disposable journey) | P21 26/26 (isolated statutory core, positive release once). **Signed-in journey (Phase V §01), production build, disposable Supabase, run ron13 at `ff00ebdb`: 14/14** — client portal upload; unpaid session creation refused 403 with no provider call; scheduling refused 402 until verified settlement, then scheduled; signer-contact refusal; exactly one provider session (replay duplicate); client projection without provider identifiers or secrets, cross-client and anonymous denial; exact source bytes submitted with custody; unsigned webhook 401, provider start advances the Matter, provider completion is not Milano completion, replayed event idempotent; executed artifact bound to its exact submitted source with custody; evidence overwrite needs a reason; QA and QC; statutory append idempotent; Milano completion with FL 10-year retention, evidence frozen afterwards; recording records-request: client/cross-Matter refused, no release before verification and decision, exact-version release once; founder exact-hash version approval; release refused for the client, exactly one DOC_RELEASE_CONFIRMED; client download byte-identical, other client denied; rendered operator session page (COMPLETED) and client RON page without secrets. Seven production defects found and fixed (unpaid 500, source bucket, missing hosted columns, custody actor types, capture state update, executed source lineage, client vault view). BlueNotary was a loopback double; Wise evidence synthetic. `RON_SIGNED_IN_JOURNEY_PASS` (disposable, synthetic provider; not live). |
| 24 | Italy apostille | IMPLEMENTED_ACCEPTANCE_PENDING (release chain verified in isolated PGlite) | P22 CASE_19: route stays review-required (issuing/receiving authority unresolved), release refused without codice fiscale lock, exact chain releases once with one custody confirmation. Phase V §02 (run ron6, production build): receiving authority created through the operator route (migration 178 fixes the fresh/hosted `name NOT NULL` failure), sourced TRANSLATION requirement recorded (unsourced refused), governed translation (migration 177) of the exact client source version: authority basis requires the rule, assignment, stale view refused, lineage-bound submission, submitter self-QC refused, independent QC, readiness reported with release gate NOT enforced pending approval; identifier authority for the Matter returns governed review (proposed policies) and UNKNOWN for an unpoliced use; release refused for the unsettled Italy Matter; `record_document_release` unchanged. Codice fiscale lock (run it4): governed exact-match route with check-letter validation, mismatch blocks, masked responses, value-free history, superseded locks retired. Final courier legs fixed to accept the canonical release record (they indexed design-only states and could never pass). Post-#601: governed exactly-once closure (migration 182, `/api/dashboard/matters/[id]/closure`; P22 CASE_20: premature/non-founder/wrong-basis refused, replay returns the same receipt, history preserved) — P22 20/20 isolated; packet execution evidence for in-person Matters (design-state defect fixed); client tracking for governed shipment legs (it previously read legacy fields only); logistics guard uses the authoritative role. Single signed-in journey `scripts/acceptance/italy-journey.mjs` in progress: secure intake → execution review → governed quote pass; production build keeps checkout closed, so the commercial segment runs in the isolated development configuration. Journey defects fixed: in-person apostille Matters had no governed path to `apostille_processing` (migration 183 + authority-submission route); shipment-leg custody hashing called pgcrypto outside its schema, so no governed label/dispatch/tracking could persist on Supabase (migration 184); route facts were lost once the client accepted the quote; release refusals surfaced as 500. A production build cannot complete a split-payment Matter (client quote acceptance, which the final balance requires, exists only with approved checkout), so the commercial segment runs in the isolated development configuration. Release of translation-derived final packets is not permitted by the unchanged release policy (EXTERNAL_AUTHORITY_BLOCKED: policy decision). **Run ij24 at `340b091e` (184 migrations, exposure sweep clean): single signed-in Italy journey PASS 17/17 on one canonical Matter** — secure intake, execution review, governed quote, client acceptance, settled retainer, scheduling, execution, approved executed version, receiving-authority review, official form, governed packet (QA, dispatch approval), authority submission, authority return, translation of the returned apostille (wrong lineage refused, stale view refused, self-QC refused, independent QC), codice fiscale lock, final-balance settlement, governed release once, courier label (duplicate refused, one provider label), dispatch, unsigned/cross-Matter carrier events refused, delivery (duplicate event idempotent), client portal (released document, byte-exact download, other client denied, tracking and delivery visible, no identifier value), premature/coordinator closure refused, governed closure once with replay. Conditions: development commercial configuration (a production build cannot complete a split-payment Matter while checkout is closed) and API sign-ins (no dashboard rendering). `ITALY_APOSTILLE_FULFILLMENT_PASS` not awarded: the approved scope names a production-mode build, and release of the translation-derived packet awaits a policy decision; live competent-authority requirements not re-verified. `ITALY_APOSTILLE_FULFILLMENT_PASS` not awarded. **Finding (Phase V §03):** `record_document_release` (20261109211027 and successors) refuses release for *every* Matter whose destination contains "italy" unless a confirmed `codice_fiscale` identifier lock exists, regardless of document, transaction or receiving authority. The repository's identifier schema governs how a codice fiscale is matched, not when it is required, so the universal scope is not source-backed. Narrowing it is a compliance decision (which Italy-bound document families may release without a fiscal code); the control is preserved unchanged pending that owner/compliance decision and source-backed requirement data. |
| Identifier authority | Global identifier requirements (Phase V §02–05) | IMPLEMENTED_AND_VERIFIED (isolated); release wiring EXTERNAL_AUTHORITY_BLOCKED | Migration 176 + `lib/identifiers/requirements.ts`: versioned, source-backed, approval-governed policies by destination/identifier/origin/authority/document family/transaction/use/applicant; five classifications; only an approved NOT_REQUIRED removes a gate; unknown/unapproved resolve to governed review. Italian codice fiscale policies seeded as proposed from owner-provided official sources (not re-verified). Production `record_document_release` universal Italy gate unchanged; wiring the evaluator into release requires an approved policy decision. |
| 22, 25–27 | Non-Hague, translation, in-person, multi-document/signer | IMPLEMENTED_ACCEPTANCE_PENDING | P22 (France/Germany, in-person release chain), P19 32/32 and P19 no-auth 22/22 cover generic chain, custody, courier and notification truth; no pathway-specific non-Hague, translation or multi-signer journey yet |
| Global registry | Jurisdiction identity and classification | IMPLEMENTED_AND_VERIFIED (unit) | `lib/jurisdictions/registry.ts`: 236 jurisdictions (193 UN, 2 observers, 41 territories/SARs/other incl. 5 U.S. territories); Hague 129 / non-Hague 12 / unverified 95; availability manual-review 124 / unverified 108 / restricted 4; none operational or bookable; sanctioned destinations explicitly held in quote route intelligence. Not yet wired into the map directory UI. |
| 28 | Document integrity | IMPLEMENTED_ACCEPTANCE_PENDING | domestic custody/release verified; per-pathway denial matrix pending |
| 29–30 | Notification operations / coverage | IMPLEMENTED_ACCEPTANCE_PENDING | unit-tested; no isolated provider-fixture acceptance |
| 31 | Interruption recovery | IMPLEMENTED_AND_VERIFIED (isolated) | P23 recovery 19/19; P23 concurrency 37/37 scenarios on PostgreSQL 16; intake, Wise and delayed-settlement replay in disposable acceptance |
| 20 (P20) | Wise reconciliation simulation | IMPLEMENTED_AND_VERIFIED (isolated) | P20 25/25 incl. signature validation and reconciliation; live Wise remains EXTERNAL_AUTHORITY_BLOCKED |
| 32–38 | Intelligence, SEO, investor | IMPLEMENTED_ACCEPTANCE_PENDING | existing validators pass; not changed this session |
| 39–40 | UX / responsive | IMPLEMENTED_ACCEPTANCE_PENDING | login hydration, VA queue field mapping, 390 px review and VA pages; full sweep pending |
| 41 | Security conservation | IMPLEMENTED_AND_VERIFIED (review pending) | authoritative roles on 49 route files; in-route guards on 13 proxy-only admin routes; portal/counsel banned denial; revoked-account acceptance 36+ requests denied with unchanged tables; **Phase V API-role exposure sweep**: on a canonical install 20 public tables were reachable with the anon key (no RLS or `USING (true)` for public), including `identifier_locks` (codice fiscale values), `clients`, `signers`, `payment_records`; verified anon GET 200 / INSERT 201, 401 after migration 181. Hosted snapshot shows those that exist there already protected. The acceptance runner now fails on any new exposure (allowlist: `compliance_rules`, `ux_learning_events`). |
| 42–44 | Disposable environment, migrations, full validation | IMPLEMENTED_AND_VERIFIED | fresh-schema assertions kept; cleanup; 172 migrations applied |
| 46–47 | Hosted CI, branch protection | EXTERNAL_AUTHORITY_BLOCKED | Confirmed by GitHub annotation on PR #597 run #585: "account is locked due to a billing issue". Ruleset 21671475 is active but targets no branch (empty include list); `main` has no effective rules. See `HOSTED_CI_RUNNER_ALLOCATION_INVESTIGATION.md`. |
| 48 | Independent protected-source review | EXTERNAL_AUTHORITY_BLOCKED | `INTAKE_ACCESS_REVIEW_REBIND_EVIDENCE.md`, `AUTHORITATIVE_ROLE_RESOLUTION_REVIEW.md` |
| 49–56 | Archive rehearsal, production SQL, deploy, live Wise/Resend, new customer | EXTERNAL_AUTHORITY_BLOCKED | gated on §46–48; migrations 171–172 must join the reviewed package |
| 57 | Tiffany historical exception | EXTERNAL_AUTHORITY_BLOCKED | no Wise provider access in this environment; not reopened |

## Milestones earned (isolated synthetic only)

`CANONICAL_ACTIVITY_CORRELATION_PASS`, `FOUNDER_DASHBOARD_BROWSER_ACCEPTANCE_PASS`,
`FOUNDER_FINANCIAL_AGGREGATES_PASS`, `FINANCIAL_EXCEPTION_REVIEW_WORKFLOW_PASS`.

`RON_STATUTORY_ACCEPTANCE_PASS` (isolated synthetic P21 26/26; not live), `RON_SIGNED_IN_JOURNEY_PASS` (disposable production build, loopback provider double, run ron13 at `ff00ebdb`; not live),
`VA_OPERATIONAL_ACCEPTANCE_PASS` (production-mode disposable acceptance at `4d3e46c0`/`9b37376d`/`6d75f5e4`, including notifications and banned-account denial),

Not earned: `ITALY_APOSTILLE_FULFILLMENT_PASS` (see §23–24 rows),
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
| van1 | `4d3e46c0` | production | PASS 9/9 | VA notifications queued and dispatched (configuration-classified, none delivered); 173 migrations |
| al3–al5 | `062f5504`–`ff3c2708` | production | FAIL → fixed → PASS | found fixture assigned_by placeholder and the fresh-install notary NOT NULL defect (migration 175) |
| al6 | `9b37376d` | production | PASS 9/9 | governed qualification → eligible → real dispatch; decline; escalation |
| pro4 | `6d75f5e4` | production | PASS 9/9 | professional handoff, attribution, tamper fail-closed, status visibility |
| devfinal | `da982769` | development | PASS 9/9 | full synthetic commercial journey through final-balance invalidation, replacement-review API + browser, founder portfolio metrics, professional, Alliance, VA, revoked-account denial |

## Disposable acceptance runs (Phase V, post-#599)

| Run | SHA | Mode | Result | Finding / stages |
|---|---|---|---|---|
| ron1 | `5a9a617b` | development | FAIL at browser login | known dev cold-compile timeout; production mode used thereafter |
| ron2–ron4 | `5a9a617b`+ | production | FAIL → fixed | unpaid RON session returned 500 (guard error mapped by message); fixture signer contact |
| ron5–ron7 | `b8891cfc`− | production | FAIL → fixed | Italy stage PASS (ron6); RON Matter could not enter execution |
| ron8 | `b8891cfc`+ | production | FAIL → fixed | `deals.execution_at` missing on fresh installs (migration 179) |
| ron9 | `7f205931` | production | FAIL → fixed | custody actor types `notary`/`recipient` refused by the ledger |
| ron10–ron12 | `7f205931`+ | production | FAIL → fixed | capture state update refused; executed documents not bound to their source; client vault view missing (migration 180) |
| ron13 | `ff00ebdb` | production | PASS | RON journey 14/14 |
| full-ff00 | `ff00ebdb` | production | PASS 9/9 | all stages: RON, Italy, VA, Alliance, Professional, revoked-account denial 54/54, checkout gate closed; 180 migrations |
| ij1–ij23 | `49df3621`–`a6afe695` | production / development | FAIL → fixed | logistics guard, design-state packet execution, quote route facts, closed-checkout final balance, in-person authority submission (183), shipment custody hashing (184), route-fact loss after acceptance, release refusal codes, return address/customs configuration |
| ij24 | `340b091e` | development (API sign-in) | Italy journey PASS 17/17 | run FAIL only in the appended commercial-checkout stage (founder portfolio browser step) |
| it2–it4 | `e381f4ef`+ | production | FAIL → fixed → PASS | exposure sweep passes; identifier view read superseded locks; Italy 6/6 |
