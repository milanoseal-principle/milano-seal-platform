import { test } from "node:test";
import assert from "node:assert/strict";
import { openTranslationSchema, transitionTranslationSchema, translationRefusal } from "../../lib/translation/jobs";

test("translation requests are strict and normalize language codes", () => {
  const parsed = openTranslationSchema.parse({
    source_version_id: "00000000-0000-4000-8000-000000000001", source_language: "EN", target_language: "it",
    translation_type: "certified", requirement_basis: "CLIENT_REQUEST",
  });
  assert.deepEqual([parsed.source_language, parsed.requirement_rule_id], ["en", null]);
  assert.equal(openTranslationSchema.safeParse({ ...parsed, actor: "spoofed" }).success, false, "no caller-supplied actor");
  assert.equal(openTranslationSchema.safeParse({ ...parsed, target_language: "ita" }).success, false);
  assert.equal(transitionTranslationSchema.safeParse({ action: "approve", expected_status: "SUBMITTED" }).success, false);
});

test("database refusals map to stable codes without leaking database text", () => {
  assert.deepEqual(translationRefusal({ message: "TRANSLATION_QC_SEPARATION_REQUIRED" }), { status: 403, code: "TRANSLATION_QC_SEPARATION_REQUIRED" });
  assert.deepEqual(translationRefusal({ message: "STALE_TRANSLATION_JOB" }), { status: 409, code: "STALE_TRANSLATION_JOB" });
  assert.deepEqual(translationRefusal({ code: "23514", message: "new row violates check constraint" }), { status: 422, code: "TRANSLATION_REQUEST_INVALID" });
  assert.deepEqual(translationRefusal({ message: "connection reset" }), { status: 503, code: "TRANSLATION_UNAVAILABLE" });
});
