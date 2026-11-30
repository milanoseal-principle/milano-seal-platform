# Authoritative role resolution (49 API route files) — reviewer package

Status: **INDEPENDENT REVIEW PENDING.** Prepared by the change author; not self-approved.

Commit `57ec0b3c` replaced session-metadata role reads (`user.app_metadata.role`) with
`resolveServerRole(user)` in 49 API route files. Earlier reports said "48"; the exact
count from `git diff --name-only 57ec0b3c~1 57ec0b3c -- app/api` is 49. `app/api/debug/session`
is not among them: it only reports the claim and was left unchanged. `resolveServerRole` re-reads the account with the service
role and returns `""` for disabled (`app_metadata.disabled`), banned (`banned_until` in the future
or invalid) or unreadable accounts, so every existing role gate denies them.

## Behavioral contract

- **Authorized roles:** unchanged. Each route keeps its existing role set or predicate (column below).
- **Revocation:** disabled and banned accounts now get the route's existing denial status (401/403)
  even with a still-valid session. Before, a disabled account kept its role, and `banned_until` was
  never consulted on any of these routes.
- **Proxy:** `proxy.ts` denies disabled accounts for proxied prefixes but does not check
  `banned_until`. Routes marked *no proxy* relied entirely on the in-route check.
- **Failure mode:** an Auth admin lookup error yields `""` (fail closed). Legitimate users get a
  denial, not elevated access, during an Auth outage.
- **Ownership:** unchanged. Resource scoping (assignment, partner id, Matter ownership) still runs
  after the role gate.
- **Expected denial status:** the route's existing status (401 or 403). The response body shape is
  unchanged.

## Route classification

| Route | Methods | Proxy | Writes | Role gate (source) | Family | Financial impact | Execution impact | Release impact | Cross-Matter scope |
|---|---|---|---|---|---|---|---|---|---|
| `/api/acquisition/intelligence` | GET | **no** | via libs/none | `if (!["founder_admin", "admin_operator"].includes(role)) {` | Intelligence (read) | reads aggregates | no | no | cross-Matter aggregates |
| `/api/admin/close` | POST | yes | via libs/none | `if (role !== "founder_admin") {` | Matter override / closure | Matter state | yes | release-adjacent (closure) | operator selects any Matter |
| `/api/admin/discounts/requests/[id]/approve` | POST | yes | via libs/none | `if (!canReviewDiscountRequest(role)) {` | Pricing / discounts | pricing, obligations | yes | no | any Matter (operator) or own Matter (client on apply-discount) |
| `/api/admin/discounts/requests` | GET | yes | via libs/none | `if (!canReviewDiscountRequest(role)) {` | Pricing / discounts | pricing, obligations | yes | no | any Matter (operator) or own Matter (client on apply-discount) |
| `/api/admin/founder-pricing-override` | POST | yes | yes | `if (role !== "founder_admin") {` | Pricing / discounts | pricing, obligations | yes | no | any Matter (operator) or own Matter (client on apply-discount) |
| `/api/admin/override` | POST | yes | yes | `if (role !== "founder_admin") {` | Matter override / closure | Matter state | yes | release-adjacent (closure) | operator selects any Matter |
| `/api/admin/pricing/quote` | POST | yes | via libs/none | `if (!user \|\| !isOperatorOrFounder(role)) {` | Pricing / discounts | pricing, obligations | yes | no | any Matter (operator) or own Matter (client on apply-discount) |
| `/api/admin/professionals/[id]/activate` | POST | yes | yes | `if (roleError) return NextResponse.json({ error: "Role assignment failed." }, { status: 500 });` | Professional provisioning | no | no | no | professional accounts |
| `/api/admin/professionals` | GET | yes | via libs/none | `see source` | Professional provisioning | no | no | no | professional accounts |
| `/api/admin/schema-inspect` | GET | yes | via libs/none | `if (!user \|\| !new Set(["founder", "founder_admin"]).has(role)) {` | Diagnostics | no | no | no | schema / test ledger |
| `/api/admin/tests/production-matter-ledger` | POST | yes | yes | `if (!isFounderAdmin(role)) {` | Diagnostics | no | no | no | schema / test ledger |
| `/api/alliance/assistant` | POST | **no** | via libs/none | `ALLOWED_ROLES="alliance_partner","founder_admin","admin_operator"` | Alliance | discount requests only | partner jobs (read) | no | partner-scoped (by user id) |
| `/api/alliance/certification` | GET, POST | **no** | yes | `ALLIANCE_ROLES="founder_admin","alliance","alliance_partner","alliance_member"` | Alliance | discount requests only | partner jobs (read) | no | partner-scoped (by user id) |
| `/api/alliance/discounts/request` | POST | **no** | via libs/none | `if (!canCreateDiscountRequest(role)) {` | Pricing / discounts | pricing, obligations | yes | no | any Matter (operator) or own Matter (client on apply-discount) |
| `/api/alliance/documents` | GET | **no** | via libs/none | `if (!allowed.includes(role)) return null;` | Alliance | discount requests only | partner jobs (read) | no | partner-scoped (by user id) |
| `/api/alliance/jobs` | GET | **no** | via libs/none | `ALLOWED_ROLES="alliance_partner","founder_admin","admin_operator"` | Alliance | discount requests only | partner jobs (read) | no | partner-scoped (by user id) |
| `/api/alliance/messages` | GET, POST | **no** | yes | `if (!allowed.includes(role)) return null;` | Alliance | discount requests only | partner jobs (read) | no | partner-scoped (by user id) |
| `/api/compliance/intelligence` | GET | **no** | via libs/none | `if (!["founder_admin", "admin_operator"].includes(role)) {` | Intelligence (read) | reads aggregates | no | no | cross-Matter aggregates |
| `/api/courier/rates` | POST | **no** | via libs/none | `ALLOWED_ROLES="founder_admin","admin_operator"` | Courier | none (rates may call provider) | no | fulfillment | any Matter |
| `/api/courier/tracking/[matterId]` | GET | **no** | via libs/none | `ALLOWED_ROLES="founder_admin","admin_operator"` | Courier | none (rates may call provider) | no | fulfillment | any Matter |
| `/api/dashboard/atlas-governance` | GET, PATCH | yes | yes | `ADMIN_ROLES="founder_admin","admin_operator"` | Governance content | no | no | no | global content |
| `/api/dashboard/discounts/report` | GET | yes | via libs/none | `REPORT_ROLES="founder","founder_admin","admin","admin_operator","finance","finance_operator",` | Pricing / discounts | pricing, obligations | yes | no | any Matter (operator) or own Matter (client on apply-discount) |
| `/api/dashboard/discounts` | GET, POST, PATCH | yes | yes | `MANAGER_ROLES="founder","founder_admin","admin","admin_operator",` | Pricing / discounts | pricing, obligations | yes | no | any Matter (operator) or own Matter (client on apply-discount) |
| `/api/dashboard/sops/[id]` | GET, PUT | yes | yes | `ALLOWED_ROLES="founder_admin","admin_operator"` | Governance content | no | no | no | global content |
| `/api/dashboard/sops/[id]/versions` | GET | yes | via libs/none | `ALLOWED_ROLES="founder_admin","admin_operator"` | Governance content | no | no | no | global content |
| `/api/dashboard/sops` | GET, POST | yes | yes | `ALLOWED_ROLES="founder_admin","admin_operator"` | Governance content | no | no | no | global content |
| `/api/dashboard/va/tasks/assign` | POST | yes | yes | `ALLOWED_ROLES="founder_admin","admin_operator"` | VA operations | none | task assignment | no | VA-scoped reads |
| `/api/dashboard/va/tasks` | GET | yes | via libs/none | `ALLOWED_ROLES="founder_admin","admin_operator"` | VA operations | none | task assignment | no | VA-scoped reads |
| `/api/deals/[id]/apply-discount` | POST, DELETE | **no** | via libs/none | `OPERATOR_ROLES="founder","founder_admin","admin","admin_operator","ops_manager","finance","finance_operator",` | Pricing / discounts | pricing, obligations | yes | no | any Matter (operator) or own Matter (client on apply-discount) |
| `/api/deals/[id]/quote` | GET, POST | **no** | yes | `if (!user \|\| !isOperatorOrFounder(role)) return null;` | Pricing / discounts | pricing, obligations | yes | no | any Matter (operator) or own Matter (client on apply-discount) |
| `/api/notary/credentials` | GET, PATCH | **no** | yes | `return allowed.has(role) ? { user, role } : null;` | Notary credentials | no | commission eligibility | no | applications |
| `/api/pricing/quote` | POST | **no** | via libs/none | `if (!user \|\| !isOperatorOrFounder(role)) {` | Pricing / discounts | pricing, obligations | yes | no | any Matter (operator) or own Matter (client on apply-discount) |
| `/api/revenue/intelligence` | GET | **no** | via libs/none | `if (!["founder_admin", "admin_operator"].includes(role)) {` | Intelligence (read) | reads aggregates | no | no | cross-Matter aggregates |
| `/api/va/assistant` | POST | yes | via libs/none | `if (!isVARole(role)) {` | VA operations | none | task assignment | no | VA-scoped reads |
| `/api/va/checklists` | GET | yes | via libs/none | `if (!isVARole(role)) {` | VA operations | none | task assignment | no | VA-scoped reads |
| `/api/va/courier/tasks` | GET | yes | via libs/none | `if (!isVARole(role)) {` | Courier | none (rates may call provider) | no | fulfillment | any Matter |
| `/api/va/events` | GET | yes | via libs/none | `if (!isVARole(role)) {` | VA operations | none | task assignment | no | VA-scoped reads |
| `/api/va/matters/[id]` | GET | yes | via libs/none | `if (!isVARole(role)) {` | VA operations | none | task assignment | no | VA-scoped reads |
| `/api/va/matters` | GET | yes | via libs/none | `if (!isVARole(role)) {` | VA operations | none | task assignment | no | VA-scoped reads |
| `/api/va/me` | GET | yes | via libs/none | `if (!isVARole(role)) {` | VA operations | none | task assignment | no | VA-scoped reads |
| `/api/va/messages/drafts/[id]` | GET, PATCH | yes | yes | `if (!isVARole(role)) {` | VA operations (mutating) | none | task state | no | assigned tasks only (RPC enforces ownership) |
| `/api/va/messages/drafts` | GET, POST | yes | yes | `if (!isVARole(role)) {` | VA operations (mutating) | none | task state | no | assigned tasks only (RPC enforces ownership) |
| `/api/va/ron/tasks` | GET | yes | via libs/none | `if (!isVARole(role)) {` | VA operations | none | task assignment | no | VA-scoped reads |
| `/api/va/sops` | GET | yes | via libs/none | `if (!isVARole(role)) {` | VA operations | none | task assignment | no | VA-scoped reads |
| `/api/va/tasks/[id]/complete` | POST | yes | yes | `if (!isVARole(role)) {` | VA operations (mutating) | none | task state | no | assigned tasks only (RPC enforces ownership) |
| `/api/va/tasks/[id]/escalate` | POST | yes | yes | `if (!isVARole(role)) {` | VA operations (mutating) | none | task state | no | assigned tasks only (RPC enforces ownership) |
| `/api/va/tasks/[id]` | GET | yes | via libs/none | `if (!isVARole(role)) {` | VA operations | none | task assignment | no | VA-scoped reads |
| `/api/va/tasks` | GET | yes | via libs/none | `if (!isVARole(role)) {` | VA operations | none | task assignment | no | VA-scoped reads |
| `/api/va/uploads` | GET | yes | via libs/none | `if (!isVARole(role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });` | VA operations | none | task assignment | no | VA-scoped reads |

## Evidence

- `tests/unit/authoritativeRoleRevocation.test.ts`: `resolveServerRole` denies disabled, banned and
  unreadable accounts; a source guard forbids session-metadata role checks in `app/api` (fails on the
  pre-change source).
- Disposable acceptance `scripts/acceptance/va-task-lifecycle.mjs`: a disabled VA session is denied
  with no task state change (production mode PASS at `4e959000`, `e805cde7`).
- Disposable acceptance `scripts/acceptance/revoked-account-denial.mjs`: disabled and banned
  founder_admin plus banned admin_operator sessions against 12 route families, with an md5
  fingerprint of 12 writable tables before and after, and an active founder_admin read control.
  **Result at `c863bcdc`, production mode: PASS.** 36 requests from 3 revoked subjects × 12
  families were all denied (statuses 401 and 403). All 12 table fingerprints were unchanged and the
  Matter was unchanged (`intake_received`, not released). The active founder_admin control reads
  were allowed.
- Legitimate operations after the change: 9/9 roles and the full commercial, replacement-review and VA
  journeys pass (see the completion matrix).

## Reviewer checklist

1. Confirm that every role set in the table matches the intended policy (none were changed).
2. Confirm the fail-closed behavior on Auth admin lookup failure is acceptable.
3. Consider adding a `banned_until` check to `proxy.ts` (not changed here; defense in depth).
