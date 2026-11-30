import { evaluatePaymentGate } from "@/lib/safety/payment-integrity";

export type FinancialProjection = {
  matterId: string;
  currency: string;
  approvedTotalCents: number;
  retainerObligationCents: number;
  verifiedRetainerCents: number;
  finalBalanceObligationCents: number;
  verifiedFinalBalanceCents: number;
  historicalGrossCollectionCents: number | null;
  invalidatedCollectionCents: number | null;
  validCollectionCents: number;
  outstandingCents: number;
  retainerSatisfied: boolean;
  financiallyCleared: boolean;
  financialException: boolean;
  replacementReviewRequired: boolean;
  instruction: { obligation: "retainer" | "final_balance"; url: string } | null;
};

type Settlement = {
  payment_reference: string;
  gross_amount: unknown;
  net_amount: unknown;
  fee_amount: unknown;
  currency: string;
  confirmation_result: unknown;
};

type ProviderAmounts = { providerFeeCents: number | null; providerNetPayoutCents: number | null };

export function minorUnits(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) return null;
  const result = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(result) ? result : null;
}

function wiseUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && ["wise.com", "www.wise.com", "transferwise.com", "www.transferwise.com"].includes(url.hostname)
      && !url.username && !url.password && !url.port ? url.href : null;
  } catch {
    return null;
  }
}

export function projectMatterFinance(row: Record<string, unknown>, settlements: Settlement[]): {
  projection: FinancialProjection;
  provider: ProviderAmounts;
} | null {
  const matterId = String(row.id ?? "");
  const currency = String(row.currency ?? "");
  const approvedTotalCents = minorUnits(row.final_total);
  const retainerObligationCents = minorUnits(row.invoice_retainer);
  const finalBalanceObligationCents = minorUnits(row.invoice_balance);
  if (!matterId || !row.quote_approved_at || !/^[A-Z]{3}$/.test(currency) ||
    approvedTotalCents === null || approvedTotalCents <= 0 || retainerObligationCents === null ||
    retainerObligationCents <= 0 || finalBalanceObligationCents === null ||
    retainerObligationCents + finalBalanceObligationCents !== approvedTotalCents) return null;

  const retainerSatisfied = minorUnits(row.amount_due) === retainerObligationCents &&
    evaluatePaymentGate({
      id: matterId, payment_confirmed: row.payment_confirmed === true,
      payment_status: String(row.payment_status ?? ""), payment_settlement_status: String(row.payment_settlement_status ?? ""),
      amount_due: Number(row.amount_due), amount_paid: Number(row.amount_paid),
    }) === "PAYMENT_CONFIRMED";
  const verifiedRetainerCents = retainerSatisfied ? retainerObligationCents : 0;
  const replacementReviewRequired = ["partially_refunded", "refunded", "reversed"].includes(String(row.balance_payment_status));
  const finalPaid = row.balance_payment_status === "paid" &&
    minorUnits(row.balance_amount_received) === finalBalanceObligationCents;
  const retainedBalance = minorUnits(row.balance_amount_received);
  const verifiedFinalBalanceCents = row.balance_paid_at && finalPaid ? finalBalanceObligationCents
    : row.balance_paid_at && row.balance_payment_status === "partially_refunded" &&
      retainedBalance !== null && retainedBalance < finalBalanceObligationCents ? retainedBalance : 0;

  const retainer = settlements.filter(item => item.payment_reference === row.wise_reference && item.currency === currency);
  const balance = settlements.filter(item => item.payment_reference === `${row.deal_id}-F` && item.currency === currency &&
    (item.confirmation_result as { obligation?: string } | null)?.obligation === "final_balance");
  const retainerEvidence = retainer.length === 1 && minorUnits(retainer[0].gross_amount) === retainerObligationCents ? retainer[0] : null;
  const balanceEvidence = balance.length === 1 && minorUnits(balance[0].gross_amount) === finalBalanceObligationCents ? balance[0] : null;
  const retainerInvalidated = ["refunded", "reversed", "voided", "chargeback", "charged_back"].some(
    status => status === row.payment_status || status === row.payment_settlement_status,
  );
  const historicalRetainer = retainerSatisfied || retainerEvidence ? retainerObligationCents : retainerInvalidated ? null : 0;
  const historicalBalance = balanceEvidence || verifiedFinalBalanceCents === finalBalanceObligationCents ? finalBalanceObligationCents
    : replacementReviewRequired || row.balance_paid_at ? null : 0;
  const historicalGrossCollectionCents = historicalRetainer === null || historicalBalance === null
    ? null : historicalRetainer + historicalBalance;
  const validCollectionCents = verifiedRetainerCents + verifiedFinalBalanceCents;
  const outstandingCents = approvedTotalCents - validCollectionCents;
  const financialException = replacementReviewRequired || retainerInvalidated || row.payment_settlement_status === "mismatch_review";
  const invalidatedCollectionCents = historicalGrossCollectionCents === null ? null
    : (replacementReviewRequired ? (historicalBalance ?? 0) - verifiedFinalBalanceCents : 0) +
      (retainerInvalidated ? historicalRetainer ?? 0 : 0);

  const providerRows = [retainerEvidence, balanceEvidence].filter(item => item !== null);
  const fees = providerRows.map(item => minorUnits(item.fee_amount));
  const payouts = providerRows.map(item => minorUnits(item.net_amount));
  const feesComplete = historicalGrossCollectionCents !== null && historicalGrossCollectionCents > 0 &&
    providerRows.reduce((total, item) => total + (minorUnits(item.gross_amount) ?? 0), 0) === historicalGrossCollectionCents &&
    providerRows.every((item, index) => fees[index] !== null && payouts[index] !== null &&
      fees[index] + payouts[index] === minorUnits(item.gross_amount));
  const finalLink = !financialException && retainerSatisfied && row.balance_payment_status === "pending"
    ? wiseUrl(row.balance_payment_link) : null;
  const retainerLink = !financialException && !retainerSatisfied && row.payment_status === "unpaid"
    ? wiseUrl(row.payment_link) : null;
  return {
    projection: {
      matterId, currency, approvedTotalCents, retainerObligationCents, verifiedRetainerCents,
      finalBalanceObligationCents, verifiedFinalBalanceCents, historicalGrossCollectionCents,
      invalidatedCollectionCents, validCollectionCents, outstandingCents, retainerSatisfied,
      financiallyCleared: retainerSatisfied && outstandingCents === 0 && !financialException,
      financialException, replacementReviewRequired,
      instruction: finalLink ? { obligation: "final_balance", url: finalLink }
        : retainerLink ? { obligation: "retainer", url: retainerLink } : null,
    },
    provider: {
      providerFeeCents: feesComplete ? fees.reduce<number>((sum, fee) => sum + (fee ?? 0), 0) : null,
      providerNetPayoutCents: feesComplete ? payouts.reduce<number>((sum, payout) => sum + (payout ?? 0), 0) : null,
    },
  };
}
