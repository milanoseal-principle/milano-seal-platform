// Revoked-account denial across protected route families, against the disposable
// stack. Accounts sign in while active, then are disabled or banned through the
// Auth admin API, and their still-valid sessions are replayed against
// representative mutations. Every request must be denied (401/403) and the
// database fingerprint of every table those routes can write must not change.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const WRITABLE_TABLES = [
  "deals", "matter_events", "matter_evidence_ledger", "activity_logs", "discount_codes",
  "operator_profiles", "operator_compliance_status", "operator_availability_log",
  "partner_messages", "partner_certifications", "notary_applications", "sops", "sop_versions",
  "va_tasks", "va_task_events",
];

export async function exerciseRevokedAccountDenial({ browser, origin, admin, matterId, evidence, namespace, sql, users }) {
  const contexts = [];
  const fingerprint = () => Object.fromEntries(WRITABLE_TABLES.map(table => [table, sql(
    `select case when to_regclass('public.${table}') is null then 'absent'
      else (select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) from public.${table} t) end;`,
  ).trim()]));

  async function account(label, role) {
    const email = `${label}.${namespace}@example.invalid`;
    const password = randomUUID();
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
    assert.ok(created.data.user?.id, `provision ${label}`);
    users.push(created.data.user.id);
    const context = await browser.newContext();
    contexts.push(context);
    const signedIn = await context.request.post(origin + "/api/auth/login", { headers: { origin }, data: { email, password }, maxRedirects: 0 });
    assert.equal(signedIn.status(), 200, `sign-in ${label} while active`);
    return { id: created.data.user.id, session: context.request, role };
  }

  const fakeId = randomUUID();
  const probes = [
    ["admin-override", "POST", "/api/admin/override", { deal_id: matterId, field: "status", value: "completed", reason: "revoked probe" }],
    ["matter-close", "POST", "/api/admin/close", { deal_id: matterId }],
    ["release", "POST", `/api/deals/${matterId}/release`, {}],
    ["pricing-quote", "POST", `/api/deals/${matterId}/quote`, { base_price: 1, document_type: "affidavit" }],
    ["discount-create", "POST", "/api/dashboard/discounts", { code: `REVOKED${namespace.slice(0, 6)}`, discount_type: "fixed_amount", discount_value: 5 }],
    ["discount-apply", "POST", `/api/deals/${matterId}/apply-discount`, { code: "REVOKED" }],
    ["va-assign", "POST", "/api/dashboard/va/tasks/assign", { assigned_to: fakeId, task_type: "verify_upload" }],
    ["sop-create", "POST", "/api/dashboard/sops", { title: "Revoked probe", content: "x" }],
    ["alliance-message", "POST", "/api/alliance/messages", { content: "revoked probe" }],
    ["courier-rates", "POST", "/api/courier/rates", { matter_id: matterId, from: {}, to: {}, parcel: {} }],
    ["notary-credentials", "PATCH", "/api/notary/credentials", { id: fakeId, status: "approved" }],
    ["revenue-intelligence", "GET", "/api/revenue/intelligence", null],
    // Proxy-only before this change: the proxy denies disabled accounts but not banned ones.
    ["operator-create", "POST", "/api/admin/operators", { full_name: "Revoked Probe", email: `probe.${namespace}@example.invalid` }],
    ["operator-eligibility", "POST", `/api/admin/operators/${fakeId}/eligibility`, {}],
    ["commissions", "POST", "/api/admin/commissions", { operator_id: fakeId, amount: 1 }],
    ["scoring", "POST", "/api/admin/scoring", { deal_id: matterId }],
    ["counsel-operator", "GET", "/api/admin/counsel", null],
    ["wise-payments", "GET", "/api/admin/wise/payments", null],
  ];
  const send = (session, [, method, path, data]) => method === "GET"
    ? session.get(origin + path, { maxRedirects: 0 })
    : session.fetch(origin + path, { method, headers: { origin }, data, maxRedirects: 0 });

  try {
    const control = await account("revocation-control", "founder_admin");
    const disabled = await account("revocation-disabled", "founder_admin");
    const banned = await account("revocation-banned", "founder_admin");
    const bannedOperator = await account("revocation-banned-operator", "admin_operator");

    // Legitimate authority is not over-revoked: read-only controls succeed for an active founder_admin.
    for (const path of ["/api/revenue/intelligence", "/api/dashboard/discounts/report", "/api/alliance/jobs", `/api/courier/tracking/${matterId}`]) {
      const status = (await control.session.get(origin + path, { maxRedirects: 0 })).status();
      assert.ok(status < 400 || status === 404, `active founder_admin read ${path} → ${status}`);
    }

    const disabledUpdate = await admin.auth.admin.updateUserById(disabled.id, { app_metadata: { role: "founder_admin", disabled: true } });
    assert.equal(disabledUpdate.error, null);
    for (const subject of [banned, bannedOperator]) {
      const ban = await admin.auth.admin.updateUserById(subject.id, { ban_duration: "87600h" });
      assert.equal(ban.error, null);
    }

    const before = fingerprint();
    const results = [];
    for (const [label, subject] of [["disabled-founder_admin", disabled], ["banned-founder_admin", banned], ["banned-admin_operator", bannedOperator]]) {
      for (const probe of probes) {
        const status = (await send(subject.session, probe)).status();
        results.push({ subject: label, family: probe[0], status });
        assert.ok([401, 403].includes(status), `${label} ${probe[0]} must be denied (got ${status})`);
      }
    }
    assert.deepEqual(fingerprint(), before, "denied requests changed no protected table");
    const { data: matter } = await admin.from("deals").select("status,is_paid_and_released").eq("id", matterId).single();
    evidence.revokedAccountDenial = {
      subjects: ["disabled-founder_admin", "banned-founder_admin", "banned-admin_operator"],
      families: probes.map(probe => probe[0]),
      requests: results.length,
      allDenied: true,
      statuses: [...new Set(results.map(result => result.status))].sort(),
      tablesUnchanged: WRITABLE_TABLES,
      matterAfter: matter,
      activeControlReadsAllowed: true,
      result: "PASS",
    };
  } finally {
    await Promise.allSettled(contexts.map(context => context.close()));
  }
}
