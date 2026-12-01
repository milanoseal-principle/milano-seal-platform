// Administrator account, role and status management against the disposable stack, through
// /api/admin/accounts and govern_account (migration 188) on the real Supabase auth schema.
// Targets are synthetic accounts provisioned here. The last-founder rule is covered by the isolated
// database test (this stack holds several founders by construction).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function exerciseAccountGovernance({ browser, origin, admin, credentials, evidence, namespace, users, sql }) {
  const contexts = [];
  const signIn = async ({ email, password }) => {
    const context = await browser.newContext();
    contexts.push(context);
    const response = await context.request.post(origin + "/api/auth/login", { headers: { origin }, data: { email, password }, maxRedirects: 0 });
    return { session: context.request, status: response.status() };
  };
  const provision = async (label, role) => {
    const email = `${label}.${namespace}@example.invalid`;
    const password = randomUUID();
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
    assert.ok(created.data.user?.id, `provision ${label}`);
    users.push(created.data.user.id);
    return { id: created.data.user.id, email, password };
  };
  const change = (session, id, data) => session.post(origin + `/api/admin/accounts/${id}`, { headers: { origin }, data, maxRedirects: 0 });
  const metadata = async id => (await admin.auth.admin.getUserById(id)).data.user.app_metadata;

  try {
    const founder = (await signIn(credentials.get("release-founder"))).session;
    const administrator = (await signIn(credentials.get("administrator"))).session;
    const vaTarget = await provision("gov-va", "virtual_assistant");
    const clientTarget = await provision("gov-client", "client");
    const clientSession = await signIn(clientTarget);
    assert.equal(clientSession.status, 200);
    const vaSession = (await signIn(vaTarget)).session;

    evidence.accountGovernanceStage = "directory";
    const directory = await administrator.get(origin + `/api/admin/accounts?q=${encodeURIComponent(namespace)}`, { maxRedirects: 0 });
    assert.equal(directory.status(), 200, `administrator directory → ${directory.status()}`);
    const listed = await directory.json();
    const vaRow = listed.accounts.find(row => row.id === vaTarget.id);
    assert.deepEqual([vaRow?.role, vaRow?.disabled], ["virtual_assistant", false]);
    assert.doesNotMatch(JSON.stringify(listed), /user_metadata|password|token/i, "directory exposes no metadata or secrets");
    for (const [label, session] of [["virtual assistant", vaSession], ["client", clientSession.session]]) {
      const probe = await session.get(origin + "/api/admin/accounts", { maxRedirects: 0 });
      assert.ok([302, 303, 307, 401, 403].includes(probe.status()), `${label} denied the directory (${probe.status()})`);
      const mutate = await change(session, clientTarget.id, { disabled: true, reason: "Unauthorized probe of account governance" });
      assert.ok([302, 303, 307, 401, 403].includes(mutate.status()), `${label} cannot change accounts (${mutate.status()})`);
    }

    evidence.accountGovernanceStage = "role-change";
    const shortReason = await change(administrator, vaTarget.id, { role: "va_manager", reason: "short" });
    assert.equal(shortReason.status(), 422, `reason required (${shortReason.status()} ${await shortReason.text()})`);
    const badRole = await change(administrator, vaTarget.id, { role: "superuser", reason: "Synthetic invalid role request" });
    assert.equal(badRole.status(), 422, `unknown role refused (${badRole.status()} ${await badRole.text()})`);
    const elevate = await change(administrator, vaTarget.id, { role: "admin_operator", reason: "Synthetic privileged role request" });
    assert.deepEqual([elevate.status(), (await elevate.json()).error], [403, "PRIVILEGED_ACCOUNT_REQUIRES_FOUNDER"], "administrator cannot grant an administrator role");
    const promoted = await change(administrator, vaTarget.id, { role: "va_manager", reason: "Synthetic promotion to VA management" });
    assert.equal(promoted.status(), 200, `administrator promotion → ${promoted.status()} ${await promoted.text()}`);
    assert.deepEqual([(await promoted.json()).action, (await metadata(vaTarget.id)).role], ["ROLE_CHANGED", "va_manager"], "promotion persisted");
    const replay = await change(administrator, vaTarget.id, { role: "va_manager", reason: "Synthetic promotion to VA management" });
    assert.equal((await replay.json()).changed, false, "replay changes nothing");
    const selfChange = await administrator.get(origin + `/api/admin/accounts?q=${encodeURIComponent(credentials.get("administrator").email)}`, { maxRedirects: 0 });
    const selfId = (await selfChange.json()).accounts.find(row => row.self)?.id;
    assert.ok(selfId, "directory marks the caller's own account");
    assert.equal((await (await change(administrator, selfId, { role: "client", reason: "Synthetic self-change attempt" })).json()).error, "SELF_GOVERNANCE_FORBIDDEN", "self-change refused");
    const founderGrant = await change(founder, vaTarget.id, { role: "admin_operator", reason: "Synthetic founder-approved elevation" });
    assert.equal(founderGrant.status(), 200, `founder may grant an administrator role (${founderGrant.status()} ${await founderGrant.text()})`);
    assert.equal((await metadata(vaTarget.id)).role, "admin_operator", "founder grant persisted");
    assert.equal((await change(administrator, vaTarget.id, { disabled: true, reason: "Synthetic administrator disabling an administrator" })).status(), 403,
      "administrator cannot disable an administrator");

    evidence.accountGovernanceStage = "status-change";
    const before = await clientSession.session.get(origin + "/api/portal/me/tracking", { maxRedirects: 0 });
    assert.equal(before.status(), 200, `client active before disable (${before.status()})`);
    const disabled = await change(administrator, clientTarget.id, { disabled: true, reason: "Synthetic account suspension review" });
    assert.equal(disabled.status(), 200);
    const disabledBody = await disabled.json();
    assert.deepEqual([disabledBody.action, disabledBody.disabled], ["DISABLED", true]);
    assert.ok(disabledBody.sessions_ended >= 1, `the disabled account's sessions were ended (${disabledBody.sessions_ended})`);
    const after = await clientSession.session.get(origin + "/api/portal/me/tracking", { maxRedirects: 0 });
    assert.ok([302, 303, 307, 401, 403].includes(after.status()), `disabled client's existing session denied (${after.status()})`);
    const relogin = await signIn(clientTarget);
    const reloginProbe = await relogin.session.get(origin + "/api/portal/me/tracking", { maxRedirects: 0 });
    assert.ok(relogin.status !== 200 || [302, 303, 307, 401, 403].includes(reloginProbe.status()), "a disabled account cannot regain access by signing in again");
    assert.equal((await change(administrator, clientTarget.id, { disabled: false, reason: "Synthetic reinstatement after review" })).status(), 200);
    const reinstated = await signIn(clientTarget);
    assert.equal(reinstated.status, 200);
    assert.equal((await reinstated.session.get(origin + "/api/portal/me/tracking", { maxRedirects: 0 })).status(), 200, "reinstated account works again");

    evidence.accountGovernanceStage = "history";
    const history = await (await administrator.get(origin + `/api/admin/accounts/${clientTarget.id}`, { maxRedirects: 0 })).json();
    assert.deepEqual(history.events.map(e => e.action), ["DISABLED", "ENABLED"]);
    assert.ok(history.events.every(e => e.reason.length >= 10 && e.actor_id), "each change carries its actor and reason");
    const vaHistory = await (await founder.get(origin + `/api/admin/accounts/${vaTarget.id}`, { maxRedirects: 0 })).json();
    assert.deepEqual(vaHistory.events.map(e => `${e.prior_role}->${e.new_role}`), ["virtual_assistant->va_manager", "va_manager->admin_operator"]);
    const tamper = await admin.from("account_governance_events").update({ reason: "rewritten history entry" }).eq("target_id", clientTarget.id);
    assert.ok(tamper.error, "history cannot be rewritten even with the service role");
    const audited = sql(`select count(*) from public.audit_events where event_type like 'ACCOUNT_GOVERNANCE_%' and metadata->>'target_id' in ('${clientTarget.id}','${vaTarget.id}');`).trim();
    assert.equal(Number(audited), 4, "every governed change is in the audit log");

    evidence.accountGovernance = {
      directory: "founders and administrators only; VA and client denied; no metadata or secrets",
      roles: ["administrator promotes VA → VA management", "administrator cannot grant or act on administrator roles", "founder grants administrator", "unknown role and missing reason refused", "self-change refused", "replay is a no-op"],
      status: ["disable ends sessions and denies the live session", "re-sign-in does not restore access", "reinstatement restores access"],
      history: "immutable (service role refused), actor and reason per change, mirrored in audit_events",
      lastFounder: "isolated database test (tests/governedAccountAdministration.test.ts)",
      result: "PASS",
    };
  } finally {
    await Promise.allSettled(contexts.map(context => context.close()));
  }
}
