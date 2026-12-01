// Assignment-time Alliance coverage: an operator may receive a Matter only inside its verified
// licensed territory and, for notarial work, with a current commission. Unresolved facts block the
// assignment (governed review); nothing is inferred from names, addresses or availability.

const STATES: Record<string, string> = {
  AL: "alabama", AK: "alaska", AZ: "arizona", AR: "arkansas", CA: "california", CO: "colorado", CT: "connecticut",
  DE: "delaware", DC: "district of columbia", FL: "florida", GA: "georgia", HI: "hawaii", ID: "idaho", IL: "illinois",
  IN: "indiana", IA: "iowa", KS: "kansas", KY: "kentucky", LA: "louisiana", ME: "maine", MD: "maryland",
  MA: "massachusetts", MI: "michigan", MN: "minnesota", MS: "mississippi", MO: "missouri", MT: "montana",
  NE: "nebraska", NV: "nevada", NH: "new hampshire", NJ: "new jersey", NM: "new mexico", NY: "new york",
  NC: "north carolina", ND: "north dakota", OH: "ohio", OK: "oklahoma", OR: "oregon", PA: "pennsylvania",
  RI: "rhode island", SC: "south carolina", SD: "south dakota", TN: "tennessee", TX: "texas", UT: "utah",
  VT: "vermont", VA: "virginia", WA: "washington", WV: "west virginia", WI: "wisconsin", WY: "wyoming",
};
const BY_NAME = new Map(Object.entries(STATES).map(([code, name]) => [name, code]));

/** "FL", "Florida", "US-FL", "Sarasota, Florida", "Sarasota, FL" → "FL"; anything else → null. */
export function usStateCode(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const candidates = [raw, raw.replace(/^US-/i, ""), raw.split(",").at(-1)?.trim() ?? ""];
  for (const candidate of candidates) {
    const upper = candidate.toUpperCase();
    if (STATES[upper]) return upper;
    const byName = BY_NAME.get(candidate.toLowerCase().replace(/\s+/g, " "));
    if (byName) return byName;
  }
  return null;
}

export interface CoverageOperator {
  state?: string | null;
  secondary_states?: string[] | null;
  notary_commission_expires?: string | null;
}

export interface CoverageMatter {
  execution_truth?: Record<string, unknown> | null;
  origin_state?: string | null;
}

export type CoverageBlocker =
  | "EXECUTION_JURISDICTION_UNRESOLVED"
  | "OUTSIDE_OPERATOR_COVERAGE"
  | "COMMISSION_EXPIRATION_UNVERIFIED"
  | "COMMISSION_EXPIRED";

export function evaluateAssignmentCoverage(operator: CoverageOperator, matter: CoverageMatter, now: Date = new Date()) {
  const truth = matter.execution_truth ?? {};
  const executionState =
    usStateCode(truth.notary_jurisdiction) ?? usStateCode(truth.execution_location) ?? usStateCode(truth.signer_location);
  const covered = [operator.state, ...(operator.secondary_states ?? [])].map(usStateCode).filter((code): code is string => Boolean(code));
  const blockers: CoverageBlocker[] = [];
  if (!executionState) blockers.push("EXECUTION_JURISDICTION_UNRESOLVED");
  else if (!covered.includes(executionState)) blockers.push("OUTSIDE_OPERATOR_COVERAGE");
  if (truth.notarization_requirement === "required") {
    const expires = operator.notary_commission_expires ? Date.parse(operator.notary_commission_expires) : NaN;
    if (!Number.isFinite(expires)) blockers.push("COMMISSION_EXPIRATION_UNVERIFIED");
    else if (expires <= now.getTime()) blockers.push("COMMISSION_EXPIRED");
  }
  return { eligible: blockers.length === 0, blockers, executionState, coveredStates: covered };
}

/** Parses the assign_dispatch_request() refusal "OPERATOR_COVERAGE_REQUIRED:<a>,<b>" into blockers. */
export function coverageRefusalFromError(message: unknown): string[] | null {
  const match = /OPERATOR_COVERAGE_REQUIRED:([A-Z_,]+)/.exec(String(message ?? ""));
  return match ? match[1].split(",").filter(Boolean) : null;
}
