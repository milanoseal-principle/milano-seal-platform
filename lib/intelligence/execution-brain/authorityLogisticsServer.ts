// Server context for authority logistics routes: operator authorization and
// canonical Matter / packet / leg loading. The browser never supplies gate
// facts, packet status, rates or custody.

import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { projectShippingMatter } from "@/lib/shippo/address";
import { evaluatePaymentGate } from "@/lib/safety/payment-integrity";
import { minorUnits } from "@/lib/financial/projection";
import { isOperatorOrFounder } from "@/lib/security/access-control";
import { resolveServerRole } from "@/lib/auth/server-role";
import { loadAuthorityPacket } from "./authorityPacketServer";
import { getMatterShipmentLegs, type LogisticsMatterFacts, type ShipmentLegRow } from "./authorityLogistics";
import type { AuthorityPacketProjection } from "./authorityPacket";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function authorizeLogisticsOperator() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }) } as const;
  // Authoritative role: disabled and banned accounts resolve to no operator role.
  const role = await resolveServerRole(user);
  if (!isOperatorOrFounder(role)) return { error: NextResponse.json({ error: "FORBIDDEN" }, { status: 403 }) } as const;
  return { user, role: role ?? "" } as const;
}

export interface LogisticsMatterRow {
  id: string;
  deal_id: string | null;
  status: string | null;
  deal_status: string | null;
  tier: string | null;
  client_name: string | null;
  email: string | null;
  phone: string | null;
  document_type: string | null;
  document_count: number | null;
  destination_country: string | null;
  country: string | null;
  shipping_street1: string | null;
  shipping_street2: string | null;
  shipping_city: string | null;
  shipping_state: string | null;
  shipping_zip: string | null;
  apostille_required: boolean | null;
  release_frozen: boolean | null;
  is_paid_and_released: boolean | null;
}

export interface LogisticsContext {
  admin: ReturnType<typeof createAdminClient>;
  matter: LogisticsMatterRow;
  facts: LogisticsMatterFacts;
  packet: AuthorityPacketProjection | null;
  legs: ShipmentLegRow[];
}

export async function loadLogisticsContext(matterRef: string): Promise<LogisticsContext | null> {
  const admin = createAdminClient();
  const base = admin
    .from("deals")
    .select(
      "id,deal_id,status,deal_status,execution_tier,lane,client_name,email,phone,document_type,docs_count,ship_to,destination_country,apostille_required,is_paid_and_released,payment_status,payment_confirmed,payment_settlement_status,amount_due,amount_paid,final_total,balance_amount_received,balance_payment_status,balance_paid_at",
    );
  const { data } = UUID_RE.test(matterRef)
    ? await base.or(`id.eq.${matterRef},deal_id.eq.${matterRef}`).maybeSingle()
    : await base.eq("deal_id", matterRef).maybeSingle();
  if (!data) return null;
  const [packetContext, legs, incidents] = await Promise.all([
    loadAuthorityPacket(data.id),
    getMatterShipmentLegs(admin, data.id),
    admin.from("compliance_incidents").select("id").eq("matter_id", data.id)
      .not("status", "in", "(CLOSED,MATTER_RESTORED_OR_CLOSED)")
      .or("release_frozen.eq.true,severity.in.(HIGH,CRITICAL)").limit(1),
  ]);
  const matter = { ...projectShippingMatter(data), release_frozen: Boolean(incidents.error || incidents.data?.length) };
  const total = minorUnits(data.final_total);
  const retainer = minorUnits(data.amount_paid);
  const balance = data.balance_payment_status === "paid" && data.balance_paid_at
    ? minorUnits(data.balance_amount_received) : 0;
  const currentFinancialClearance = total !== null && total > 0 && retainer !== null && balance !== null &&
    retainer + balance === total && evaluatePaymentGate(data) === "PAYMENT_CONFIRMED";
  return {
    admin,
    matter,
    facts: {
      id: matter.id,
      state: matter.status ?? matter.deal_status ?? null,
      apostilleRequired: matter.apostille_required,
      releaseFrozen: matter.release_frozen,
      isPaidAndReleased: matter.is_paid_and_released,
      currentFinancialClearance,
    },
    packet: packetContext?.projection ?? null,
    legs,
  };
}

export const LEG_RPC_ERRORS: Record<string, number> = {
  EVIDENCE_NOTE_REQUIRED: 400,
  INVALID_LEG_TYPE: 400,
  SHIPMENT_LEG_NOT_FOUND: 404,
  LABEL_ALREADY_PURCHASED: 409,
  RATE_SNAPSHOT_INCOMPLETE: 400,
  LABEL_PURCHASE_NOT_PERMITTED: 409,
  LABEL_PURCHASE_NOT_PENDING: 409,
  RECONCILE_ATTEMPT_CHANGED: 409,
  TRANSACTION_REQUIRED: 502,
  RETURN_LEG_DISPATCHED_BY_AUTHORITY: 409,
  LABEL_REQUIRED_BEFORE_DISPATCH: 409,
  LEG_ALREADY_DISPATCHED: 409,
  LABEL_NOT_VOIDABLE: 409,
};

export function legRpcError(message: string | undefined) {
  if (message && message in LEG_RPC_ERRORS) return NextResponse.json({ error: message }, { status: LEG_RPC_ERRORS[message] });
  if (message && /matter_shipment_legs_active_type_uidx|matter_shipment_legs_matter_sequence_key|duplicate key/i.test(message)) {
    return NextResponse.json({ error: "LEG_ALREADY_ACTIVE" }, { status: 409 });
  }
  return NextResponse.json({ error: "SHIPMENT_LEG_PERSISTENCE_FAILED" }, { status: 500 });
}
