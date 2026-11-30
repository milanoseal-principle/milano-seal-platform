import { NextResponse } from "next/server";

/** Maps va_task_* RPC exceptions to safe HTTP responses. Unknown errors are never a silent success. */
export function vaTransitionErrorResponse(error: { message?: string } | null | undefined): NextResponse {
  const code = String(error?.message ?? "");
  const map: Array<[string, number, string]> = [
    ["VA_TASK_NOT_FOUND", 404, "Task not found"],
    ["VA_TASK_NOT_ASSIGNED", 403, "Not assigned to this task"],
    ["VA_TASK_SELF_REVIEW", 403, "A task cannot be reviewed or reassigned by its assignee"],
    ["VA_TASK_STATE_CONFLICT", 409, "Task is not in a state that allows this action"],
    ["VA_TASK_NOTE_REQUIRED", 400, "A note is required for this action"],
    ["VA_TASK_NOTE_TOO_LONG", 400, "Note is too long"],
    ["VA_TASK_EVIDENCE_INVALID", 400, "Evidence must be a document on this task's Matter"],
    ["VA_TASK_ASSIGNEE_INVALID", 400, "Choose a different eligible VA"],
    ["VA_TASK_TRANSITION_INVALID", 400, "Unsupported action"],
  ];
  for (const [needle, status, message] of map) {
    if (code.includes(needle)) return NextResponse.json({ error: message, code: needle }, { status });
  }
  return NextResponse.json({ error: "Task system unavailable" }, { status: 503 });
}

export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return Boolean(origin) && origin === new URL(request.url).origin &&
    request.headers.get("sec-fetch-site") !== "cross-site";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
