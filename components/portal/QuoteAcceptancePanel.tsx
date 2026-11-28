"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

interface InvoiceTerms {
  totalCents: number;
  discountCents: number;
  retainerCents: number;
  finalBalanceCents: number;
  currency: string;
  quoteVersion: string | null;
}

interface Offer {
  matter_id: string;
  quote_id: string;
  quote_version: string;
  terms_id: string;
  terms_version: string;
  terms_sha256: string;
  total_cents: number;
  discount_cents: number;
  retainer_cents: number;
  final_balance_cents: number;
  currency: string;
}

interface Receipt {
  acceptance_id: string;
  accepted_at: string;
}

type Review = { offer: Offer; terms: string; receipt?: Receipt };

const endpoint = "/api/portal/me/policy-acceptance";
const surface = "client_quote_acceptance";
const buttonClass = "min-h-11 rounded-md border border-[#C6A55A]/40 px-4 text-sm text-[#E6D39B] disabled:opacity-40";

function isReceipt(value: unknown): value is Receipt {
  if (!value || typeof value !== "object") return false;
  const receipt = value as Partial<Receipt>;
  return typeof receipt.acceptance_id === "string" && receipt.acceptance_id.length > 0
    && typeof receipt.accepted_at === "string" && Number.isFinite(Date.parse(receipt.accepted_at));
}

function money(cents: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
}

export function QuoteAcceptancePanel({ matterId, invoice, refreshInvoice, refreshPortal }: {
  matterId: string; invoice: InvoiceTerms; refreshInvoice: () => void; refreshPortal: () => Promise<void> | void;
}) {
  const [revision, setRevision] = useState(0);
  const [review, setReview] = useState<Review | null>(null);
  const [checked, setChecked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState(false);
  const [error, setError] = useState("");
  const activeRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const options = { cache: "no-store" as const, signal: controller.signal };
    async function read() {
      try {
        const response = await fetch(`${endpoint}?surface=${surface}&deal_id=${encodeURIComponent(matterId)}`, options);
        if (!response.ok) throw Error("The approved quote is unavailable. Refresh before accepting.");
        const { data: offer, receipt } = await response.json() as { data: Offer; receipt?: unknown };
        if (!offer || offer.matter_id !== matterId || !offer.quote_id || !offer.terms_id) {
          throw Error("The approved quote could not be matched to this Matter.");
        }
        const termsResponse = await fetch(`/api/policy/active/${encodeURIComponent(offer.terms_id)}`, options);
        if (!termsResponse.ok) throw Error("The approved terms are unavailable. Refresh before accepting.");
        const terms = await termsResponse.json();
        if (terms.id !== offer.terms_id || terms.policy_type !== "TERMS_OF_SERVICE"
          || terms.version !== offer.terms_version
          || terms.content_sha256 !== offer.terms_sha256 || typeof terms.content !== "string" || !terms.content.trim()) {
          throw Error("The terms changed. Refresh and review the current version.");
        }
        if (!controller.signal.aborted) {
          setReview({ offer, terms: terms.content, receipt: isReceipt(receipt) ? receipt : undefined });
        }
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "The quote is unavailable.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void read();
    return () => {
      controller.abort();
      activeRequest.current?.abort();
    };
  }, [matterId, revision]);

  const offer = review?.offer;
  const matches = offer && offer.total_cents === invoice.totalCents
    && offer.discount_cents === invoice.discountCents && offer.retainer_cents === invoice.retainerCents
    && offer.final_balance_cents === invoice.finalBalanceCents && offer.currency === invoice.currency
    && offer.quote_version === invoice.quoteVersion;

  function reload(message = "") {
    setReview(null);
    setPrepared(false);
    setChecked(false);
    setLoading(true);
    setError(message);
    setRevision((value) => value + 1);
  }

  async function accept() {
    if (!review || !offer || !matches || !checked || review.receipt || activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ surface, deal_id: matterId, offer }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (response.status === 409) {
        refreshInvoice();
        reload("The quote or terms changed. Review the current offer and confirm again.");
        return;
      }
      if (!response.ok) throw Error("Acceptance could not be confirmed. Retry the same offer.");
      const { data } = await response.json();
      if (controller.signal.aborted) return;
      if (!isReceipt(data)) throw Error("The receipt could not be confirmed. Retry the same offer.");
      setReview({ ...review, receipt: data });
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Retry the same offer.");
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function prepareRetainer() {
    if (!review?.receipt || !matches || activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/deals/${encodeURIComponent(matterId)}/pay`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paymentType: "retainer", quoteVersion: review.offer.quote_version }), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (response.status === 409) {
        refreshInvoice();
        reload("The retainer requires review. Check the current quote before continuing.");
        return;
      }
      if (!response.ok) throw Error("The retainer instructions are unavailable. Retry the same request.");
      const instruction = await response.json();
      if (controller.signal.aborted) return;
      if (!instruction.paymentUrl || instruction.currency !== invoice.currency
        || Math.round(Number(instruction.amount) * 100) !== invoice.retainerCents) {
        throw Error("The retainer instruction did not match this offer.");
      }
      await refreshPortal();
      if (!controller.signal.aborted) setPrepared(true);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Retry the same request.");
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section aria-label="Quote confirmation" className="mt-5 min-w-0 space-y-4 rounded-xl border border-[#C6A55A]/25 bg-[#C6A55A]/[0.04] p-4 sm:p-6">
      <h2 className="font-serif text-xl text-white">Confirm your quote</h2>
      {error && <p role="alert" className="text-sm text-amber-200">{error}</p>}
      {loading && <p role="status" className="text-sm text-white/65">Loading the approved offer and terms…</p>}
      {!loading && !review && <button type="button" className={buttonClass} onClick={() => reload()}>Refresh quote</button>}
      {review && !matches && <div role="status" className="space-y-2 text-sm text-amber-200">
        <p>The invoice has changed. Refresh it before accepting.</p>
        <button type="button" className={buttonClass} onClick={() => { refreshInvoice(); reload(); }}>Refresh invoice and quote</button>
      </div>}
      {review && matches && <>
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm text-white/80">
          <dt>Total</dt><dd>{money(review.offer.total_cents, review.offer.currency)}</dd>
          <dt>Approved discount</dt><dd>{money(review.offer.discount_cents, review.offer.currency)}</dd>
          <dt>50% retainer</dt><dd>{money(review.offer.retainer_cents, review.offer.currency)}</dd>
          <dt>Remaining balance</dt><dd>{money(review.offer.final_balance_cents, review.offer.currency)}</dd>
        </dl>
        <p className="break-words text-xs text-white/55">Quote version {review.offer.quote_version}</p>
        {review.receipt ? <div role="status" className="space-y-2 text-sm text-white/80">
          <p className="font-semibold text-emerald-300">Quote accepted</p>
          <p>Accepted <time dateTime={review.receipt.accepted_at}>{new Date(review.receipt.accepted_at).toLocaleString()}</time></p>
          <p className="break-all">Receipt {review.receipt.acceptance_id}</p>
          {prepared ? <Link href="/portal/payment" className="inline-flex min-h-11 items-center text-[#E6D39B] underline">Continue to retainer</Link>
            : <button type="button" className={buttonClass} disabled={busy} onClick={() => void prepareRetainer()}>
              {busy ? "Preparing instructions…" : "Prepare retainer instructions"}
            </button>}
        </div> : <>
          <div role="region" aria-label={`Terms version ${review.offer.terms_version}`} tabIndex={0} className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded border border-white/15 p-3 text-sm leading-6 text-white/75">
            <p className="mb-2 font-semibold">Terms version {review.offer.terms_version}</p>
            {review.terms}
          </div>
          <label className="flex min-h-11 items-center gap-3 text-sm text-white/85">
            <input type="checkbox" checked={checked} disabled={busy} onChange={(event) => setChecked(event.target.checked)} />
            I accept this quote and the terms shown above.
          </label>
          <button type="button" className={buttonClass} disabled={!checked || busy} onClick={() => void accept()}>
            {busy ? "Recording acceptance…" : "Accept quote"}
          </button>
        </>}
      </>}
    </section>
  );
}
