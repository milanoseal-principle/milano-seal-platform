import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function exerciseAccountGovernance({ browser, origin, admin, credentials, accountIds, evidence, users, apiOrigin }) {
  const path = "/api/admin/accounts";
  const dashboard = "/dashboard/admin/accounts";
  const subject = { email: `governance.${randomUUID()}@example.invalid`, password: randomUUID() };
  const created = await admin.auth.admin.createUser({
    ...subject, email_confirm: true, app_metadata: { role: "operator" },
  });
  assert.ok(created.data.user?.id, "Disposable account provisioning failed");
  const account = created.data.user.id;
  users.push(account);

  const contexts = [];
  let lastPage = null;
  async function contextFor(viewport) {
    const context = await browser.newContext({ viewport, serviceWorkers: "block" });
    contexts.push(context);
    await context.route("**/*", route => {
      const target = new URL(route.request().url()).origin;
      return target === origin || target === apiOrigin ? route.continue() : route.abort();
    });
    return context;
  }
  async function signIn(context, accountCredentials) {
    const response = await context.request.post(origin + "/api/auth/login", {
      headers: { origin }, data: accountCredentials, maxRedirects: 0,
    });
    assert.equal(response.status(), 200, "Real disposable Auth sign-in");
  }
  async function edit(context, data, sentOrigin = origin) {
    return context.request.post(origin + path, { headers: { origin: sentOrigin }, data });
  }

  const initial = { expectedRole: "operator", expectedDisabled: false, role: "operator", disabled: true, reason: "Acceptance disable" };
  try {
    const desktop = await contextFor({ width: 1280, height: 800 });
    const mobile = await contextFor({ width: 390, height: 844 });
    const staff = await contextFor();
    assert.equal((await staff.request.get(origin + path)).status(), 401);
    await Promise.all([
      signIn(desktop, credentials.get("release-founder")),
      signIn(mobile, credentials.get("administrator")),
      signIn(staff, subject),
    ]);

    assert.equal((await staff.request.get(origin + path)).status(), 403);
    const founderId = accountIds.get("release-founder");
    assert.equal((await edit(desktop, { ...initial, account: founderId })).status(), 403, "Self-governance must be refused");
    assert.equal((await edit(mobile, { ...initial, account: founderId })).status(), 403, "Administrator cannot disable a founder");
    assert.equal((await edit(mobile, { ...initial, account, role: "founder_admin" })).status(), 403, "Administrator cannot promote a founder");
    assert.equal((await edit(desktop, { ...initial, account }, "https://example.invalid")).status(), 403, "Cross-origin edit must be refused");
    assert.equal((await staff.request.get(origin + "/api/dashboard/pipeline")).status(), 200, "Subject session is active");

    async function openAccount(context) {
      const page = await context.newPage();
      lastPage = page;
      await page.goto(origin + dashboard);
      // The shell top bar also renders the active nav label as a heading; wait for the page's own.
      await page.locator('xpath=//h1[normalize-space()="Account governance"][not(contains(@class,"ms-os-topbar__title"))]').waitFor();
      await page.getByRole("button", { name: subject.email }).click();
      await page.getByRole("heading", { name: subject.email }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "Account review must fit the viewport");
      return page;
    }

    const desktopPage = await openAccount(desktop);
    await desktopPage.getByLabel("Disable platform access").check();
    await desktopPage.getByLabel("Reason for change").fill(initial.reason);
    await desktopPage.getByRole("button", { name: "Save access change" }).click();
    await desktopPage.getByText(/Change recorded/).waitFor();
    const retry = await edit(desktop, { ...initial, account });
    assert.equal(retry.status(), 200);
    assert.deepEqual(await retry.json(), { changed: false });
    assert.equal((await staff.request.get(origin + "/api/dashboard/pipeline")).status(), 403, "An existing session must lose operator access");

    const mobilePage = await openAccount(mobile);
    await mobilePage.getByText(initial.reason, { exact: true }).waitFor();
    const conflict = await edit(mobile, { ...initial, account, disabled: false, role: "virtual_assistant" });
    assert.equal(conflict.status(), 409, "A stale form cannot overwrite access");
    await mobilePage.getByLabel("Disable platform access").uncheck();
    await mobilePage.getByLabel("Role", { exact: true }).selectOption("virtual_assistant");
    await mobilePage.getByLabel("Reason for change").fill("Acceptance reactivation and role change");
    await mobilePage.getByRole("button", { name: "Save access change" }).click();
    await mobilePage.getByText(/Change recorded/).waitFor();
    await mobilePage.getByRole("button", { name: "Reload account" }).click();
    await mobilePage.getByText("virtual_assistant · Active", { exact: true }).waitFor();
    assert.equal((await staff.request.get(origin + "/api/dashboard/pipeline")).status(), 403, "Old operator session must honor the new role");

    const record = await desktop.request.get(origin + path + "?account=" + account);
    assert.equal(record.status(), 200);
    const review = await record.json();
    assert.deepEqual(review.accounts.map(({ id, role, disabled, banned }) => ({ id, role, disabled, banned })),
      [{ id: account, role: "virtual_assistant", disabled: false, banned: false }]);
    assert.deepEqual(review.history.map(entry => [entry.actor_id, entry.previous_disabled, entry.resulting_disabled]),
      [[accountIds.get("administrator"), true, false], [founderId, false, true]]);
    const { data } = await admin.auth.admin.getUserById(account);
    assert.equal(data.user?.app_metadata.role, "virtual_assistant");
    assert.equal(data.user?.app_metadata.disabled, false);
    evidence.accountGovernance = {
      result: "PASS", realSupabaseAuth: true, renderedViewports: ["1280x800", "390x844"],
      auditEntries: review.history.length, staleSessionRefused: true, retryIdempotent: true, staleChangeRefused: true,
    };
  } catch (error) {
    evidence.accountGovernanceFailure = lastPage
      ? { url: lastPage.url(), text: (await lastPage.innerText("body").catch(() => "")).replace(/\s+/g, " ").slice(-1500) }
      : null;
    throw error;
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
}
