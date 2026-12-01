"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { FormNotice, secondaryButtonClass } from "./ProfessionalFormPrimitives";

// Secure document submission on one attributed Matter. Every row shown comes from the persisted
// canonical document record via /api/professional/matters/[id]/documents; nothing is kept as a
// browser-only record. Review feedback appears only on the professional's own rejected versions.

type Submission = {
  id: string;
  file_name: string;
  mime_type: string;
  file_size_bytes: number;
  file_hash: string;
  approval_status: "pending_review" | "approved" | "rejected" | string;
  parent_version_id: string | null;
  notes: string | null;
  created_at: string;
};

const ACCEPT = "application/pdf,image/jpeg,image/png";
const ALLOWED = new Set(ACCEPT.split(","));
const MAX_BYTES = 20 * 1024 * 1024;

const ERRORS: Record<string, string> = {
  FILE_REQUIRED: "Choose a file to submit.",
  UNSUPPORTED_FILE_TYPE: "Only PDF, JPEG or PNG files can be submitted.",
  FILE_TOO_LARGE: "The file is larger than 20 MB.",
  DOCUMENT_PREFLIGHT_BLOCKED: "The file could not be read as a valid document. Export it again and resubmit.",
  ONLY_REJECTED_SUBMISSIONS_CAN_BE_CORRECTED: "Only a submission returned for correction can be replaced.",
  REPLACED_VERSION_NOT_FOUND: "That submission is no longer available for correction.",
  MATTER_CLOSED_FOR_SUBMISSIONS: "This Matter is closed for new submissions.",
  PROFESSIONAL_NOT_ACTIVE: "Your professional profile must be active to submit documents.",
  SAME_ORIGIN_REQUIRED: "The submission was refused. Reload the page and try again.",
};
const message = (code: string | undefined) =>
  (code && ERRORS[code]) || "The submission could not be completed. Nothing was recorded; try again.";

const STATUS: Record<string, { label: string; className: string }> = {
  pending_review: { label: "Pending review", className: "border-white/[0.12] text-white/70" },
  approved: { label: "Approved", className: "border-[#C6A65B]/40 text-[#C6A65B]" },
  rejected: { label: "Correction requested", className: "border-amber-400/35 text-amber-200" },
};

const size = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

function upload(matterId: string, form: FormData, onProgress: (fraction: number) => void) {
  return new Promise<{ status: number; body: { error?: string; version_id?: string } }>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", `/api/professional/matters/${matterId}/documents`);
    request.responseType = "json";
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    request.onload = () => resolve({ status: request.status, body: (request.response ?? {}) as { error?: string } });
    request.onerror = () => reject(new Error("NETWORK"));
    request.send(form);
  });
}

export function ProfessionalMatterDocuments({ matterId, matterReference }: { matterId: string; matterReference: string }) {
  const inputId = useId();
  const statusId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [submissions, setSubmissions] = useState<Submission[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [replaces, setReplaces] = useState<Submission | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/professional/matters/${matterId}/documents`, { cache: "no-store" });
      const body = (await response.json().catch(() => ({}))) as { submissions?: Submission[]; error?: string };
      if (!response.ok) throw new Error(body.error);
      setSubmissions(body.submissions ?? []);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error && e.message === "MATTER_CLOSED_FOR_SUBMISSIONS" ? message(e.message) : "Submission history is unavailable.");
      setSubmissions((current) => current ?? []);
    }
  }, [matterId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setResult(null);
    const file = fileInput.current?.files?.[0];
    if (!file) return setResult({ tone: "error", text: message("FILE_REQUIRED") });
    if (!ALLOWED.has(file.type)) return setResult({ tone: "error", text: message("UNSUPPORTED_FILE_TYPE") });
    if (file.size > MAX_BYTES) return setResult({ tone: "error", text: message("FILE_TOO_LARGE") });
    const form = new FormData(formElement);
    if (replaces) form.set("replaces_version_id", replaces.id);
    setProgress(0);
    try {
      const { status, body } = await upload(matterId, form, setProgress);
      if (status !== 201) {
        setResult({ tone: "error", text: message(body.error) });
        return;
      }
      setResult({ tone: "success", text: replaces ? "Corrected document submitted for review." : "Document submitted for review." });
      setReplaces(null);
      formElement.reset();
      await load();
    } catch {
      setResult({ tone: "error", text: "The connection was interrupted. Nothing was recorded unless it appears in the history below; try again." });
      await load();
    } finally {
      setProgress(null);
    }
  }

  const busy = progress !== null;
  return (
    <section aria-label={`Documents for ${matterReference}`} className="mt-5 border-t border-white/[0.07] pt-4">
      <h3 className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">Documents</h3>
      {loadError ? <FormNotice tone="error">{loadError}</FormNotice> : null}
      {submissions === null ? (
        <p role="status" className="mt-2 text-xs text-white/45">Loading submissions…</p>
      ) : submissions.length === 0 ? (
        <p className="mt-2 text-xs text-white/45">No documents submitted on this Matter yet.</p>
      ) : (
        <ol className="mt-3 grid gap-2" aria-label="Submission history">
          {submissions.map((row) => {
            const status = STATUS[row.approval_status] ?? { label: row.approval_status, className: "border-white/[0.12] text-white/70" };
            const corrected = submissions.some((other) => other.parent_version_id === row.id);
            return (
              <li key={row.id} className="rounded-xl border border-white/[0.07] p-3 text-xs">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="truncate text-sm text-white/85">{row.file_name}</p>
                    <p className="text-white/40">
                      {size(row.file_size_bytes)} · {new Date(row.created_at).toLocaleString()} ·{" "}
                      <span className="font-mono" title={row.file_hash}>SHA-256 {row.file_hash.slice(0, 12)}…</span>
                      {row.parent_version_id ? " · correction" : ""}
                    </p>
                  </div>
                  <span className={`inline-flex w-fit shrink-0 rounded-full border px-3 py-1 ${status.className}`}>{status.label}</span>
                </div>
                {row.approval_status === "rejected" && row.notes ? (
                  <p className="mt-2 text-amber-100/80">
                    <span className="text-white/40">Review feedback: </span>
                    {row.notes}
                  </p>
                ) : null}
                {row.approval_status === "rejected" && !corrected ? (
                  <button
                    type="button"
                    className={`${secondaryButtonClass} mt-2`}
                    onClick={() => {
                      setReplaces(row);
                      setResult(null);
                      fileInput.current?.focus();
                    }}
                    aria-describedby={statusId}
                  >
                    Submit corrected document
                  </button>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}

      <form onSubmit={submit} className="mt-3 grid gap-2" aria-busy={busy}>
        {replaces ? (
          <p id={statusId} className="text-xs text-amber-100/80">
            Correcting <span className="text-white/85">{replaces.file_name}</span>.{" "}
            <button type="button" className="underline underline-offset-2" onClick={() => setReplaces(null)}>Cancel correction</button>
          </p>
        ) : (
          <span id={statusId} className="sr-only">New submission</span>
        )}
        <label htmlFor={inputId} className="text-xs text-white/55">
          {replaces ? "Corrected file" : "Add a document"} (PDF, JPEG or PNG, up to 20 MB)
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            id={inputId}
            ref={fileInput}
            name="file"
            type="file"
            accept={ACCEPT}
            required
            disabled={busy}
            className="min-w-0 flex-1 text-xs text-white/70 file:mr-3 file:rounded-full file:border file:border-white/[0.12] file:bg-transparent file:px-3 file:py-1.5 file:text-white/80"
          />
          <input type="hidden" name="label" value={replaces ? "Corrected professional submission" : "Professional submission"} />
          <button type="submit" disabled={busy} className={secondaryButtonClass}>
            {busy ? "Uploading…" : replaces ? "Submit correction" : "Submit document"}
          </button>
        </div>
        {busy ? (
          <progress className="h-1 w-full" max={1} value={progress ?? 0} aria-label="Upload progress">
            {Math.round((progress ?? 0) * 100)}%
          </progress>
        ) : null}
        <div aria-live="polite">{result ? <FormNotice tone={result.tone}>{result.text}</FormNotice> : null}</div>
      </form>
    </section>
  );
}
