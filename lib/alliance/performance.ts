// Alliance partner performance computed only from persisted records (operator_assignments and the
// append-only operator_assignment_events). Every figure is ACTUAL or UNKNOWN; nothing is
// estimated, scored or inferred. Rates are null (UNKNOWN) when there is no decided assignment.

export interface PerformanceAssignmentRow {
  id: string;
  assignment_status: string;
  created_at: string;
  updated_at: string;
}

export interface PerformanceEventRow {
  assignment_id: string;
  event_type: string;
  actor_type: string;
}

type Figure<T> = { value: T; status: "ACTUAL" | "UNKNOWN"; basis: string };
const actual = <T,>(value: T, basis: string): Figure<T> => ({ value, status: "ACTUAL", basis });
const unknown = (basis: string): Figure<null> => ({ value: null, status: "UNKNOWN", basis });

export function computePartnerPerformance(assignments: PerformanceAssignmentRow[], events: PerformanceEventRow[]) {
  const count = (status: string) => assignments.filter((a) => a.assignment_status === status).length;
  const completed = count("completed");
  const declined = count("declined");
  const cancelled = count("cancelled");
  const decided = completed + declined;
  const eventCount = (type: string, actor?: string) =>
    events.filter((e) => e.event_type === type && (!actor || e.actor_type === actor)).length;
  const completionHours = assignments
    .filter((a) => a.assignment_status === "completed")
    .map((a) => (Date.parse(a.updated_at) - Date.parse(a.created_at)) / 3_600_000)
    .filter((h) => Number.isFinite(h) && h >= 0)
    .sort((x, y) => x - y);
  const median = completionHours.length
    ? completionHours.length % 2
      ? completionHours[(completionHours.length - 1) / 2]
      : (completionHours[completionHours.length / 2 - 1] + completionHours[completionHours.length / 2]) / 2
    : null;

  return {
    assignments_total: actual(assignments.length, "operator_assignments rows"),
    active: actual(count("offered") + count("accepted") + count("in_progress"), "offered, accepted or in progress"),
    completed: actual(completed, "assignment_status completed"),
    declined: actual(declined, "assignment_status declined"),
    cancelled: actual(cancelled, "assignment_status cancelled"),
    completion_rate: decided ? actual(Math.round((completed / decided) * 1000) / 1000, "completed / (completed + declined)") : unknown("no decided assignment"),
    corrections_requested: actual(eventCount("CORRECTION_REQUESTED", "operator"), "operator correction requests"),
    corrections_answered: actual(eventCount("CORRECTION_RESPONSE", "partner"), "partner correction responses"),
    escalations: actual(eventCount("ESCALATION", "partner"), "partner-initiated escalations"),
    evidence_submissions: actual(eventCount("EVIDENCE", "partner"), "partner evidence reports"),
    median_completion_hours:
      median === null
        ? unknown("no completed assignment")
        : actual(Math.round(median * 10) / 10, "assignment created → final status change (no separate completion timestamp is stored)"),
  };
}
