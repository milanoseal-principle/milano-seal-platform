import type { FinancialProjection } from "@/lib/financial/projection";

export function MatterFinanceSummary({ projection, provider }: {
  projection: FinancialProjection;
  provider?: { providerFeeCents: number | null; providerNetPayoutCents: number | null };
}) {
  const format = new Intl.NumberFormat("en-US", { style: "currency", currency: projection.currency });
  const money = (amount: number | null) => amount === null ? "Unavailable" : format.format(amount / 100);
  const amounts: Array<[string, number | null]> = [
    ["Approved total", projection.approvedTotalCents],
    ["Verified retainer", projection.verifiedRetainerCents],
    ["Valid final-balance credit", projection.verifiedFinalBalanceCents],
    ["Historical gross collected", projection.historicalGrossCollectionCents],
    ["Refunded or reversed", projection.invalidatedCollectionCents],
    ["Valid collection", projection.validCollectionCents],
    ["Outstanding", projection.outstandingCents],
  ];
  if (provider) amounts.push(
    ["Original provider fees", provider.providerFeeCents],
    ["Original provider net payouts", provider.providerNetPayoutCents],
  );
  return (
    <section aria-label="Financial summary" className="my-5 rounded-lg border border-current/20 p-4">
      <h2 className="mb-3 text-sm font-semibold">Financial summary</h2>
      <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
        {amounts.map(([label, amount]) => (
          <div className="flex justify-between gap-3 text-sm" key={label}>
            <dt>{label}</dt><dd className="tabular-nums">{money(amount)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-sm">
        {projection.financiallyCleared ? "Fully paid and financially cleared."
          : projection.replacementReviewRequired ? "A coordinator must review the adjusted balance before another payment can be requested."
          : projection.financialException ? "A coordinator must review the payment evidence."
          : projection.instruction?.obligation === "final_balance" ? "The final balance is ready to pay."
          : projection.retainerSatisfied ? "Retainer verified. Your coordinator will confirm the next payment step."
          : "Retainer settlement is required."}
      </p>
      {projection.instruction?.obligation === "final_balance" && (
        <a className="mt-2 inline-block min-h-11 py-2 text-sm underline" href={projection.instruction.url}
          target="_blank" rel="noopener noreferrer">Pay final balance with Wise</a>
      )}
    </section>
  );
}
