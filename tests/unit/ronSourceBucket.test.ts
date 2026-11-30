import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveSourceBuckets } from "../../lib/ron/sourceBucket";

test("RON seeding reads each file's recorded upload bucket", () => {
  const buckets = resolveSourceBuckets(
    [
      { id: "portal", storage_path: "m/client-uploads/1.pdf" },
      { id: "intake", storage_path: "m/intake/2.pdf" },
      { id: "legacy", storage_path: "m/old.pdf" },
      { id: "tampered", storage_path: "m/x.pdf" },
    ],
    [
      { metadata: { document_id: "portal", storage_bucket: "documents" }, storage_path: "m/client-uploads/1.pdf" },
      { metadata: { document_id: "intake", storage_bucket: "deal-documents" }, storage_path: "m/intake/2.pdf" },
      { metadata: { document_id: "tampered", storage_bucket: "public-bucket" }, storage_path: "m/x.pdf" },
    ],
  );
  assert.equal(buckets.get("portal"), "documents");
  assert.equal(buckets.get("intake"), "deal-documents");
  assert.equal(buckets.get("legacy"), "deal-documents", "no version evidence keeps the legacy default");
  assert.equal(buckets.get("tampered"), "deal-documents", "only the two private source buckets are accepted");
});

test("a version for a different path does not redirect the bucket", () => {
  const buckets = resolveSourceBuckets(
    [{ id: "f", storage_path: "m/a.pdf" }],
    [{ metadata: { document_id: "f", storage_bucket: "documents" }, storage_path: "m/other.pdf" }],
  );
  assert.equal(buckets.get("f"), "deal-documents");
});
