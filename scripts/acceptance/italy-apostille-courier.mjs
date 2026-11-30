import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { evaluateShipmentLegReadiness } from "../../lib/intelligence/execution-brain/authorityLogistics.ts";

// Continues the isolated P22 apostille fixture using the same Matter, canonical
// shipment-leg procedures and synthetic provider facts. No network or label purchase.
export async function exerciseItalyCourier({ db, matterId, actor }) {
  const origin = { name: "Synthetic sender", street1: "1 Test Way", city: "Largo", state: "FL", zip: "33770", country: "US" };
  const destination = { name: "Synthetic recipient", street1: "1 Synthetic Street", city: "Rome", zip: "00100", country: "IT" };
  const { rows: [released] } = await db.query("select status,apostille_required,is_paid_and_released from deals where id=$1", [matterId]);
  assert.equal(released.is_paid_and_released, true);
  const facts = {
    id: matterId, state: released.status, apostilleRequired: released.apostille_required,
    releaseFrozen: false, isPaidAndReleased: released.is_paid_and_released, currentFinancialClearance: true,
  };
  const readiness = (patch = {}) => evaluateShipmentLegReadiness({
    legType: "final_international", matter: facts, packet: null, existingLegs: [],
    origin, destination, operatorRequest: { releaseActionConfirmed: true }, ...patch,
  });
  assert.equal(readiness({ destination: { ...destination, street1: "" } }).code, "ADDRESS_INVALID");
  assert.equal(readiness({ destination: { ...destination, country: "INVALID" } }).code, "ADDRESS_INVALID");
  assert.equal(readiness({ matter: { ...facts, currentFinancialClearance: false } }).code, "FINAL_PAYMENT_REQUIRED");
  assert.equal(readiness().allowed, true);

  const create = () => db.query("select * from create_matter_shipment_leg($1,$2,$3,$4,null,$5,$6,$7)", [
    matterId, "final_international", origin, destination, actor,
    "Synthetic final shipment fixture", { simulation_only: true },
  ]);
  const leg = (await create()).rows[0];
  await assert.rejects(create, /duplicate key|active_type/);
  const id = leg.id;
  const note = "Synthetic carrier handoff evidence";
  const dispatch = () => db.query("select * from record_shipment_leg_dispatch($1,$2,$3,$4)", [matterId, id, actor, note]);
  await assert.rejects(dispatch, /LABEL_REQUIRED_BEFORE_DISPATCH/);
  await assert.rejects(() => db.query("select * from record_shipment_leg_dispatch($1,$2,$3,$4)",
    [randomUUID(), id, actor, note]), /SHIPMENT_LEG_NOT_FOUND/);
  await db.query("select * from record_shipment_leg_rate($1,$2,$3,$4,$5)", [
    matterId, id, "SIM-ITALY-SHIPMENT", { provider_rate_id: "SIM-RATE", carrier: "DHL", selection_reason: "Synthetic rate" }, actor,
  ]);
  const claim = () => db.query("select * from claim_shipment_leg_label($1,$2)", [matterId, id]);
  const claimed = (await claim()).rows[0];
  assert.ok(claimed.label_claim_id);
  await assert.rejects(claim, /LABEL_PURCHASE_NOT_PERMITTED/);
  const reconcile = claimId => db.query("select * from reconcile_shipment_leg_label($1,$2,$3,true,$4,$5,$6,$7)", [
    matterId, id, claimId, "SIM-ITALY-TRANSACTION", "SIM-ITALY-TRACKING", { simulation_only: true }, actor,
  ]);
  await assert.rejects(() => reconcile(randomUUID()), /RECONCILE_ATTEMPT_CHANGED/);
  assert.equal((await reconcile(claimed.label_claim_id)).rows[0].label_status, "created");
  await assert.rejects(() => reconcile(claimed.label_claim_id), /LABEL_PURCHASE_NOT_PENDING/);
  assert.equal((await dispatch()).rows[0].custody_status, "final_handoff");
  await assert.rejects(dispatch, /LEG_ALREADY_DISPATCHED/);

  const track = (hash, tracking, transaction) => db.query(
    "select * from record_shipment_leg_label_tracking($1,$2,$3,'DELIVERED',null,$4,$5,'DHL',$6,$7,$8)",
    [matterId, id, hash, "Synthetic provider delivery", new Date().toISOString(), { simulation_only: true }, tracking, transaction],
  );
  const unrelated = (await track(randomUUID(), "UNRELATED", "UNRELATED")).rows[0];
  assert.equal(unrelated.outcome, "isolated_not_current_label");
  assert.equal(unrelated.custody_status, "final_handoff");
  const delivery = randomUUID();
  assert.equal((await track(delivery, "SIM-ITALY-TRACKING", "SIM-ITALY-TRANSACTION")).rows[0].custody_status, "delivered");
  assert.equal((await track(delivery, "SIM-ITALY-TRACKING", "SIM-ITALY-TRANSACTION")).rows[0].outcome, "duplicate");
  const { rows: [persisted] } = await db.query("select custody_status, shipped_at, delivered_at from matter_shipment_legs where id=$1", [id]);
  assert.equal(persisted.custody_status, "delivered");
  assert.ok(persisted.shipped_at && persisted.delivered_at);
  return { shipment_leg_id: id, scope: "SYNTHETIC_CARRIER_EVIDENCE_NO_PROVIDER_IO", custody_status: persisted.custody_status };
}
