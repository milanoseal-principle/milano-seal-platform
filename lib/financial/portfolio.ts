import { minorUnits, projectMatterFinance } from "./projection";

export type FinanceEvidence = {
  matter_id: string;
  event_type: string;
  metadata: unknown;
  new_value: unknown;
};

type MatterFinance = NonNullable<ReturnType<typeof projectMatterFinance>>;

export function summarizeFinancialPortfolio(matters: Array<{
  row: Record<string, unknown>;
  finance: MatterFinance | null;
  evidence: FinanceEvidence[];
}>) {
  const groups = new Map<string, ReturnType<typeof currencyTotals>>();
  let unavailableMatters = 0;

  for (const { row, finance, evidence } of matters) {
    if (!finance) {
      unavailableMatters++;
      continue;
    }
    const { projection: p, provider } = finance;
    const totals = groups.get(p.currency) ?? currencyTotals(p.currency);
    groups.set(p.currency, totals);
    totals.approvedCents += p.approvedTotalCents;
    const accepted = evidence.some(event => {
      if (event.event_type !== "canonical_quote_accepted") return false;
      const value = event.new_value as Record<string, unknown> | null;
      return value?.matter_id === p.matterId && value.currency === p.currency &&
        Number(value.total_cents) === p.approvedTotalCents &&
        Number(value.retainer_cents) === p.retainerObligationCents &&
        Number(value.final_balance_cents) === p.finalBalanceObligationCents &&
        Date.parse(String(value.quote_version)) === Date.parse(String(row.quote_approved_at));
    });
    if (accepted) {
      totals.acceptedCents += p.approvedTotalCents;
      totals.outstandingCents += p.outstandingCents;
    }
    totals.validCents += p.validCollectionCents;
    totals.historicalCents = addKnown(totals.historicalCents, p.historicalGrossCollectionCents);
    if (p.historicalGrossCollectionCents !== 0) {
      totals.feeCents = addKnown(totals.feeCents, provider.providerFeeCents);
      totals.payoutCents = addKnown(totals.payoutCents, provider.providerNetPayoutCents);
      totals.hasCollections = true;
    }
    totals.cleared += Number(p.financiallyCleared);
    totals.uncleared += Number(!p.financiallyCleared);
    totals.replacementReviews += Number(p.replacementReviewRequired);
    totals.postReleaseExceptions += Number(evidence.some(e => e.event_type === "WISE_FINAL_BALANCE_POST_RELEASE_EXCEPTION"));

    for (const event of evidence) {
      if (!["WISE_FINAL_BALANCE_INVALIDATED", "WISE_FINAL_BALANCE_POST_RELEASE_EXCEPTION"].includes(event.event_type)) continue;
      const facts = event.metadata as { kind?: string; currency?: string; amount?: unknown } | null;
      if (facts?.currency !== p.currency) continue;
      if (facts.kind === "refund") totals.refundCents = addKnown(totals.refundCents, minorUnits(facts.amount));
      if (facts.kind === "reversal") totals.reversalCents = addKnown(totals.reversalCents, minorUnits(facts.amount));
    }
  }
  return {
    unavailableMatters,
    currencies: [...groups.values()].sort((a, b) => a.currency.localeCompare(b.currency))
      .map(({ hasCollections, ...totals }) => ({
        ...totals,
        feeCents: hasCollections ? totals.feeCents : null,
        payoutCents: hasCollections ? totals.payoutCents : null,
      })),
  };
}

function addKnown(left: number | null, right: number | null) {
  return left === null || right === null ? null : left + right;
}

function currencyTotals(currency: string) {
  return {
    currency, approvedCents: 0, acceptedCents: 0, outstandingCents: 0, validCents: 0,
    historicalCents: 0 as number | null, feeCents: 0 as number | null, payoutCents: 0 as number | null,
    refundCents: 0 as number | null, reversalCents: 0 as number | null, hasCollections: false,
    cleared: 0, uncleared: 0, replacementReviews: 0, postReleaseExceptions: 0,
  };
}
