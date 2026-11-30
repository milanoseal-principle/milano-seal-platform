import { NextResponse } from "next/server";

/** Maps Alliance assignment RPC exceptions to safe HTTP responses. Unknown errors are 503. */
export function assignmentErrorResponse(error: { message?: string } | null | undefined): NextResponse {
  const code = String(error?.message ?? "");
  const map: Array<[string, number]> = [
    ["ASSIGNMENT_NOT_FOUND", 404],
    ["PARTNER_NOT_IN_GOOD_STANDING", 403],
    ["INVALID_ASSIGNMENT_TRANSITION", 409],
    ["CORRECTION_OPEN", 409],
    ["CORRECTION_ALREADY_OPEN", 409],
    ["NO_OPEN_CORRECTION", 409],
    ["ASSIGNMENT_NOTE_REQUIRED", 400],
    ["ASSIGNMENT_NOTE_TOO_LONG", 400],
    ["ASSIGNMENT_EVIDENCE_INVALID", 400],
    ["INVALID_ASSIGNMENT_REPORT", 400],
    ["INVALID_ASSIGNMENT_REVIEW", 400],
  ];
  for (const [needle, status] of map) if (code.includes(needle)) return NextResponse.json({ error: needle }, { status });
  return NextResponse.json({ error: "ASSIGNMENT_UPDATE_UNAVAILABLE" }, { status: 503 });
}
