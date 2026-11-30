// Server wrapper for the global identifier requirements authority
// (public.evaluate_identifier_requirement). Destinations are resolved through the canonical
// jurisdiction registry; an unresolved destination or a read failure yields governed review.
// Production release behavior is unchanged until a separate approval wires this into release.

import { resolveJurisdiction } from "@/lib/jurisdictions/registry";

export type IdentifierClassification = "REQUIRED" | "CONDITIONALLY_REQUIRED" | "NOT_REQUIRED" | "UNKNOWN" | "REVIEW_REQUIRED";
export type IdentifierReleaseEffect = "BLOCK_UNTIL_IDENTIFIER_VERIFIED" | "NO_IDENTIFIER_GATE" | "GOVERNED_REVIEW";

export interface IdentifierRequirementQuery {
  destination: string;
  identifierType: string;
  documentFamily?: string | null;
  transactionType?: string | null;
  receivingAuthority?: string | null;
  intendedUse?: string | null;
  applicantClass?: string | null;
  originJurisdiction?: string | null;
}

export interface IdentifierRequirementDecision {
  classification: IdentifierClassification;
  releaseEffect: IdentifierReleaseEffect;
  reasons: string[];
  policyKey: string | null;
  policyVersion: number | null;
  approvalStatus: string | null;
  sourceUrl: string | null;
  verifiedAt: string | null;
}

type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> };

const review = (reason: string): IdentifierRequirementDecision => ({
  classification: "UNKNOWN", releaseEffect: "GOVERNED_REVIEW", reasons: [reason],
  policyKey: null, policyVersion: null, approvalStatus: null, sourceUrl: null, verifiedAt: null,
});

export async function evaluateIdentifierRequirement(client: RpcClient, query: IdentifierRequirementQuery): Promise<IdentifierRequirementDecision> {
  const jurisdiction = resolveJurisdiction(query.destination);
  if (!jurisdiction) return review("DESTINATION_UNRESOLVED");
  const { data, error } = await client.rpc("evaluate_identifier_requirement", {
    p_destination_iso2: jurisdiction.iso2, p_identifier_type: query.identifierType,
    p_document_family: query.documentFamily ?? null, p_transaction_type: query.transactionType ?? null,
    p_receiving_authority: query.receivingAuthority ?? null, p_intended_use: query.intendedUse ?? null,
    p_applicant_class: query.applicantClass ?? null, p_origin_jurisdiction: query.originJurisdiction ?? null,
  });
  if (error || !data || typeof data !== "object") return review("REQUIREMENT_EVALUATION_UNAVAILABLE");
  const r = data as Record<string, unknown>;
  return {
    classification: r.classification as IdentifierClassification,
    releaseEffect: r.release_effect as IdentifierReleaseEffect,
    reasons: Array.isArray(r.reasons) ? (r.reasons as string[]) : [],
    policyKey: (r.policy_key as string | null) ?? null,
    policyVersion: (r.policy_version as number | null) ?? null,
    approvalStatus: (r.approval_status as string | null) ?? null,
    sourceUrl: (r.source_url as string | null) ?? null,
    verifiedAt: (r.verified_at as string | null) ?? null,
  };
}
