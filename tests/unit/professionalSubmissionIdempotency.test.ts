import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync("app/api/professional/matters/route.ts", "utf8");

test("professional submission completes the canonical intake's durable-token handshake", () => {
  assert.match(route, /if \(response\.status === 428\)/);
  assert.match(route, /response\.cookies\.get\(INTAKE_SUBMISSION_COOKIE\)\?\.value/);
  assert.match(route, /cookie: `\$\{INTAKE_SUBMISSION_COOKIE\}=\$\{token\}`/);
});

test("the retried submission carries the identical payload (same signed referral reference)", () => {
  assert.match(route, /const intakeBody = JSON\.stringify\(payload\);/);
  assert.equal((route.match(/createReferralReference\(/g) ?? []).length, 1, "one referral reference per professional request");
  assert.match(route, /body: intakeBody,/);
});

test("client identity headers are forwarded so public limits key on the real caller", () => {
  for (const header of ["x-forwarded-for", "x-real-ip", "user-agent"]) assert.ok(route.includes(`"${header}"`), header);
});
