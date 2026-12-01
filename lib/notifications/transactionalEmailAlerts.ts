import {NOTIFICATION_COPY,type NotificationEvent} from '@/lib/notifications/orchestrator';
import { Resend } from "resend";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { classifyResendSendError, notificationIdempotencyKey, RESEND_NOTIFICATION_TAG } from "@/lib/notifications/deliveryTruth";

const FROM = process.env.RESEND_FROM ?? "The Milano Seal™ <hello@themilanoseal.com>";
const DEFAULT_OPERATOR_EMAILS = [
  "nicholas@themilanoseal.com",
  "themilanoseal@gmail.com",
];

function operatorEmails(): string[] {
  const configured = (process.env.OPERATOR_NOTIFICATION_EMAILS ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return Array.from(new Set([...DEFAULT_OPERATOR_EMAILS, ...configured]));
}

function money(value: number | null | undefined, currency = "USD") {
  const amount = Number(value ?? 0);
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
}

async function alreadySent(matterId: string|null, recipient: string, type: string) {
  const admin = createAdminClient();
  const { data } = await admin
    .from("notifications")
    .select("id")
    .filter('deal_id',matterId?'eq':'is',matterId)
    .eq("recipient_email", recipient)
    .eq("type", type)
    .eq("status", "sent")
    .limit(1);
  return Boolean(data?.length);
}

type NotificationInput = {
  matterId: string|null;
  matterReference: string;
  recipient: string;
  type: string;
  subject: string;
};

const SETTLED_DELIVERY = new Set(["provider_accepted", "delivered", "bounced", "complained", "suppressed"]);

// Claim one evidence row per (matter, type, recipient) before sending so concurrent retries
// cannot send twice. A failed claim may be retried; an accepted/delivered one never resends.
async function claim(input: NotificationInput, retryId?: string): Promise<{ id: string; attempts: number; token:string } | null> {
  const admin=createAdminClient();const idempotencyKey=notificationIdempotencyKey(input.matterId??'corporate',input.type,input.recipient);
  if (retryId) {
    const { data: existing } = await admin.from('notifications').select('delivery_attempts')
      .eq('id', retryId).eq('idempotency_key', idempotencyKey).maybeSingle();
    if (!existing) return null;
    const attempts = Number(existing.delivery_attempts);
    const token = crypto.randomUUID();
    const now = new Date().toISOString();
    const result = await admin.from('notifications').update({
      send_claim: token, send_claimed_at: now, attempted_at: now, delivery_attempts: attempts + 1,
    }).eq('id', retryId).eq('idempotency_key', idempotencyKey).eq('delivery_attempts', attempts)
      .lt('delivery_attempts', 3).eq('status', 'failed').eq('delivery_status', 'failed')
      .eq('error_classification', 'provider_rejected').eq('template_id', 'canonical_matter_lifecycle_v1')
      .eq('channel', 'email').eq('provider', 'resend').is('send_claim', null)
      .is('provider_message_id', null).is('provider_accepted_at', null).is('provider_event_id', null)
      .lte('next_send_at', now).select('id').maybeSingle();
    return result.data ? { id: retryId, attempts, token } : null;
  }
  const {error}=await admin.from('notifications').insert({deal_id:input.matterId,recipient_email:input.recipient,channel:'email',type:input.type,template_id:input.type,template_version:'1',subject:input.subject,
    message: `${input.type} for ${input.matterReference}`,status:'pending',provider:'resend',delivery_status:'pending',delivery_attempts:0,idempotency_key:idempotencyKey,correlation_id:input.matterId,queued_at:new Date().toISOString(),metadata:{evidence_scope:'provider_acceptance_only',final_delivery_proven:false}});
  if(error?.code && error?.code !== "23505")return null;
  const {data:existing,error:lookupError}=await admin.from('notifications').select('id,status,delivery_status,delivery_attempts').eq('idempotency_key',idempotencyKey).maybeSingle();
  if(lookupError||!existing||existing.status==='sent'||SETTLED_DELIVERY.has(String(existing.delivery_status)))return null;
  const token=crypto.randomUUID(),attempts=Number(existing.delivery_attempts??0);
  const claimed=await admin.from('notifications').update({send_claim:token,send_claimed_at:new Date().toISOString(),attempted_at:new Date().toISOString(),delivery_attempts:attempts+1})
    .eq('id',existing.id).eq('delivery_attempts',attempts).lt('delivery_attempts',3).is('send_claim',null).in('delivery_status',['pending','failed']).lte('next_send_at',new Date().toISOString()).select('id').maybeSingle();
  return claimed.data?{id:existing.id,attempts,token}:null;
}

async function record(claimed: { id: string; attempts: number; token:string }, input: {
  status: "sent" | "failed";
  providerMessageId?: string | null;
  errorMessage?: string | null;
  errorClassification?: string;
}) {
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const result=await admin.from("notifications").update({
    status: input.status,
    provider_message_id: input.providerMessageId ?? null,
    error_message: input.errorMessage ?? null,
    error_classification: input.status === "failed" ? input.errorClassification ?? "provider_rejected" : null,
    // Provider acceptance (202) is not delivery; delivered requires the provider webhook.
    delivery_status: input.status === "sent" ? "provider_accepted" : "failed",
    delivery_attempts: claimed.attempts + 1,
    attempted_at: now,
    provider_accepted_at: input.status === "sent" ? now : null,
    sent_at: input.status === "sent" ? now : null,
    failed_at: input.status === "failed" ? now : null,
    last_provider_event_at: now,
    send_claim:input.errorClassification==='transport_error'?claimed.token:null,
    next_send_at:new Date(Date.now()+60000*2**claimed.attempts).toISOString(),
    ...(input.errorClassification==='transport_error'?{delivery_status:'unknown'}:{}),
  }).eq("id", claimed.id).eq('send_claim',claimed.token).select('id');
  if(result.error||!result.data?.length)console.error('[notification] SEND_OUTCOME_RECORD_NOT_CONFIRMED',{notification_id:claimed.id});
}

async function sendOne(input: NotificationInput & { html: string }, retryId?: string) {
  const recipient = input.recipient.trim().toLowerCase();
  if (!recipient || (await alreadySent(input.matterId, recipient, input.type))) return;
  const claimed = await claim({ ...input, recipient }, retryId);
  if (!claimed) return;

  if (!process.env.RESEND_API_KEY) {
    await record(claimed, { status: "failed", errorMessage: "RESEND_API_KEY_MISSING", errorClassification: "configuration" });
    return true;
  }

  try {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const result = await resend.emails.send({
      from: FROM,
      to: recipient,
      subject: input.subject,
      html: input.html,
      tags: [{ name: RESEND_NOTIFICATION_TAG, value: claimed.id }],
    },{idempotencyKey:notificationIdempotencyKey(input.matterId??'corporate',input.type,recipient)});
    if (result.error || !result.data?.id) {
      await record(claimed, {
        status: "failed",
        errorMessage: result.error?.message ?? "Resend acceptance not observed",
        errorClassification: classifyResendSendError(result.error?.statusCode),
      });
      return true;
    }
    await record(claimed, { status: "sent", providerMessageId: result.data?.id ?? null });
  } catch (error) {
    await record(claimed, {
      status: "failed",
      errorMessage: error instanceof Error ? error.message : String(error),
      errorClassification: "transport_error",
    });
  }
  return true;
}

function shell(title: string, body: string) {
  return `<!doctype html><html><body style="margin:0;background:#090909;color:#ddd;font-family:Arial,sans-serif"><div style="max-width:620px;margin:0 auto;padding:36px 24px"><div style="font-size:11px;letter-spacing:.22em;text-transform:uppercase;color:#c6a55a">The Milano Seal™</div><h1 style="font-family:Georgia,serif;color:#fff;font-weight:400">${title}</h1><div style="font-size:14px;line-height:1.7;color:#bbb">${body}</div></div></body></html>`;
}

// Client-entered intake fields are untrusted: escape them before they enter the operator email's HTML.
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

type OperatorIntakeAlertInput = {
  matterId: string;
  matterReference: string;
  clientName?: string | null;
  clientEmail?: string | null;
  documentType?: string | null;
  destination?: string | null;
  finalTotal?: number | null;
  amountDue?: number | null;
  quoteApproved?: boolean;
  currency?: string | null;
};

export function operatorIntakeAlertHtml(input: OperatorIntakeAlertInput): string {
  const field = (value: string | null | undefined, fallback: string) => escapeHtml(value || fallback);
  const approved = input.quoteApproved === true && input.finalTotal != null;
  const finalTotal = approved ? money(input.finalTotal, input.currency || "USD") : "Pricing pending review";
  const amountDue = approved && input.amountDue != null ? money(input.amountDue, input.currency || "USD") : "Not yet invoiced";
  return shell(
    "New Matter received",
    `<p><strong>${escapeHtml(input.matterReference)}</strong> has entered production intake.</p><p>Client: ${field(input.clientName, "Not provided")}<br/>Email: ${field(input.clientEmail, "Not provided")}<br/>Document: ${field(input.documentType, "Review required")}<br/>Destination: ${field(input.destination, "Review required")}<br/>Final total: ${finalTotal}<br/>Amount due: ${amountDue}</p>`,
  );
}

const SECURE_PORTAL_URL = "https://www.themilanoseal.com/login?next=/portal";

/** Client lifecycle email: the Matter reference and an explicit, secure portal next step. No pricing,
 *  payment or internal facts beyond the governed copy; every interpolated value is escaped. */
export function clientLifecycleEmailHtml(subject: string, body: string, matterReference: string): string {
  return shell(
    escapeHtml(subject),
    `<p>${escapeHtml(body)}</p><p>Matter reference: <strong>${escapeHtml(matterReference)}</strong></p>` +
      `<p><a href="${SECURE_PORTAL_URL}" style="color:#c6a55a">Sign in to your Secure Matter Portal</a> to review your Matter, documents and next steps.</p>` +
      `<p style="font-size:12px;color:#888">Sign in with the email address used for this Matter. The Milano Seal never asks for passwords or payment details by email.</p>`,
  );
}

export async function sendOperatorIntakeAlerts(input: OperatorIntakeAlertInput) {
  const subject = `New Matter Intake — ${input.matterReference}`;
  const html = operatorIntakeAlertHtml(input);
  await Promise.all(operatorEmails().map((recipient) => sendOne({
    matterId: input.matterId,
    matterReference: input.matterReference,
    recipient,
    type: "operator_intake_alert",
    subject,
    html,
  })));
}

export async function sendPaymentObservedAlerts(input: {
  matterId: string;
  matterReference: string;
  clientName?: string | null;
  clientEmail?: string | null;
  amountDue: number;
  currency?: string | null;
}) {
  const currency = input.currency || "USD";
  const subject = `Wise Payment Processing — ${input.matterReference}`;
  const clientHtml = shell(
    "Wise payment submitted",
    `<p>Your payment of <strong>${money(input.amountDue, currency)}</strong> has been recorded for Matter <strong>${input.matterReference}</strong>.</p><p>Your payment is processing. Submission is not payment confirmation, and scheduling unlocks once Wise settlement is verified.</p><p>This submission is not yet a verified paid/settled state, and any settlement-dependent final release remains protected until Wise settlement is verified.</p>`,
  );
  const operatorHtml = shell(
    "Internal · Wise processing / scheduling review",
    `<p>Client payment submission of <strong>${money(input.amountDue, currency)}</strong> is recorded for Matter <strong>${input.matterReference}</strong>.</p><p><strong>Do not schedule yet.</strong> Scheduling, BlueNotary sessions and execution unlock only after exact verified Wise settlement and the remaining execution gates.</p><p>Internal payment state remains <strong>Wise processing / settlement pending</strong>. Do not represent the Matter as paid or settled until canonical Wise verification completes. Settlement-dependent final release remains locked.</p>`,
  );

  const clientRecipient = input.clientEmail?.trim().toLowerCase() || null;
  const operatorRecipients = operatorEmails();
  await Promise.all([
    ...(clientRecipient ? [sendOne({
      matterId: input.matterId,
      matterReference: input.matterReference,
      recipient: clientRecipient,
      type: "client_payment_observed",
      subject,
      html: clientHtml,
    })] : []),
    ...operatorRecipients.map((recipient) => sendOne({
      matterId: input.matterId,
      matterReference: input.matterReference,
      recipient,
      type: "operator_payment_observed",
      subject,
      html: operatorHtml,
    })),
  ]);
}

export async function sendPaymentClearedAlerts(input: {
  matterId: string;
  matterReference: string;
  clientEmail?: string | null;
  amountPaid: number;
  currency?: string | null;
}) {
  const currency = input.currency || "USD";
  const subject = `Wise Payment Confirmed — ${input.matterReference}`;
  const html = shell(
    "Wise payment confirmed",
    `<p>Wise settlement has been verified for Matter <strong>${input.matterReference}</strong>.</p><p>Verified amount: <strong>${money(input.amountPaid, currency)}</strong>.</p><p>Verified settlement establishes paid truth. Scheduling may now proceed once, subject to the remaining execution requirements and canonical transition guards.</p>`,
  );

  const recipients = Array.from(new Set([
    ...(input.clientEmail ? [input.clientEmail.toLowerCase()] : []),
    ...operatorEmails(),
  ]));
  await Promise.all(recipients.map((recipient) => sendOne({
    matterId: input.matterId,
    matterReference: input.matterReference,
    recipient,
    type: recipient === input.clientEmail?.toLowerCase() ? "client_payment_confirmed" : "operator_payment_confirmed",
    subject,
    html,
  })));
}

/** Inquiry receipt is independent of a canonical Matter and never unlocks it. */
export async function sendCounselInquiryAlerts(
  reference: string,
): Promise<string> {
  const admin = createAdminClient();
  const { data: lead, error } = await admin
    .from("sales_leads")
    .select("id,full_name,email,country,details")
    .eq("id", reference)
    .single();
  if (error || !lead) return "unavailable";
  const results = await Promise.all(
    operatorEmails().map(async (recipient) => {
      const { data: prior } = await admin
        .from("notifications")
        .select("id,status,provider_message_id,delivery_attempts")
        .eq("type", "operator_counsel_inquiry")
        .eq("recipient_email", recipient)
        .contains("metadata", { inquiry_reference: reference })
        .limit(1)
        .maybeSingle();
      if (prior?.status === "sent" && prior.provider_message_id)
        return "provider_accepted";
      const message = `Counsel inquiry ${reference}. Review in the operator inbox: https://www.themilanoseal.com/dashboard/marketing/counsel#inquiry-${reference}. Name: ${lead.full_name}. Firm: ${String(lead.details?.firm ?? "Not provided").slice(0, 240)}. Country: ${lead.country}. Email: ${lead.email}. Destination: ${String(lead.details?.destination ?? "Not provided").slice(0, 100)}. Source: ${String(lead.details?.attribution?.utm_source ?? lead.details?.attribution?.source ?? "Not provided").slice(0, 100)}. Document: ${lead.details?.document_status ?? "not_provided"}. Review the summary and document in the authenticated inbox. No Matter has been authorized.`;
      let notificationId = prior?.id;
      if (!notificationId) {
        const { data, error: queueError } = await admin
          .from("notifications")
          .insert({
            recipient_email: recipient,
            channel: "email",
            type: "operator_counsel_inquiry",
            subject: `Counsel inquiry — ${reference}`,
            message,
            status: "pending",
            metadata: {
              inquiry_reference: reference,
              final_delivery_proven: false,
            },
          })
          .select("id")
          .single();
        if (queueError || !data) return "unavailable";
        notificationId = data.id;
      }
      let providerId: string | null = null;
      let failure: string | null = null;
      try {
        if (!process.env.RESEND_API_KEY) failure = "RESEND_API_KEY_MISSING";
        else {
          const result = await new Resend(
            process.env.RESEND_API_KEY,
          ).emails.send(
            {
              from: FROM,
              to: recipient,
              subject: `Counsel inquiry — ${reference}`,
              text: message,
            },
            { idempotencyKey: `counsel-${reference}-${recipient}` },
          );
          providerId = result.data?.id ?? null;
          failure =
            result.error?.message ??
            (providerId ? null : "PROVIDER_ACCEPTANCE_UNCONFIRMED");
        }
      } catch {
        failure = "PROVIDER_REQUEST_FAILED";
      }
      const { error: recordError } = await admin
        .from("notifications")
        .update({
          status: providerId ? "sent" : "failed",
          provider: "resend",
          provider_message_id: providerId,
          delivery_attempts: (prior?.delivery_attempts ?? 0) + 1,
          delivery_status: providerId ? "provider_accepted" : "failed",
          error_message: failure,
          sent_at: providerId ? new Date().toISOString() : null,
          failed_at: failure ? new Date().toISOString() : null,
          last_provider_event_at: new Date().toISOString(),
        })
        .eq("id", notificationId);
      return recordError
        ? "unavailable"
        : providerId
          ? "provider_accepted"
          : "failed";
    }),
  );
  return results.every((state) => state === "provider_accepted")
    ? "provider_accepted"
    : results.includes("unavailable")
      ? "unavailable"
      : "failed";
}

export async function sendConciergeInquiryAlerts(reference: string): Promise<string> {
  const admin = createAdminClient();
  const { data: lead, error } = await admin
    .from("sales_leads")
    .select("id,full_name,email,phone,product_interest,country,urgency,source_route,details")
    .eq("id", reference)
    .eq("lead_type", "concierge_inquiry")
    .single();
  if (error || !lead) return "unavailable";

  const states = await Promise.all(operatorEmails().map(async (recipient) => {
    const { data: prior } = await admin
      .from("notifications")
      .select("id,status,provider_message_id,delivery_attempts")
      .eq("type", "operator_concierge_inquiry")
      .eq("recipient_email", recipient)
      .contains("metadata", { concierge_inquiry_id: reference })
      .limit(1)
      .maybeSingle();
    if (prior?.status === "sent" && prior.provider_message_id) return "provider_accepted";

    let notificationId = prior?.id;
    if (!notificationId) {
      const { data, error: queueError } = await admin
        .from("notifications")
        .insert({
          recipient_email: recipient,
          channel: "email",
          type: "operator_concierge_inquiry",
          subject: `Concierge inquiry — ${reference}`,
          message: `New concierge inquiry ${reference}; review it in the authenticated Lead Pipeline. No Matter, quote, payment, or scheduling state was created.`,
          status: "pending",
          delivery_status: "queued",
          delivery_attempts: 0,
          metadata: { concierge_inquiry_id: reference, evidence_scope: "provider_acceptance_only", final_delivery_proven: false },
        })
        .select("id")
        .single();
      if (queueError || !data) return "unavailable";
      notificationId = data.id;
    }

    const attempt = (prior?.delivery_attempts ?? 0) + 1;
    const { error: attemptError } = await admin
      .from("notifications")
      .update({
        status: "pending",
        delivery_status: prior ? "retrying" : "queued",
        delivery_attempts: attempt,
        error_message: null,
        failed_at: null,
        last_provider_event_at: new Date().toISOString(),
      })
      .eq("id", notificationId);
    if (attemptError) return "unavailable";

    let providerId: string | null = null;
    let failure: string | null = null;
    try {
      if (!process.env.RESEND_API_KEY) failure = "RESEND_API_KEY_MISSING";
      else {
        const result = await new Resend(process.env.RESEND_API_KEY).emails.send(
          {
            from: FROM,
            to: recipient,
            subject: `Concierge inquiry — ${reference}`,
            text: `A new concierge inquiry is recorded. Name: ${lead.full_name}. Email: ${lead.email}. Phone: ${lead.phone || "Not provided"}. Service intent: ${lead.product_interest || "Review required"}. Destination: ${lead.country || "Not provided"}. Urgency: ${lead.urgency || "Not provided"}. Origin: ${lead.source_route || "Not provided"}. Review the inquiry in the authenticated Lead Pipeline. The message summary is not included in email. No Matter or operational state was created.`,
          },
          { idempotencyKey: `concierge-${reference}-${recipient}` },
        );
        providerId = result.error ? null : result.data?.id ?? null;
        failure = result.error?.message ?? (providerId ? null : "PROVIDER_ACCEPTANCE_UNCONFIRMED");
      }
    } catch {
      failure = "PROVIDER_REQUEST_FAILED";
    }

    const { error: recordError } = await admin
      .from("notifications")
      .update({
        status: providerId ? "sent" : "failed",
        provider: "resend",
        provider_message_id: providerId,
        delivery_attempts: attempt,
        delivery_status: providerId ? "provider_accepted" : "failed",
        error_message: failure,
        sent_at: providerId ? new Date().toISOString() : null,
        failed_at: failure ? new Date().toISOString() : null,
        last_provider_event_at: new Date().toISOString(),
      })
      .eq("id", notificationId);
    if (recordError) return "unavailable";
    return providerId ? "provider_accepted" : "failed";
  }));

  return states.every((state) => state === "provider_accepted")
    ? "provider_accepted"
    : states.includes("unavailable")
      ? "unavailable"
      : "failed";
}

// Operator alert for a "Get Pricing" request. Evidence is provider-acceptance
// only — never a claim of delivery — and the request's document facts and
// free-text are never placed in the email body; operators review them in the
// authenticated Lead Pipeline. A notification failure never erases the lead.
export async function sendPricingRequestAlerts(reference: string): Promise<string> {
  const admin = createAdminClient();
  const { data: lead, error } = await admin
    .from("sales_leads")
    .select("id,full_name,email,phone,product_interest,country,urgency,source_route")
    .eq("id", reference)
    .eq("lead_type", "pricing_request")
    .single();
  if (error || !lead) return "unavailable";

  const states = await Promise.all(operatorEmails().map(async (recipient) => {
    const { data: prior } = await admin
      .from("notifications")
      .select("id,status,provider_message_id,delivery_attempts")
      .eq("type", "operator_pricing_request")
      .eq("recipient_email", recipient)
      .contains("metadata", { pricing_request_id: reference })
      .limit(1)
      .maybeSingle();
    if (prior?.status === "sent" && prior.provider_message_id) return "provider_accepted";

    let notificationId = prior?.id;
    if (!notificationId) {
      const { data, error: queueError } = await admin
        .from("notifications")
        .insert({
          recipient_email: recipient,
          channel: "email",
          type: "operator_pricing_request",
          subject: `Pricing request — ${reference}`,
          message: `New pricing request ${reference}; review it in the authenticated Lead Pipeline. No Matter, quote, payment, or scheduling state was created.`,
          status: "pending",
          delivery_status: "queued",
          delivery_attempts: 0,
          metadata: { pricing_request_id: reference, evidence_scope: "provider_acceptance_only", final_delivery_proven: false },
        })
        .select("id")
        .single();
      if (queueError || !data) return "unavailable";
      notificationId = data.id;
    }

    const attempt = (prior?.delivery_attempts ?? 0) + 1;
    const { error: attemptError } = await admin
      .from("notifications")
      .update({
        status: "pending",
        delivery_status: prior ? "retrying" : "queued",
        delivery_attempts: attempt,
        error_message: null,
        failed_at: null,
        last_provider_event_at: new Date().toISOString(),
      })
      .eq("id", notificationId);
    if (attemptError) return "unavailable";

    let providerId: string | null = null;
    let failure: string | null = null;
    try {
      if (!process.env.RESEND_API_KEY) failure = "RESEND_API_KEY_MISSING";
      else {
        const result = await new Resend(process.env.RESEND_API_KEY).emails.send(
          {
            from: FROM,
            to: recipient,
            subject: `Pricing request — ${reference}`,
            text: `A new pricing request is recorded. Name: ${lead.full_name}. Email: ${lead.email}. Phone: ${lead.phone || "Not provided"}. Service intent: ${lead.product_interest || "Review required"}. Destination: ${lead.country || "Not provided"}. Urgency: ${lead.urgency || "Not provided"}. Origin: ${lead.source_route || "Not provided"}. Review the request in the authenticated Lead Pipeline. Document details and description are not included in email. No Matter, quote, payment, or scheduling state was created.`,
          },
          { idempotencyKey: `pricing-${reference}-${recipient}` },
        );
        providerId = result.error ? null : result.data?.id ?? null;
        failure = result.error?.message ?? (providerId ? null : "PROVIDER_ACCEPTANCE_UNCONFIRMED");
      }
    } catch {
      failure = "PROVIDER_REQUEST_FAILED";
    }

    const { error: recordError } = await admin
      .from("notifications")
      .update({
        status: providerId ? "sent" : "failed",
        provider: "resend",
        provider_message_id: providerId,
        delivery_attempts: attempt,
        delivery_status: providerId ? "provider_accepted" : "failed",
        error_message: failure,
        sent_at: providerId ? new Date().toISOString() : null,
        failed_at: failure ? new Date().toISOString() : null,
        last_provider_event_at: new Date().toISOString(),
      })
      .eq("id", notificationId);
    if (recordError) return "unavailable";
    return providerId ? "provider_accepted" : "failed";
  }));

  return states.every((state) => state === "provider_accepted")
    ? "provider_accepted"
    : states.includes("unavailable")
      ? "unavailable"
      : "failed";
}

/** System monitoring is separate from agent tool authority and opt-in at release. */
export async function sendGovernanceHealthAlerts(observation:{observation_id?:string;findings?:string[]}) {
 if(process.env.GOVERNANCE_ALERTS_ENABLED!=='true'||!observation.observation_id||!observation.findings?.length)return;
 const reference=observation.observation_id;
 await Promise.all(operatorEmails().map(recipient=>sendOne({matterId:null,matterReference:reference,recipient,type:`operator_governance_alert_${reference}`,subject:'Governance monitoring requires operator review',html:shell('Governance monitoring requires review',`<p>Observation ${reference} has a governed queue, outcome or budget alert. Review the authenticated Board Room security/history and Notification Center. No agent output establishes payment, execution or release authority.</p>`)})));
}

const STALLED_SEND_AGE_MS = 15 * 60 * 1000;

async function flagStalledNotificationSends(admin: ReturnType<typeof createAdminClient>) {
  const cutoff = new Date(Date.now() - STALLED_SEND_AGE_MS).toISOString();
  const stalled = await admin.from("notifications").select("id")
    .eq("delivery_status", "pending").is("provider_message_id", null)
    .lt("send_claimed_at", cutoff).not("send_claim", "is", null)
    .order("send_claimed_at").order("id").limit(50);
  if (stalled.error) throw Error("NOTIFICATION_STALLED_CLAIMS_UNAVAILABLE");
  const ids = (stalled.data ?? []).map((row) => row.id);
  if (!ids.length) return 0;

  // Keep the claim so neither the dispatcher nor another worker retries an
  // uncertain send. A late response can still record the outcome.
  const flagged = await admin.from("notifications").update({
    delivery_status: "unknown",
    error_classification: "send_outcome_unrecorded",
    error_message: "Provider acceptance is unknown. Reconcile the existing send before retrying.",
  }).in("id", ids).eq("delivery_status", "pending").is("provider_message_id", null)
    .lt("send_claimed_at", cutoff).not("send_claim", "is", null).select("id");
  if (flagged.error) throw Error("NOTIFICATION_STALLED_CLAIMS_NOT_RECORDED");
  return flagged.data?.length ?? 0;
}

/** Retry only the original canonical lifecycle record after a definitive send rejection. */
export async function retryCanonicalNotification(notificationId: string) {
  const admin = createAdminClient();
  if (!process.env.RESEND_API_KEY) return "ineligible";
  const { data: row, error } = await admin.from("notifications")
    .select("id,deal_id,recipient_email,type,metadata")
    .eq("id", notificationId).eq("template_id", "canonical_matter_lifecycle_v1")
    .eq("delivery_status", "failed").eq("error_classification", "provider_rejected")
    .is("send_claim", null).is("provider_message_id", null).maybeSingle();
  if (error || !row?.deal_id || !row.recipient_email) return "ineligible";

  const event = row.metadata?.event as NotificationEvent;
  if (!Object.hasOwn(NOTIFICATION_COPY, event)) return "ineligible";
  const copy = NOTIFICATION_COPY[event];
  const { data: matter } = await admin.from("deals").select("deal_id,email")
    .eq("id", row.deal_id).maybeSingle();
  if (matter?.email?.trim().toLowerCase() !== row.recipient_email) return "ineligible";
  const reference = matter?.deal_id ?? row.deal_id;
  const attempted = await sendOne({
    matterId: row.deal_id,
    matterReference: reference,
    recipient: row.recipient_email,
    type: row.type,
    subject: copy.subject,
    html: clientLifecycleEmailHtml(copy.subject, copy.body, reference),
  }, row.id);
  return attempted ? "attempted" : "ineligible";
}

/** Bounded replay from actual canonical state events and the existing notification rows. */
export async function reconcileCanonicalNotifications() {
 const admin=createAdminClient();
 const newlyUncertain = await flagStalledNotificationSends(admin);
 const pending=await admin.rpc('pending_matter_notification_events');
 if(pending.error||!Array.isArray(pending.data))throw Error('NOTIFICATION_EVENT_READ_UNAVAILABLE');
 for(const entry of pending.data){const copy=NOTIFICATION_COPY[entry.event as NotificationEvent];if(!copy)continue;const queued=await admin.rpc('queue_matter_notification',{p_matter:entry.matter_id,p_event:entry.event,p_subject:copy.subject,p_body:copy.body,p_state_event:entry.id});if(queued.error)throw Error('NOTIFICATION_QUEUE_NOT_CONFIRMED');}
 const rows=await admin.from('notifications').select('deal_id,recipient_email,type,metadata').eq('template_id','canonical_matter_lifecycle_v1').in('delivery_status',['pending','failed']).is('send_claim',null).lt('delivery_attempts',3).lte('next_send_at',new Date().toISOString()).order('created_at').order('id').limit(50);
 if(rows.error)throw Error('NOTIFICATION_DELIVERY_QUEUE_UNAVAILABLE');
 for(const row of rows.data??[]){const event=row.metadata?.event as NotificationEvent;const copy=NOTIFICATION_COPY[event];if(!copy||!row.deal_id)continue;const matter=await admin.from('deals').select('id,email,deal_id').eq('id',row.deal_id).maybeSingle();if(matter.error||!matter.data||matter.data.email?.trim().toLowerCase()!==row.recipient_email)continue;
 await sendOne({matterId:row.deal_id,matterReference:matter.data.deal_id??row.deal_id,recipient:row.recipient_email,type:row.type,subject:copy.subject,html:clientLifecycleEmailHtml(copy.subject,copy.body,matter.data.deal_id??row.deal_id)});}
 const vaBatch = await dispatchVaTaskNotifications(admin);
 const allianceBatch = await dispatchAllianceAssignmentNotifications(admin);
 const professionalBatch = await dispatchProfessionalMatterNotifications(admin);
 return {queued_batch:pending.data.length,delivery_batch:rows.data?.length??0,va_task_batch:vaBatch,alliance_assignment_batch:allianceBatch,professional_matter_batch:professionalBatch,newly_uncertain:newlyUncertain,scope:'BOUNDED_CANONICAL_EVENT_BATCH'};
}

/**
 * Internal VA task notifications (template va_task_lifecycle_v1), queued atomically by the
 * va_task_events trigger. Each row is re-authorized at send time: the recipient must still
 * be the task's assignee or assigner and must still resolve to an active role. Sending uses
 * the shared claim/record path, so provider acceptance never counts as delivery.
 */
async function dispatchVaTaskNotifications(admin: ReturnType<typeof createAdminClient>) {
  const rows = await admin.from("notifications")
    .select("id,deal_id,recipient_email,type,subject,message,metadata")
    .eq("template_id", "va_task_lifecycle_v1").in("delivery_status", ["pending", "failed"])
    .is("send_claim", null).lt("delivery_attempts", 3).lte("next_send_at", new Date().toISOString())
    .order("created_at").order("id").limit(50);
  if (rows.error) throw Error("VA_NOTIFICATION_QUEUE_UNAVAILABLE");
  let attempted = 0;
  for (const row of rows.data ?? []) {
    const meta = (row.metadata ?? {}) as { va_task_id?: string; recipient_user_id?: string };
    if (!meta.va_task_id || !meta.recipient_user_id || !row.recipient_email) continue;
    const task = await admin.from("va_tasks").select("assigned_to,assigned_by").eq("id", meta.va_task_id).maybeSingle();
    if (task.error || !task.data || ![task.data.assigned_to, task.data.assigned_by].includes(meta.recipient_user_id)) continue;
    const account = await admin.auth.admin.getUserById(meta.recipient_user_id);
    const user = account.data?.user;
    if (account.error || !user || user.email?.trim().toLowerCase() !== row.recipient_email) continue;
    if (!(await resolveServerRole(user))) continue;
    let reference = "VA task";
    if (row.deal_id) {
      const matter = await admin.from("deals").select("deal_id").eq("id", row.deal_id).maybeSingle();
      reference = matter.data?.deal_id ?? row.deal_id;
    }
    const sent = await sendOne({
      matterId: row.deal_id, matterReference: reference, recipient: row.recipient_email, type: row.type,
      subject: String(row.subject ?? "VA task update"),
      html: clientLifecycleEmailHtml(String(row.subject ?? "VA task update"), String(row.message ?? ""), reference),
    });
    if (sent) attempted++;
  }
  return { candidates: rows.data?.length ?? 0, attempted };
}

/**
 * Alliance assignment notifications (template alliance_assignment_v1), queued atomically by the
 * operator_assignment_events trigger. Re-authorized at send time: the recipient must still be the
 * active account bound to the assignment's partner profile, or the operator who assigned it, and
 * must still resolve to an active role.
 */
async function dispatchAllianceAssignmentNotifications(admin: ReturnType<typeof createAdminClient>) {
  const rows = await admin.from("notifications")
    .select("id,deal_id,recipient_email,type,subject,message,metadata")
    .eq("template_id", "alliance_assignment_v1").in("delivery_status", ["pending", "failed"])
    .is("send_claim", null).lt("delivery_attempts", 3).lte("next_send_at", new Date().toISOString())
    .order("created_at").order("id").limit(50);
  if (rows.error) throw Error("ALLIANCE_NOTIFICATION_QUEUE_UNAVAILABLE");
  let attempted = 0;
  for (const row of rows.data ?? []) {
    const meta = (row.metadata ?? {}) as { assignment_id?: string; recipient_user_id?: string };
    if (!meta.assignment_id || !meta.recipient_user_id || !row.recipient_email || !row.deal_id) continue;
    const assignment = await admin.from("operator_assignments").select("operator_id,assigned_by,deal_id").eq("id", meta.assignment_id).maybeSingle();
    if (assignment.error || !assignment.data || assignment.data.deal_id !== row.deal_id) continue;
    const account = await admin.auth.admin.getUserById(meta.recipient_user_id);
    const user = account.data?.user;
    const email = user?.email?.trim().toLowerCase();
    if (account.error || !user || email !== row.recipient_email || !(await resolveServerRole(user))) continue;
    const boundPartner = await admin.from("operators").select("id").eq("user_id", user.id)
      .eq("profile_id", assignment.data.operator_id).eq("is_active", true).maybeSingle();
    const isAssigner = String(assignment.data.assigned_by ?? "").trim().toLowerCase() === email;
    if (!boundPartner.data && !isAssigner) continue;
    const matter = await admin.from("deals").select("deal_id").eq("id", row.deal_id).maybeSingle();
    const reference = matter.data?.deal_id ?? row.deal_id;
    const sent = await sendOne({
      matterId: row.deal_id, matterReference: reference, recipient: row.recipient_email, type: row.type,
      subject: String(row.subject ?? "Alliance assignment update"),
      html: clientLifecycleEmailHtml(String(row.subject ?? "Alliance assignment update"), String(row.message ?? ""), reference),
    });
    if (sent) attempted++;
  }
  return { candidates: rows.data?.length ?? 0, attempted };
}

/**
 * Professional Matter notifications (template professional_matter_v1), queued by
 * queueProfessionalNotification. Re-authorized at send time: the Matter must still be attributed to
 * the profile, the profile must be active and bound to an account, and that account must still be
 * enabled, unbanned, hold the professional role and use the queued address.
 */
async function dispatchProfessionalMatterNotifications(admin: ReturnType<typeof createAdminClient>) {
  const rows = await admin.from("notifications")
    .select("id,deal_id,recipient_email,type,subject,message,metadata")
    .eq("template_id", "professional_matter_v1").in("delivery_status", ["pending", "failed"])
    .is("send_claim", null).lt("delivery_attempts", 3).lte("next_send_at", new Date().toISOString())
    .order("created_at").order("id").limit(50);
  if (rows.error) throw Error("PROFESSIONAL_NOTIFICATION_QUEUE_UNAVAILABLE");
  let attempted = 0;
  for (const row of rows.data ?? []) {
    const meta = (row.metadata ?? {}) as { professional_profile_id?: string };
    if (!meta.professional_profile_id || !row.recipient_email || !row.deal_id) continue;
    const matter = await admin.from("deals").select("deal_id,professional_profile_id").eq("id", row.deal_id).maybeSingle();
    if (matter.error || matter.data?.professional_profile_id !== meta.professional_profile_id) continue;
    const profile = await admin.from("professional_profiles").select("status,user_id,email").eq("id", meta.professional_profile_id).maybeSingle();
    if (profile.error || !profile.data || profile.data.status !== "active" || !profile.data.user_id) continue;
    if (String(profile.data.email ?? "").trim().toLowerCase() !== row.recipient_email) continue;
    const account = await admin.auth.admin.getUserById(String(profile.data.user_id));
    const user = account.data?.user;
    if (account.error || !user || (await resolveServerRole(user)) !== "professional") continue;
    const reference = matter.data.deal_id ?? row.deal_id;
    const sent = await sendOne({
      matterId: row.deal_id, matterReference: reference, recipient: row.recipient_email, type: row.type,
      subject: String(row.subject ?? "Matter update"),
      html: clientLifecycleEmailHtml(String(row.subject ?? "Matter update"), String(row.message ?? ""), reference),
    });
    if (sent) attempted++;
  }
  return { candidates: rows.data?.length ?? 0, attempted };
}
