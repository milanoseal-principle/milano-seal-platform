"use server";

import { revalidatePath } from "next/cache";
import { Resend } from "resend";
import { z } from "zod";
import { requireDashboardAccess } from "@/lib/dashboardAuth";
import { RESEND_NOTIFICATION_TAG } from "@/lib/notifications/deliveryTruth";
import { retryCanonicalNotification } from "@/lib/notifications/transactionalEmailAlerts";
import { createAdminClient } from "@/lib/supabase/admin";

const uuid = z.string().uuid();

export async function manageNotification(
  notificationId: string,
  _previous: string,
  form: FormData,
): Promise<string> {
  await requireDashboardAccess();
  if (!uuid.safeParse(notificationId).success) return "Invalid notification.";

  const action = form.get("operation");
  if (action === "retry") {
    const result = await retryCanonicalNotification(notificationId);
    revalidatePath("/dashboard/notifications");
    return result === "attempted"
      ? "The retry was attempted. Review the current delivery evidence below."
      : "This notification is unavailable for retry. Review its current evidence and retry time.";
  }

  if (action !== "refresh" && action !== "reconcile") return "Invalid action.";
  const admin = createAdminClient();
  const { data: row, error } = await admin.from("notifications")
    .select("id,recipient_email,provider_message_id,delivery_status")
    .eq("id", notificationId).eq("channel", "email").eq("provider", "resend").maybeSingle();
  if (error || !row) return "Notification evidence is unavailable.";

  const reconciling = action === "reconcile";
  if (reconciling && (row.delivery_status !== "unknown" || row.provider_message_id)) {
    return "This notification no longer needs provider correlation.";
  }

  const parsed = uuid.safeParse(reconciling ? form.get("providerId") : row.provider_message_id);
  if (!parsed.success) return "A valid Resend message ID is required.";
  const key = process.env.RESEND_API_KEY;
  if (!key) return "Resend retrieval is unavailable.";

  try {
    const { data: email } = await new Resend(key).emails.get(parsed.data);
    if (!email || email.id !== parsed.data || !row.recipient_email || email.to?.length !== 1
      || email.to[0].trim().toLowerCase() !== row.recipient_email.trim().toLowerCase()) {
      return "Resend evidence could not be matched to this notification.";
    }

    if (!reconciling) {
      return `Resend currently reports: ${email.last_event.replaceAll("_", " ")}. The audit record shows signed delivery evidence when received.`;
    }

    const tags = email.tags?.filter((tag) => tag.name === RESEND_NOTIFICATION_TAG);
    const acceptedAt = new Date(email.created_at);
    if (tags?.length !== 1 || tags[0].value !== row.id || !Number.isFinite(acceptedAt.getTime())) {
      return "Resend evidence could not be matched to the original send claim.";
    }

    const result = await admin.from("notifications").update({
      provider_message_id: email.id,
      provider_accepted_at: acceptedAt.toISOString(),
      delivery_status: "provider_accepted",
      status: "sent",
      send_claim: null,
      error_classification: null,
      error_message: null,
    }).eq("id", row.id).eq("provider", "resend").eq("recipient_email", row.recipient_email)
      .eq("delivery_status", "unknown").is("provider_message_id", null).not("send_claim", "is", null)
      .select("id").maybeSingle();
    revalidatePath("/dashboard/notifications");
    return result.data
      ? "The original send is now correlated with Resend. Signed delivery evidence is still required."
      : "Correlation could not be recorded. Review the latest evidence before trying again.";
  } catch {
    return "Resend retrieval is unavailable. The existing send evidence remains available for review.";
  }
}
