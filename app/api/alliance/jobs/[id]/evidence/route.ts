import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { inspectDocumentPreflight, preflightColumns } from "@/lib/intelligence/execution-brain/documentPreflight";
import { requireAllianceAssignmentAccess } from "@/lib/alliance/partnerRequest";
import { assignmentErrorResponse } from "@/lib/alliance/assignmentReportErrors";
import { appendLedger } from "@/lib/custodyLedger";
import { logActivity } from "@/lib/activity";
import { isUuid, sameOrigin } from "@/lib/va/taskTransitionErrors";

export const runtime = "nodejs";

const ALLOWED_TYPES = new Set(["application/pdf", "image/jpeg", "image/png"]);
const MAX_BYTES = 25 * 1024 * 1024;
const KINDS = new Set(["evidence", "correction_response"]);

// POST /api/alliance/jobs/[id]/evidence — the bound partner uploads an evidence file for its own
// active assignment. The file is stored privately against the assignment's Matter and recorded as
// a canonical file row; the report itself goes through partner_assignment_report (same standing,
// ownership, state and same-Matter checks as a JSON report). Nothing is released or approved here.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  const context = await requireAllianceAssignmentAccess();
  if ("error" in context) return context.error;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "ASSIGNMENT_NOT_FOUND" }, { status: 404 });
  const { admin, profileId, userId } = context;

  const { data: assignment } = await admin.from("operator_assignments")
    .select("id,operator_id,deal_id,assignment_status,correction_open").eq("id", id).maybeSingle();
  if (!assignment || assignment.operator_id !== profileId) return NextResponse.json({ error: "ASSIGNMENT_NOT_FOUND" }, { status: 404 });
  if (!["accepted", "in_progress"].includes(String(assignment.assignment_status))) {
    return NextResponse.json({ error: "ASSIGNMENT_NOT_ACTIVE" }, { status: 409 });
  }

  // Refusals the report RPC would raise are checked before any bytes are stored.
  let form: FormData;
  try { form = await req.formData(); } catch { return NextResponse.json({ error: "INVALID_FORM" }, { status: 400 }); }
  const kind = String(form.get("kind") ?? "evidence");
  if (!KINDS.has(kind)) return NextResponse.json({ error: "INVALID_ASSIGNMENT_REPORT" }, { status: 400 });
  if (kind === "correction_response" && !assignment.correction_open) return NextResponse.json({ error: "NO_OPEN_CORRECTION" }, { status: 409 });
  const note = String(form.get("note") ?? "").trim();
  if (!note) return NextResponse.json({ error: "ASSIGNMENT_NOTE_REQUIRED" }, { status: 400 });
  if (note.length > 1000) return NextResponse.json({ error: "ASSIGNMENT_NOTE_TOO_LONG" }, { status: 400 });
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: "FILE_REQUIRED" }, { status: 400 });
  if (!ALLOWED_TYPES.has(file.type)) return NextResponse.json({ error: "UNSUPPORTED_FILE_TYPE" }, { status: 415 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "FILE_TOO_LARGE" }, { status: 413 });

  const bytes = Buffer.from(await file.arrayBuffer());
  const preflight = await inspectDocumentPreflight({ bytes: new Uint8Array(bytes), mimeType: file.type, fileName: file.name });
  if (preflight.status === "BLOCKED") return NextResponse.json({ error: "DOCUMENT_PREFLIGHT_BLOCKED" }, { status: 409 });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const matterId = String(assignment.deal_id);
  const safeName = file.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "evidence";
  const storagePath = `${matterId}/alliance/${profileId}/${sha256}/${safeName}`;
  const stored = await admin.storage.from("documents").upload(storagePath, bytes, { contentType: file.type, upsert: false });
  if (stored.error && !/already exists|duplicate/i.test(stored.error.message)) return NextResponse.json({ error: "UPLOAD_FAILED" }, { status: 503 });

  const { data: fileRow, error: fileError } = await admin.from("files").insert({
    deal_id: matterId, filename: file.name, name: "Alliance partner evidence", storage_path: storagePath, file_path: storagePath,
    file_type: file.type, mime_type: file.type, file_size: file.size, size_bytes: file.size, category: "alliance-evidence",
    uploaded_by: `alliance:${profileId}`, ...preflightColumns(preflight),
  }).select("id").single();
  if (fileError || !fileRow) return NextResponse.json({ error: "EVIDENCE_RECORD_UNAVAILABLE" }, { status: 503 });

  const { data: eventId, error } = await admin.rpc("partner_assignment_report", {
    p_assignment: id, p_profile: profileId, p_kind: kind, p_note: note, p_evidence_file: fileRow.id,
  });
  if (error) return assignmentErrorResponse(error);

  const custody = await appendLedger({
    deal_id: matterId, event: "DOC_RECEIVED", actor_type: "system", actor_id: userId,
    notes: "Alliance partner evidence received for operator review.",
    metadata: { source: "alliance", operator_profile_id: profileId, assignment_id: id, assignment_event_id: eventId, file_id: fileRow.id, sha256 },
    idempotency_key: `alliance-evidence:${eventId}`,
  });
  if (!custody) return NextResponse.json({ error: "EVIDENCE_CUSTODY_NOT_CONFIRMED", event_id: eventId }, { status: 503 });
  await logActivity({
    deal_id: matterId, actor: `alliance:${profileId}`, action: `alliance_assignment_${kind}`,
    detail: `Alliance partner ${kind.replace("_", " ")} recorded with evidence file`,
    meta: { assignment_id: id, assignment_event_id: eventId, file_id: fileRow.id, sha256 },
  });
  return NextResponse.json({ ok: true, event_id: eventId, file_id: fileRow.id, sha256 }, { status: 201 });
}
