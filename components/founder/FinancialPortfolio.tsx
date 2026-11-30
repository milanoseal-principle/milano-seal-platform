import type { summarizeFinancialPortfolio } from "@/lib/financial/portfolio";

export function FinancialPortfolio({ snapshot }: { snapshot: ReturnType<typeof summarizeFinancialPortfolio> | null }) {
  return (
    <section aria-labelledby="financial-portfolio" className="rounded-2xl border border-white/10 p-5">
      <h2 id="financial-portfolio" className="text-lg font-semibold">Financial portfolio</h2>
      <p className="mt-1 text-sm text-white/65">Current approved split-payment Matters, grouped by currency.</p>
      {!snapshot ? <p className="mt-4">Financial totals are unavailable.</p>
        : snapshot.currencies.length === 0 ? <p className="mt-4">No approved obligations with complete pricing evidence.</p>
        : snapshot.currencies.map(totals => {
          const formatter = new Intl.NumberFormat("en-US", { style: "currency", currency: totals.currency });
          const amounts: Array<[string, number | null]> = [
            ["Approved obligations", totals.approvedCents], ["Accepted obligations", totals.acceptedCents],
            ["Outstanding accepted receivables", totals.outstandingCents], ["Historical gross collections", totals.historicalCents],
            ["Valid collections", totals.validCents], ["Verified final-balance refunds", totals.refundCents],
            ["Verified final-balance reversals", totals.reversalCents], ["Original provider fees", totals.feeCents],
            ["Original provider net payouts", totals.payoutCents],
          ];
          return <div key={totals.currency} className="mt-5 rounded-lg border border-white/10 p-4">
            <h3 className="font-semibold">{totals.currency}</h3>
            <dl className="mt-3 grid gap-2 sm:grid-cols-2">
              {amounts.map(([label, value]) => <div key={label} className="flex justify-between gap-3 text-sm">
                <dt>{label}</dt><dd className="tabular-nums">{value === null ? "Unavailable" : formatter.format(value / 100)}</dd>
              </div>)}
              {[
                ["Financially cleared", totals.cleared], ["Financially uncleared", totals.uncleared],
                ["Post-release exceptions", totals.postReleaseExceptions], ["Replacement reviews", totals.replacementReviews],
              ].map(([label, value]) => <div key={label} className="flex justify-between gap-3 text-sm"><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
          </div>;
        })}
      {Boolean(snapshot?.unavailableMatters) && <p className="mt-3 text-sm text-white/65">{snapshot?.unavailableMatters} approved Matters have incomplete pricing evidence and are excluded.</p>}
    </section>
  );
}
