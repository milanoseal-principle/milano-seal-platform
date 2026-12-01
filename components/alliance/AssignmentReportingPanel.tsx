"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { AlertCircle, CheckCircle2, Flag, MessageSquare, Upload } from "lucide-react";

// Partner reporting on one of its own assignments, rendered from the persisted
// operator_assignment_events history (/api/alliance/jobs/[id]/report). Progress, escalation and
// correction responses are JSON reports; evidence goes through the private evidence upload route.
// Nothing is kept as a browser-only record: every action reloads the persisted history.

type HistoryEvent = {
  id: string;
  actor_type: "partner" | "operator" | string;
  event_type: string;
  note: string | null;
  evidence_file_id: string | null;
  created_at: string;
};

const LABELS: Record<string, string> = {
  PROGRESS: "Progress update",
  EVIDENCE: "Evidence submitted",
  ESCALATION: "Escalated to operations",
  CORRECTION_REQUESTED: "Correction requested",
  CORRECTION_RESPONSE: "Correction response",
  REVIEWED: "Reviewed by operations",
};

const ERRORS: Record<string, string> = {
  ASSIGNMENT_NOTE_REQUIRED: "Add a short note before submitting.",
  ASSIGNMENT_NOT_ACTIVE: "This assignment is not active, so reports cannot be added.",
  INVALID_ASSIGNMENT_TRANSITION: "This assignment is not active, so reports cannot be added.",
  ASSIGNMENT_NOTE_TOO_LONG: "Keep the note under 1,000 characters.",
  PARTNER_NOT_IN_GOOD_STANDING: "Your Alliance profile is not in good standing. Contact operations.",
  NO_OPEN_CORRECTION: "There is no open correction request to answer.",
  FILE_REQUIRED: "Choose a file to upload.",
  UNSUPPORTED_FILE_TYPE: "Only PDF, JPEG or PNG files can be uploaded.",
  FILE_TOO_LARGE: "The file is larger than 25 MB.",
  DOCUMENT_PREFLIGHT_BLOCKED: "The file could not be read as a valid document. Export it again and retry.",
  UPLOAD_FAILED: "Secure storage is unavailable right now. Nothing was recorded; try again shortly.",
  EVIDENCE_RECORD_UNAVAILABLE: "The evidence record could not be created. Nothing was reported; try again shortly.",
  EVIDENCE_CUSTODY_NOT_CONFIRMED: "The report was recorded, but custody evidence was not confirmed. Contact operations before resubmitting.",
};
const errorText = (code?: string) => (code && ERRORS[code]) || "The report could not be recorded. Nothing was saved; try again.";
const ALLOWED = new Set(["application/pdf", "image/jpeg", "image/png"]);

export function AssignmentReportingPanel({ assignmentId, active }: { assignmentId: string; active: boolean }) {
  const noteId = useId();
  const fileId = useId();
  const [events, setEvents] = useState<HistoryEvent[] | null>(null);
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/alliance/jobs/${assignmentId}/report`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const body = (await response.json()) as { events: HistoryEvent[]; assignment: { correction_open: boolean } };
      setEvents(body.events);
      setCorrectionOpen(Boolean(body.assignment?.correction_open));
      setLoadError(false);
    } catch {
      setLoadError(true);
      setEvents((current) => current ?? []);
    }
  }, [assignmentId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function send(kind: "progress" | "escalation" | "evidence" | "correction_response") {
    setNotice(null);
    const trimmed = note.trim();
    const needsFile = kind === "evidence";
    if (!trimmed) return setNotice({ tone: "error", text: errorText("ASSIGNMENT_NOTE_REQUIRED") });
    if (needsFile && !file) return setNotice({ tone: "error", text: errorText("FILE_REQUIRED") });
    if (file && !ALLOWED.has(file.type)) return setNotice({ tone: "error", text: errorText("UNSUPPORTED_FILE_TYPE") });
    setPending(true);
    try {
      let response: Response;
      if (file && (kind === "evidence" || kind === "correction_response")) {
        const form = new FormData();
        form.set("kind", kind);
        form.set("note", trimmed);
        form.set("file", file);
        response = await fetch(`/api/alliance/jobs/${assignmentId}/evidence`, { method: "POST", body: form });
      } else {
        response = await fetch(`/api/alliance/jobs/${assignmentId}/report`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind, note: trimmed }),
        });
      }
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (response.status !== 201) {
        setNotice({ tone: "error", text: errorText(body.error) });
      } else {
        setNotice({ tone: "success", text: `${LABELS[kind.toUpperCase()] ?? "Report"} recorded.` });
        setNote("");
        setFile(null);
        setFileKey((k) => k + 1);
      }
    } catch {
      setNotice({ tone: "error", text: "The connection was interrupted. Check the history below before retrying." });
    } finally {
      setPending(false);
      await load();
    }
  }

  return (
    <section className="ap-card" aria-label="Assignment reporting">
      <div className="ap-card-header">
        <h3 className="ap-card-title">Reporting &amp; evidence</h3>
      </div>
      <div className="ap-card-body space-y-4">
        {correctionOpen ? (
          <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            Operations requested a correction. Answer it below; completion is blocked until it is resolved.
          </div>
        ) : null}

        {loadError ? <p role="alert" className="text-sm text-red-600">Reporting history is unavailable. Reload to retry.</p> : null}
        {events === null ? (
          <p role="status" className="text-sm text-gray-500">Loading history…</p>
        ) : events.length === 0 ? (
          <p className="text-sm text-gray-500">No reports on this assignment yet.</p>
        ) : (
          <ol className="space-y-2" aria-label="Reporting history">
            {events.map((event) => (
              <li key={event.id} className="rounded-lg border border-gray-200 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-gray-900">{LABELS[event.event_type] ?? event.event_type}</span>
                  <span className="text-xs text-gray-500">
                    {event.actor_type === "operator" ? "Operations" : "You"} · {new Date(event.created_at).toLocaleString()}
                  </span>
                </div>
                {event.note ? <p className="mt-1 text-gray-700">{event.note}</p> : null}
                {event.evidence_file_id ? <p className="mt-1 text-xs text-gray-500">Evidence file attached</p> : null}
              </li>
            ))}
          </ol>
        )}

        {active ? (
          <div className="space-y-3 border-t border-gray-100 pt-4">
            <div>
              <label htmlFor={noteId} className="text-xs font-medium text-gray-600">Note</label>
              <textarea
                id={noteId}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={3}
                maxLength={1000}
                className="mt-1 w-full rounded-lg border border-gray-200 p-2 text-sm"
                placeholder="What happened, what is next, or why this needs operations."
              />
            </div>
            <div>
              <label htmlFor={fileId} className="text-xs font-medium text-gray-600">Evidence file (PDF, JPEG or PNG, up to 25 MB)</label>
              <input
                key={fileKey}
                id={fileId}
                type="file"
                accept="application/pdf,image/jpeg,image/png"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="mt-1 block w-full text-sm"
              />
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <button type="button" disabled={pending} onClick={() => send("progress")} className="ap-btn ghost justify-center disabled:opacity-50">
                <MessageSquare size={14} /> Report progress
              </button>
              <button type="button" disabled={pending} onClick={() => send("evidence")} className="ap-btn ghost justify-center disabled:opacity-50">
                <Upload size={14} /> Submit evidence
              </button>
              {correctionOpen ? (
                <button type="button" disabled={pending} onClick={() => send("correction_response")} className="ap-btn primary justify-center disabled:opacity-50">
                  <CheckCircle2 size={14} /> Answer correction
                </button>
              ) : null}
              <button type="button" disabled={pending} onClick={() => send("escalation")} className="ap-btn ghost justify-center disabled:opacity-50">
                <Flag size={14} /> Escalate to operations
              </button>
            </div>
          </div>
        ) : null}
        <div aria-live="polite">
          {notice ? (
            <p role={notice.tone === "error" ? "alert" : "status"} className={`text-sm ${notice.tone === "error" ? "text-red-600" : "text-emerald-700"}`}>
              {notice.text}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
