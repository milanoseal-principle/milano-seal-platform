import { z } from "zod";

// Governed document translation (migration 20261130150000). The database functions enforce
// lineage, stale-state refusal and QC separation; this module validates requests and maps
// refusals to stable HTTP responses without exposing database text.

const language = z.string().trim().toLowerCase().regex(/^[a-z]{2}$/);
export const openTranslationSchema = z.object({
  source_version_id: z.string().uuid(),
  source_language: language,
  target_language: language,
  translation_type: z.enum(["certified", "sworn", "simple"]),
  requirement_basis: z.enum(["RECEIVING_AUTHORITY_REQUIREMENT", "CLIENT_REQUEST", "OPERATOR_REVIEW"]),
  requirement_rule_id: z.string().uuid().nullable().default(null),
}).strict();

export const TRANSLATION_STATUSES = ["REQUESTED", "ASSIGNED", "SUBMITTED", "QC_PASSED", "QC_FAILED", "CANCELLED"] as const;
export const transitionTranslationSchema = z.object({
  action: z.enum(["assign", "submit", "qc_pass", "qc_fail", "cancel"]),
  expected_status: z.enum(TRANSLATION_STATUSES),
  translator_reference: z.string().trim().max(200).optional(),
  translated_version_id: z.string().uuid().optional(),
  reason: z.string().trim().max(1000).optional(),
}).strict();

const REFUSALS: Record<string, number> = {
  TRANSLATION_SOURCE_NOT_IN_MATTER: 404,
  TRANSLATION_JOB_NOT_FOUND: 404,
  TRANSLATION_VERSION_NOT_IN_MATTER: 404,
  STALE_TRANSLATION_JOB: 409,
  INVALID_TRANSLATION_TRANSITION: 409,
  TRANSLATION_LINEAGE_REQUIRED: 409,
  TRANSLATION_IDENTICAL_TO_SOURCE: 409,
  TRANSLATION_VERSION_CHANGED: 409,
  TRANSLATION_QC_SEPARATION_REQUIRED: 403,
  TRANSLATION_SOURCE_IS_TRANSLATION: 422,
  TRANSLATION_REQUIREMENT_RULE_REQUIRED: 422,
  TRANSLATION_REQUIREMENT_RULE_INVALID: 422,
  TRANSLATOR_REFERENCE_REQUIRED: 422,
  TRANSLATION_QC_REASON_REQUIRED: 422,
  TRANSLATION_CANCEL_REASON_REQUIRED: 422,
  TRANSLATION_ACTION_INVALID: 422,
};

export function translationRefusal(error: { message?: string; code?: string } | null): { status: number; code: string } {
  const message = String(error?.message ?? "");
  const code = Object.keys(REFUSALS).find((key) => message.includes(key));
  if (code) return { status: REFUSALS[code], code };
  if (error?.code === "23514") return { status: 422, code: "TRANSLATION_REQUEST_INVALID" };
  return { status: 503, code: "TRANSLATION_UNAVAILABLE" };
}
