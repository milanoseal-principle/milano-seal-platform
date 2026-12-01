import { NextRequest, NextResponse } from "next/server";
import { getCurrentClientDeal } from "@/lib/portalAuth";
import { track } from "@/lib/shippo";
import { refreshEvidenceSignedUrl } from "@/lib/evidenceStorage";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const dealId = req.nextUrl.searchParams.get("deal_id");
  const ctx = await getCurrentClientDeal(dealId);
  if (!ctx)
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!ctx.deal) return NextResponse.json({ tracking: null });

  const d = ctx.deal;
  if (!d.tracking_number || !d.carrier) {
    // Governed shipment legs (authority/final legs) carry their own tracking; the client sees only
    // the final delivery leg of its own Matter, with client-safe fields (no address, label or rates).
    const { data: legs, error: legError } = await createAdminClient()
      .from("matter_shipment_legs")
      .select("carrier, tracking_number, custody_status, shipped_at, delivered_at, updated_at")
      .eq("matter_id", d.id)
      .in("leg_type", ["final_to_client", "final_international"])
      .neq("custody_status", "exception")
      .order("created_at", { ascending: false })
      .limit(1);
    if (legError) return NextResponse.json({ error: "TRACKING_UNAVAILABLE" }, { status: 503 });
    const leg = legs?.[0];
    if (leg?.tracking_number) {
      return NextResponse.json({
        tracking: {
          carrier: leg.carrier,
          tracking_number: leg.tracking_number,
          delivery_status: leg.custody_status === "delivered" ? "delivered" : leg.shipped_at ? "in_transit" : "label_created",
          shipped_at: leg.shipped_at,
          delivered_at: leg.delivered_at,
          source: "governed_shipment_leg",
        },
      }, { headers: { "Cache-Control": "private, no-store" } });
    }
    return NextResponse.json({
      tracking: null,
      summary: {
        carrier: null,
        tracking_number: null,
        status: d.status,
        delivery_status: d.delivery_status,
      },
    });
  }

  let live = null;
  try {
    live = await track(d.carrier, d.tracking_number);
  } catch (err) {
    console.error(
      "[portal/tracking] Shippo pull failed:",
      err instanceof Error ? err.message : err,
    );
  }

  let evidence_signed_url: string | null = null;
  if (d.evidence_generated_at) {
    try {
      evidence_signed_url = await refreshEvidenceSignedUrl(d.id);
    } catch {}
  }

  // STORAGE-VAULT-01: label_url (carrier packing slip) is internal-only.
  // evidence_url returned as a signed URL only; evidence_path never exposed.
  return NextResponse.json({
    tracking: {
      carrier: d.carrier,
      tracking_number: d.tracking_number,
      delivery_status: d.delivery_status,
      delivery_eta: d.delivery_eta,
      delivery_timestamp: d.delivery_timestamp,
      signed_by: d.signed_by,
      evidence_url: evidence_signed_url,
      evidence_generated_at: d.evidence_generated_at,
      live,
    },
  });
}
