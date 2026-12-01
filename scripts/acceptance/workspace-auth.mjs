// Local authenticated workspace acceptance. Start a disposable Supabase CLI project first.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { exerciseCommercialCheckout } from "./commercial-checkout.mjs";
import { exerciseAccountGovernance } from "./account-governance.mjs";
import { exerciseVaTaskLifecycle } from "./va-task-lifecycle.mjs";
import { exerciseRevokedAccountDenial } from "./revoked-account-denial.mjs";
import { exerciseAllianceOperations } from "./alliance-operations.mjs";
import { exerciseProfessionalOperations } from "./professional-operations.mjs";
import { exerciseRonJourney, startSyntheticBlueNotary } from "./ron-journey.mjs";
import { exerciseItalyFulfillment } from "./italy-fulfillment.mjs";
import { exerciseItalyJourney, startSyntheticShippo } from "./italy-journey.mjs";
import { startSyntheticResend } from "./synthetic-resend.mjs";
import { exerciseNotificationDelivery, exerciseLifecycleNotificationCompletion } from "./notification-delivery.mjs";
import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";

const workspaces = [
  ["founder", "founder", "/dashboard/founder", "/dashboard/founder", "/portal/invoice"],
  ["administrator", "admin", "/dashboard/admin", "/dashboard/admin", "/portal/invoice"],
  ["operator", "execution_coordinator", "/dashboard", "/dashboard", "/portal/invoice"],
  ["alliance-management", "admin", "/dashboard/admin", "/dashboard/alliance/accounts", "/portal/invoice"],
  ["alliance-partner", "alliance_partner", "/alliance/dashboard", "/alliance/dashboard", "/dashboard/admin"],
  ["va-management", "va_manager", "/va/dashboard", "/va/dashboard", "/dashboard/admin"],
  ["virtual-assistant", "virtual_assistant", "/va/dashboard", "/va/dashboard", "/dashboard/admin"],
  ["professional", "professional", "/professional/matters", "/professional/matters", "/dashboard/admin"],
  ["client", "client", "/portal", "/portal", "/dashboard/admin"],
];

const commercialRoles = new Set(["founder", "operator", "client"]);
const commercialOnly = process.env.MILANO_ACCEPTANCE_COMMERCE_ONLY === "1";
const selectedWorkspaces = commercialOnly ? workspaces.filter(([label]) => commercialRoles.has(label)) : workspaces;

// Only the pinned disposable Docker project can receive fixture writes.
const project = process.env.MILANO_ACCEPTANCE_PROJECT_ID ?? "";
assert.equal(process.env.MILANO_ACCEPTANCE_MODE, "local");
assert.match(project, /^(?:acceptance|milano-acceptance-[a-z0-9-]+)$/);
const dbOrigin = new URL(process.env.API_URL);
assert.match(dbOrigin.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(dbOrigin.href, dbOrigin.origin + "/");
const appOrigin = "http://localhost:3187";
const dockerInspect = name => JSON.parse(execFileSync("docker", ["inspect", name], { encoding: "utf8" }))[0];
const database = dockerInspect(`supabase_db_${project}`);
const gateway = dockerInspect(`supabase_kong_${project}`);
assert.ok(database.State.Running && gateway.State.Running);
assert.ok(Object.values(gateway.NetworkSettings.Ports).flat().some(binding => binding?.HostPort === dbOrigin.port));
assert.ok(Object.keys(database.NetworkSettings.Networks).some(network =>
  network === `supabase_network_${project}` && gateway.NetworkSettings.Networks[network]));
for (const file of [".env", ".env.local", ".env.development", ".env.development.local"]) {
  assert.ok(!existsSync(file), `Use a checkout without ${file}`);
}
const serviceKey = process.env.SERVICE_ROLE_KEY ?? process.env.SECRET_KEY;
const anonKey = process.env.ANON_KEY ?? process.env.PUBLISHABLE_KEY;
assert.ok(serviceKey && anonKey);
const admin = createClient(dbOrigin.origin, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
const sql = input => execFileSync("docker", ["exec", "-i", database.Id, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-Atq"], {
  input, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"],
});
const evidence = {
  sourceSha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  environmentClass: "DISPOSABLE_LOOPBACK_SUPABASE",
  databaseIdentity: project,
  startedAt: new Date().toISOString(),
  suite: commercialOnly ? "authenticated-commercial-checkout" : "authenticated-workspaces-and-checkout",
  roles: [],
};
const proofFile = process.env.MILANO_ACCEPTANCE_RESULT ?? "/tmp/milano-workspace-acceptance.json";
const namespace = randomUUID();
const clientEmail = `client.${namespace}@example.invalid`;
const users = [];
const credentials = new Map();
const accountIds = new Map();
const operationalRoles = new Set(["administrator", "virtual-assistant", "va-management", "alliance-partner", "professional"]);
let browser;
let server;
let bucket;
let stage = "startup";
// Sanitized failure context: never credentials, cookies, tokens or form input.
const diag = { role: null, httpStatus: null, path: null };

// "development" (default) runs next dev; "production" builds and serves with
// next start so acceptance is not limited to dev-server compilation behavior.
const appMode = process.env.MILANO_ACCEPTANCE_APP_MODE ?? "development";
// next dev compiles heavy workspace pages on first visit; production keeps the 90 s bound.
const navTimeout = appMode === "development" ? 240_000 : 90_000;
assert.ok(["development", "production"].includes(appMode), "MILANO_ACCEPTANCE_APP_MODE must be development or production");

// Synthetic, per-run cron secret so acceptance can invoke the real reconcile job.
const cronSecret = randomUUID();
// Loopback BlueNotary double with per-run synthetic credentials; the app never
// reaches the real provider.
const blueNotary = await startSyntheticBlueNotary();
const shippo = await startSyntheticShippo();
// Loopback email provider: every notification send in this run reaches only this double.
const resend = await startSyntheticResend();
// Optional comma-separated operational stage filter for focused reruns; the
// default runs every stage.
const stageFilter = new Set((process.env.MILANO_ACCEPTANCE_STAGES ?? "").split(",").map(value => value.trim()).filter(Boolean));
const runs = name => stageFilter.size === 0 || stageFilter.has(name);

function appEnvironment() {
  return {
    CRON_SECRET: cronSecret,
    PATH: process.env.PATH,
    NEXT_PUBLIC_SUPABASE_URL: dbOrigin.origin,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    NEXT_PUBLIC_SITE_URL: appOrigin,
    NEXT_TELEMETRY_DISABLED: "1",
    MS_LOCAL_APPROVED_CHECKOUT: "true",
    NEXT_PUBLIC_WISE_HANDLE: "synthetic-acceptance",
    ...blueNotary.environment,
    ...shippo.environment,
    ...resend.environment,
  };
}

function buildApp() {
  // Loopback-only bindings are baked into the production bundle; no hosted
  // project or production origin can be reached from this build.
  execFileSync(process.execPath, ["scripts/generate-command-center-workbook-intelligence.mjs"], { stdio: "ignore" });
  execFileSync(process.execPath, ["scripts/build.mjs"], {
    env: { ...appEnvironment(), NODE_ENV: "production" }, stdio: "ignore", maxBuffer: 64 * 1024 * 1024,
  });
}

function startApp() {
  const command = appMode === "production" ? "start" : "dev";
  return spawn(process.execPath, ["node_modules/next/dist/bin/next", command, "--hostname", "127.0.0.1", "--port", "3187"], {
    env: { ...appEnvironment(), ...(appMode === "production" ? { NODE_ENV: "production" } : {}) }, stdio: "ignore",
  });
}

try {
  const alreadyListening = await fetch(appOrigin + "/api/health", { signal: AbortSignal.timeout(1500) }).catch(() => null);
  assert.equal(alreadyListening, null, "Acceptance application port is already in use");
  stage = "fresh-schema";
  assert.equal(sql("select to_regclass('public.deals') is null;").trim(), "t", "Use a fresh disposable database");
  assert.equal(sql("select count(*) from auth.users;").trim(), "0", "Use an empty disposable Auth directory");
  const prerequisites = JSON.parse(readFileSync("supabase/migration-replay-plan.json", "utf8")).fresh_database_prerequisites;
  const migrations = readdirSync("supabase/migrations").filter(file => file.endsWith(".sql")).sort();
  for (const file of [...prerequisites, ...migrations.filter(file => !prerequisites.includes(file))]) {
    try {
      sql(readFileSync(`supabase/migrations/${file}`, "utf8"));
    } catch {
      throw Error(`Canonical migration failed in disposable Postgres: ${file}`);
    }
  }
  evidence.migrationsApplied = migrations.length;
  sql("notify pgrst, 'reload schema';");

  // Schema-wide API-role exposure sweep: a public table the anon role can SELECT that has no row
  // level security, or an unconditional policy open to anon/public, is reachable with the public
  // key. Only the two deliberate exceptions may remain.
  stage = "api-role-exposure";
  const exposed = sql(`
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r','p') and has_table_privilege('anon', c.oid, 'SELECT')
      and (not c.relrowsecurity or exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
        and p.roles && array['public','anon']::name[] and coalesce(p.qual, p.with_check, 'true') = 'true'))
    order by 1;`).trim().split("\n").filter(Boolean);
  const allowedExposure = ["compliance_rules", "ux_learning_events"];
  assert.deepEqual(exposed.filter(name => !allowedExposure.includes(name)), [], "public tables reachable with the anon key");
  evidence.apiRoleExposure = { reachable: exposed, allowed: allowedExposure };

  stage = "private-storage";
  const bucketName = `acceptance-${namespace}`;
  const objectName = "synthetic-document.txt";
  const bucketCreated = await admin.storage.createBucket(bucketName, { public: false });
  assert.equal(bucketCreated.error, null);
  bucket = bucketName;
  const uploaded = await admin.storage.from(bucket).upload(objectName, "Synthetic acceptance fixture");
  assert.equal(uploaded.error, null);
  const anonymous = createClient(dbOrigin.origin, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const download = await anonymous.storage.from(bucket).download(objectName);
  assert.ok(download.error, "Anonymous request accessed the private fixture");
  evidence.privateStorageAnonymousDenial = true;

  evidence.appMode = appMode;
  if (appMode === "production") {
    stage = "application-build";
    // Iteration aid: reuse the previous production build when only acceptance scripts changed.
    // Recorded in the evidence; a reused-build run is never certification evidence.
    if (process.env.MILANO_ACCEPTANCE_REUSE_BUILD === "1" && existsSync(".next/BUILD_ID")) {
      evidence.buildReused = true;
    } else {
      buildApp();
    }
  }
  stage = "application-start";
  server = startApp();
  for (let attempt = 0; ; attempt++) {
    assert.ok(attempt < 90 && server.exitCode === null, "Isolated application failed to start");
    const health = await fetch(appOrigin + "/api/health", { signal: AbortSignal.timeout(2000) }).catch(() => null);
    if (health?.ok) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  if (appMode === "development") {
    // next dev compiles each route on first request; warm the entry routes so the first browser
    // login does not race compilation (the observed dev-only cold-start timeout).
    stage = "development-warmup";
    for (const path of ["/login", "/api/auth/login", "/dashboard", "/dashboard/founder", "/portal", "/api/portal/me"]) {
      await fetch(appOrigin + path, { redirect: "manual", signal: AbortSignal.timeout(300_000) }).catch(() => null);
    }
  }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, headless: true });
  stage = "intake-replay";
  const intake = await browser.newContext();
  let matterId;
  try {
    const token = await intake.request.get(appOrigin + "/api/intake/idempotency");
    assert.ok(token.ok(), "Intake token could not be created");
    const data = { name: "Acceptance Client", email: clientEmail, document_type: "affidavit", country: "United States" };
    const initial = await intake.request.post(appOrigin + "/api/intake", { data, timeout: 90000 });
    assert.ok(initial.ok(), `Intake failed with status ${initial.status()}`);
    // Discard the first successful body and submit the same request with the same cookie.
    await initial.dispose();
    const replay = await intake.request.post(appOrigin + "/api/intake", { data, timeout: 90000 });
    assert.ok(replay.ok(), `Intake replay failed with status ${replay.status()}`);
    const receipt = await replay.json();
    const persisted = await admin.from("deals").select("id,deal_id,payment_confirmed,quote_approved_at").eq("email", clientEmail).single();
    assert.equal(persisted.error, null, "Replay must produce one durable Matter");
    assert.equal(persisted.data.deal_id, receipt.deal_id);
    assert.equal(persisted.data.payment_confirmed, false);
    assert.equal(persisted.data.quote_approved_at, null);
    assert.equal(receipt.quote_state, "review_required");
    matterId = persisted.data.id;
    evidence.intakeReplayPersistedOnce = true;
  } finally {
    await intake.close();
  }

  for (const [label, role, home, target, denied] of selectedWorkspaces) {
    const result = { role: label, passedAssertions: 0, result: "FAIL" };
    Object.assign(diag, { role: label, httpStatus: null, path: null });
    evidence.roles.push(result);
    stage = "provision-user";
    const email = `${label}.${namespace}@example.invalid`;
    const password = randomUUID();
    const created = await admin.auth.admin.createUser({
      email, password, email_confirm: true, app_metadata: { role },
    });
    assert.ok(created.data.user?.id, "Isolated Auth user provisioning failed");
    users.push(created.data.user.id);
    if (commercialRoles.has(label) || operationalRoles.has(label)) credentials.set(label, { email, password });
    accountIds.set(label, created.data.user.id);
    if (process.env.MILANO_ACCEPTANCE_API_LOGIN_ONLY === "1") {
      // Journey-focused runs: real sign-in through the auth endpoint, no dashboard rendering.
      // Recorded in the evidence; never workspace certification.
      evidence.apiLoginOnly = true;
      const apiContext = await browser.newContext();
      try {
        const signedIn = await apiContext.request.post(appOrigin + "/api/auth/login", { headers: { origin: appOrigin }, data: { email, password }, maxRedirects: 0 });
        assert.equal(signedIn.status(), 200, "API sign-in");
        result.result = "PASS_API_LOGIN_ONLY";
      } finally {
        await apiContext.close();
      }
      continue;
    }
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    try {
      await context.route("**/*", route => {
        const origin = new URL(route.request().url()).origin;
        return origin === appOrigin || origin === dbOrigin.origin ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      page.on("framenavigated", frame => { if (frame === page.mainFrame()) diag.path = new URL(frame.url()).pathname; });
      page.on("response", response => {
        if (new URL(response.url()).pathname === "/api/auth/login") diag.httpStatus = response.status();
      });
      stage = "browser-login";
      let login;
      if (commercialOnly) {
        login = await context.request.post(appOrigin + "/api/auth/login", { data: { email, password }, maxRedirects: 0 });
        await page.goto(appOrigin + home, { waitUntil: "domcontentloaded", timeout: navTimeout });
      } else {
        await page.goto(appOrigin + "/login", { waitUntil: "domcontentloaded", timeout: navTimeout });
        await page.getByLabel("Email Address", { exact: true }).fill(email);
        await page.getByLabel("Password", { exact: true }).fill(password);
        [login] = await Promise.all([
          page.waitForResponse(response => new URL(response.url()).pathname === "/api/auth/login", { timeout: navTimeout }),
          page.getByRole("button", { name: "Continue Securely" }).click(),
        ]);
      }
      assert.equal(login.status(), 200);
      assert.equal((await login.json()).role, role);
      result.passedAssertions++;
      stage = "login-redirect";
      await page.waitForURL(url => url.pathname === home, { timeout: navTimeout });
      result.passedAssertions++;
      stage = "workspace-load";
      const response = await page.goto(appOrigin + target, { waitUntil: "domcontentloaded", timeout: navTimeout });
      diag.httpStatus = response?.status() ?? null;
      assert.equal(response?.status(), 200);
      assert.equal(new URL(page.url()).pathname, target);
      if (label === "founder") {
        await page.getByRole("heading", { name: "Founder Command Center", exact: true }).waitFor({ state: "visible" });
      }
      result.passedAssertions++;
      stage = "workspace-refresh";
      const refreshed = await page.reload({ waitUntil: "domcontentloaded", timeout: navTimeout });
      assert.equal(refreshed?.status(), 200);
      assert.equal(new URL(page.url()).pathname, target);
      if (label === "founder") {
        await page.getByRole("heading", { name: "Founder Command Center", exact: true }).waitFor({ state: "visible" });
      }
      result.passedAssertions++;
      stage = "cross-role-denial";
      const rejected = await context.request.get(appOrigin + denied, { maxRedirects: 0, timeout: navTimeout });
      assert.equal(rejected.status(), 307);
      assert.equal(new URL(rejected.headers().location, appOrigin).pathname, home);
      result.passedAssertions++;
      if (label === "client") {
        stage = "client-matter-visibility";
        const invoicePath = appOrigin + "/api/portal/me/invoice?deal_id=" + matterId;
        const invoice = await context.request.get(invoicePath, { maxRedirects: 0 });
        assert.equal(invoice.status(), 200);
        assert.equal((await invoice.json()).pricingStatus, "pending_review");
        const unrelatedPassword = randomUUID();
        const unrelated = await admin.auth.admin.createUser({
          email: `unrelated.${namespace}@example.invalid`,
          password: unrelatedPassword, email_confirm: true, app_metadata: { role: "client" },
        });
        assert.ok(unrelated.data.user?.id, "Unrelated client fixture could not be provisioned");
        users.push(unrelated.data.user.id);
        // Use real Auth and the application login endpoint for a separate cookie jar.
        // The password is generated independently and lives only in this process.
        const other = await browser.newContext();
        try {
          const session = await other.request.post(appOrigin + "/api/auth/login", {
            data: { email: unrelated.data.user.email, password: unrelatedPassword },
          });
          assert.equal(session.status(), 200);
          const forbidden = await other.request.get(invoicePath, { maxRedirects: 0 });
          assert.equal(forbidden.status(), 404);
          evidence.unrelatedClientInvoiceDenied = true;
        } finally {
          await other.close();
        }
      }
      result.result = "PASS";
    } finally {
      await context.close();
    }
  }
  stage = "provision-release-authority";
  const releaseEmail = `release-founder.${namespace}@example.invalid`;
  const releasePassword = randomUUID();
  const releaseUser = await admin.auth.admin.createUser({
    email: releaseEmail, password: releasePassword, email_confirm: true, app_metadata: { role: "founder_admin" },
  });
  assert.ok(releaseUser.data.user?.id);
  users.push(releaseUser.data.user.id);
  credentials.set("release-founder", { email: releaseEmail, password: releasePassword });
  accountIds.set("release-founder", releaseUser.data.user.id);
  if (credentials.has("administrator") && runs("account-governance")) {
    stage = "account-governance";
    await exerciseAccountGovernance({
      browser, origin: appOrigin, apiOrigin: dbOrigin.origin, admin, credentials, accountIds, evidence, users,
    });
  }
  // The development commercial stage asserts global founder-portfolio totals for its own Matter,
  // so it runs before corridor stages add their own accepted obligations and collections.
  if (appMode !== "production" && runs("commercial-checkout")) {
    stage = "commercial-checkout";
    await exerciseCommercialCheckout({ browser, origin: appOrigin, admin, matterId, credentials, evidence, namespace, sql });
  }
  if (credentials.has("virtual-assistant") && credentials.has("va-management") && runs("va-task-lifecycle")) {
    stage = "va-task-lifecycle";
    await exerciseVaTaskLifecycle({ browser, origin: appOrigin, admin, matterId, credentials, accountIds, evidence, users, cronSecret });
  }
  if (credentials.has("alliance-partner") && runs("alliance-operations")) {
    stage = "alliance-operations";
    await exerciseAllianceOperations({ browser, origin: appOrigin, admin, matterId, credentials, accountIds, evidence, users });
  }
  if (credentials.has("professional") && runs("professional-operations")) {
    stage = "professional-operations";
    await exerciseProfessionalOperations({ browser, origin: appOrigin, admin, matterId, credentials, accountIds, evidence, users });
  }
  // Uses the Alliance assignment notifications queued by alliance-operations.
  if (credentials.has("alliance-partner") && runs("alliance-operations") && runs("notification-delivery")) {
    stage = "notification-delivery";
    await exerciseNotificationDelivery({ browser, origin: appOrigin, admin, credentials, accountIds, evidence, resend, cronSecret });
  }
  // Corridor stages use their own Matters, so one failing does not hide the other's result. They run
  // after the professional stage: the public intake limiter is per client address and every stage
  // submits from loopback, so the professional handoff intakes must not follow the corridor intakes.
  const corridorFailures = [];
  for (const [name, exercise] of [
    ["ron-journey", () => exerciseRonJourney({ browser, origin: appOrigin, admin, credentials, accountIds, evidence, users, provider: blueNotary })],
    ["italy-fulfillment", () => exerciseItalyFulfillment({ browser, origin: appOrigin, admin, credentials, evidence, users })],
    ["italy-journey", () => exerciseItalyJourney({ browser, origin: appOrigin, admin, credentials, accountIds, evidence, users, shippo, appMode })],
  ]) {
    // A commerce-only run executes a corridor stage only when the stage filter names it explicitly.
    if (!runs(name) || (commercialOnly && stageFilter.size === 0)) continue;
    stage = name;
    try {
      await exercise();
    } catch (error) {
      corridorFailures.push({ name, error });
    }
  }
  if (corridorFailures.length) {
    stage = corridorFailures.map(failure => failure.name).join("+");
    throw corridorFailures[0].error;
  }
  if (runs("notification-delivery")) {
    stage = "notification-lifecycle";
    await exerciseLifecycleNotificationCompletion({ admin, evidence, resend, origin: appOrigin, cronSecret, browser });
  }
  if (!commercialOnly && runs("revoked-account-denial")) {
    stage = "revoked-account-denial";
    await exerciseRevokedAccountDenial({ browser, origin: appOrigin, admin, matterId, evidence, namespace, sql, users });
  }
  if (appMode === "production") {
    // A production build must keep the local synthetic checkout closed: the
    // approved-checkout surface is only enabled for isolated development or an
    // explicit hosted activation. Verify the gate instead of bypassing it.
    stage = "production-checkout-gate";
    const gateContext = await browser.newContext();
    try {
      const signedIn = await gateContext.request.post(appOrigin + "/api/auth/login", {
        headers: { origin: appOrigin }, data: credentials.get("client"), maxRedirects: 0,
      });
      assert.equal(signedIn.status(), 200);
      const offer = await gateContext.request.get(
        appOrigin + `/api/portal/me/policy-acceptance?surface=client_quote_acceptance&deal_id=${matterId}`, { maxRedirects: 0 });
      assert.equal(offer.status(), 404, "production build must not expose the local approved checkout");
      evidence.productionCheckoutGate = "closed_as_required";
    } finally {
      await gateContext.close();
    }
  }
  evidence.result = "PASS";
} catch (error) {
  evidence.result = "FAIL";
  evidence.failedStage = stage;
  evidence.failureContext = {
    stage, role: diag.role, loginHttpStatus: diag.httpStatus, navigationPath: diag.path,
    errorCategory: error?.name === "TimeoutError" ? "timeout"
      : error?.code === "ERR_ASSERTION" ? "assertion" : error instanceof Error ? error.name : "unknown",
    candidateSha: evidence.sourceSha,
  };
  // Exception messages from browser actions can contain credential-bearing input.
  // Retain only the explicitly generated migration diagnostic and current role.
  if (error instanceof Error && error.message.startsWith("Canonical migration failed")) {
    evidence.failedMigration = error.message;
  }
  // VA lifecycle and replacement-review browser steps carry only HTTP statuses,
  // selectors and synthetic text, never credentials.
  if ((stage === "va-task-lifecycle" || stage === "revoked-account-denial" || stage === "alliance-operations" || stage === "professional-operations" || stage === "notification-delivery" || stage === "notification-lifecycle" || stage === "account-governance" || evidence.commercialStage === "replacement-review-browser") && error instanceof Error) {
    evidence.failureMessage = error.message.split("\n")[0].slice(0, 300);
  }
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (bucket) {
    const emptied = await admin.storage.emptyBucket(bucket).catch(() => ({ error: true }));
    const removed = await admin.storage.deleteBucket(bucket).catch(() => ({ error: true }));
    if (emptied.error || removed.error) evidence.cleanupFailed = true;
  }
  for (const id of users.reverse()) {
    const removed = await admin.auth.admin.deleteUser(id).catch(() => ({ error: true }));
    if (removed.error) {
      evidence.cleanupFailed = true;
      process.exitCode = 1;
    }
  }
  if (server?.exitCode === null) {
    server.kill("SIGTERM");
    await once(server, "exit");
  }
  await blueNotary.close();
  await shippo.close();
  await resend.close();
  evidence.completedAt = new Date().toISOString();
  if (evidence.cleanupFailed) {
    evidence.result = "FAIL";
    process.exitCode = 1;
  }
  writeFileSync(proofFile, JSON.stringify(evidence, null, 2) + "\n", { mode: 0o600 });
  console.log(`Workspace authentication: ${evidence.result}; ${evidence.roles.filter(role => role.result === "PASS").length}/${selectedWorkspaces.length}; evidence: ${proofFile}`);
}
