// Resolves the private storage bucket that holds a Matter file's source bytes.
//
// `files` rows carry no bucket column. Each upload path records the bucket on the
// file's intake document_versions row (metadata.document_id → files.id,
// metadata.storage_bucket): the client portal and /api/upload store in
// "documents", the public intake upload in "deal-documents". Seeding RON
// documents with a fixed bucket made portal-uploaded files unreadable when the
// operator sent them to the provider.

export const SOURCE_BUCKETS = ["documents", "deal-documents"] as const;
export type SourceBucket = (typeof SOURCE_BUCKETS)[number];
const LEGACY_DEFAULT: SourceBucket = "deal-documents";

export interface IntakeVersionRow {
  metadata?: { document_id?: unknown; storage_bucket?: unknown } | null;
  storage_path?: string | null;
}

export function resolveSourceBuckets(
  files: ReadonlyArray<{ id: string; storage_path?: string | null }>,
  versions: ReadonlyArray<IntakeVersionRow>,
): Map<string, SourceBucket> {
  const result = new Map<string, SourceBucket>();
  for (const file of files) {
    const version = versions.find(
      (row) => String(row.metadata?.document_id ?? "") === file.id && (!row.storage_path || !file.storage_path || row.storage_path === file.storage_path),
    );
    const recorded = String(version?.metadata?.storage_bucket ?? "");
    result.set(file.id, (SOURCE_BUCKETS as readonly string[]).includes(recorded) ? (recorded as SourceBucket) : LEGACY_DEFAULT);
  }
  return result;
}
