import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireProfessional } from "@/lib/professional/server";
import { professionalCanSubmit } from "@/lib/professional/profile";
import { inspectDocumentPreflight, preflightColumns } from "@/lib/intelligence/execution-brain/documentPreflight";
import { persistUploadedVersion } from "@/lib/documents/versions";
import { appendLedger } from "@/lib/custodyLedger";
import { logActivity } from "@/lib/activity";
import { sameOrigin } from "@/lib/va/taskTransitionErrors";

export const runtime = "nodejs";

const ALLOWED_TYPES = new Set(["application/pdf", "image/jpeg", "image/png"]);
const MAX_BYTES = 20 * 1024 * 1024;
const SUBMISSION_FIELDS = "id,file_name,mime_type,file_size_bytes,file_hash,approval_status,parent_version_id,notes,created_at,metadata";

// A professional may act only on Matters attributed to its own active profile (canonical
// professional_profile_id, set by the governed handoff or professional submission). Any other
// Matter answers 404 so existence is not disclosed.
async function authorizedMatter(matterId: string) {
  const context = await requireProfessional();
  if (!context.ok) return { error: NextResponse.json({ error: context.error }, { status: context.status }) } as const;
  if (!professionalCanSubmit(context.profile)) return { error: NextResponse.json({ error: "PROFESSIONAL_NOT_ACTIVE" }, { status: 403 }) } as const;
  if (!z.string().uuid().safeParse(matterId).success) return { error: NextResponse.json({ error: "MATTER_NOT_FOUND" }, { status: 404 }) } as const;
  const admin = createAdminClient();
  const { data: matter, error } = await admin.from("deals").select("id,professional_profile_id,status").eq("id", matterId).maybeSingle();
  if (error) return { error: NextResponse.json({ error: "MATTER_UNAVAILABLE" }, { status: 503 }) } as const;
  if (!matter || matter.professional_profile_id !== context.profile.id) {
    return { error: NextResponse.json({ error: "MATTER_NOT_FOUND" }, { status: 404 }) } as const;
  }
  if (["completed", "dormant"].includes(String(matter.status))) {
    return { error: NextResponse.json({ error: "MATTER_CLOSED_FOR_SUBMISSIONS" }, { status: 409 }) } as const;
  }
  return { admin, context, matter } as const;
}

// GET /api/professional/matters/[id]/documents — the professional's own submission history on an
// attributed Matter (status and review notes only; no client uploads, storage paths or operator files).
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await authorizedMatter(id);
  if ("error" in auth) return auth.error;
  const { data, error } = await auth.admin.from("document_versions").select(SUBMISSION_FIELDS)
    .eq("matter_id", id).eq("stage", "intake_upload").contains("metadata", { source: "professional", professional_profile_id: auth.context.profile.id })
    .order("created_at", { ascending: true });
  if (error) return NextResponse.json({ error: "SUBMISSIONS_UNAVAILABLE" }, { status: 503 });
  const submissions = (data ?? []).map(({ metadata: _metadata, ...row }) => row);
  return NextResponse.json({ submissions }, { headers: { "Cache-Control": "private, no-store" } });
}

// POST /api/professional/matters/[id]/documents — secure upload into the canonical Matter document
// record: validated type and size, structural preflight, private storage at a content-addressed
// path, an immutable pending-review version, custody and activity evidence. A corrected submission
// names the rejected version it replaces (same professional, same Matter).
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  const { id } = await params;
  const auth = await authorizedMatter(id);
  if ("error" in auth) return auth.error;
  const { admin, context } = auth;

  let form: FormData;
  try { form = await request.formData(); } catch { return NextResponse.json({ error: "INVALID_FORM" }, { status: 400 }); }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: "FILE_REQUIRED" }, { status: 400 });
  if (!ALLOWED_TYPES.has(file.type)) return NextResponse.json({ error: "UNSUPPORTED_FILE_TYPE" }, { status: 415 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "FILE_TOO_LARGE" }, { status: 413 });
  const label = String(form.get("label") ?? "").trim().slice(0, 120) || "Professional submission";
  const replaces = String(form.get("replaces_version_id") ?? "").trim() || null;

  if (replaces) {
    if (!z.string().uuid().safeParse(replaces).success) return NextResponse.json({ error: "REPLACED_VERSION_INVALID" }, { status: 422 });
    const { data: prior } = await admin.from("document_versions").select("id,approval_status,metadata").eq("id", replaces).eq("matter_id", id).maybeSingle();
    if (!prior || prior.metadata?.source !== "professional" || prior.metadata?.professional_profile_id !== context.profile.id) {
      return NextResponse.json({ error: "REPLACED_VERSION_NOT_FOUND" }, { status: 404 });
    }
    if (prior.approval_status !== "rejected") return NextResponse.json({ error: "ONLY_REJECTED_SUBMISSIONS_CAN_BE_CORRECTED" }, { status: 409 });
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const preflight = await inspectDocumentPreflight({ bytes: new Uint8Array(bytes), mimeType: file.type, fileName: file.name });
  if (preflight.status === "BLOCKED") return NextResponse.json({ error: "DOCUMENT_PREFLIGHT_BLOCKED" }, { status: 409 });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const safeName = file.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "document";
  const storagePath = `${id}/professional/${context.profile.id}/${sha256}/${safeName}`;

  const stored = await admin.storage.from("documents").upload(storagePath, bytes, { contentType: file.type, upsert: false });
  if (stored.error && !/already exists|duplicate/i.test(stored.error.message)) return NextResponse.json({ error: "UPLOAD_FAILED" }, { status: 503 });

  const { data: fileRow, error: fileError } = await admin.from("files").insert({
    deal_id: id, filename: file.name, name: label, storage_path: storagePath, file_path: storagePath, file_type: file.type,
    mime_type: file.type, file_size: file.size, size_bytes: file.size, category: "professional-upload", uploaded_by: context.email,
    ...preflightColumns(preflight),
  }).select("id").single();
  if (fileError || !fileRow) return NextResponse.json({ error: "DOCUMENT_RECORD_UNAVAILABLE" }, { status: 503 });

  let versionId: string;
  try {
    versionId = await persistUploadedVersion(admin, {
      matterId: id, path: storagePath, bucket: "documents", bytes: new Uint8Array(bytes), mime: file.type, name: file.name.slice(0, 200),
      matterId: id, path: storagePath, bucket: "documents", bytes: new Uint8Array(bytes), mime: file.type, name: label,
      actor: context.userId, documentId: String(fileRow.id), parentId: replaces, source: "professional", professionalProfileId: context.profile.id,
    });
  } catch {
    return NextResponse.json({ error: "VERSION_EVIDENCE_NOT_CONFIRMED" }, { status: 503 });
  }

  const custody = await appendLedger({
    deal_id: id, event: "DOC_RECEIVED", actor_type: "system", actor_id: context.userId,
    notes: "Professional document submission received for review.",
    metadata: { source: "professional", professional_profile_id: context.profile.id, document_version_id: versionId, sha256, replaces_version_id: replaces },
    idempotency_key: `professional-submission:${versionId}`,
  });
  if (!custody) return NextResponse.json({ error: "UPLOAD_CUSTODY_NOT_CONFIRMED", version_id: versionId }, { status: 503 });
  await logActivity({ deal_id: id, actor: context.userId, action: "professional_document_submitted",
    detail: replaces ? "Corrected professional document submitted" : "Professional document submitted",
    meta: { document_version_id: versionId, replaces_version_id: replaces } }).catch(() => undefined);

  return NextResponse.json({ ok: true, version_id: versionId, sha256, status: "pending_review", corrected: Boolean(replaces) }, { status: 201 });
}
