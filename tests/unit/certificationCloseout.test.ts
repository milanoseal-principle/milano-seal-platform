import {projectShippingMatter,buildRecipientAddressFromMatter} from '@/lib/shippo/address';
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {spawnSync} from 'node:child_process';
import {PRODUCTION_CERTIFICATION_CHECKS,CERTIFICATION_PHASES} from '@/lib/certification/checks';import {buildCertificationReport} from '@/lib/certification/report';import {sanitizeObservedValue} from '@/lib/certification/evidence';import type {CertificationEvidence} from '@/lib/certification/types';import {mergeSeoAttribution,type SeoTouch} from '@/lib/attribution/seo-attribution';
test('P19-P23 share the existing certification contract and require observed continuity',()=>{for(const phase of ['P19','P20','P21','P22','P23'])assert.ok(CERTIFICATION_PHASES.includes(phase as typeof CERTIFICATION_PHASES[number]));assert.equal(new Set(PRODUCTION_CERTIFICATION_CHECKS.map(c=>c.key)).size,PRODUCTION_CERTIFICATION_CHECKS.length);assert.equal(buildCertificationReport([]).eligibleForGo,false);
 const records=PRODUCTION_CERTIFICATION_CHECKS.map(c=>({step_key:c.key,phase:c.phase,result:'PASS',matter_id:c.matterContinuity?'controlled-matter':null,evidence_reference:'controlled-evidence',authoritative_source:'isolated-fixture-only',recorded_by:'controlled-founder',observed_at:'2026-11-08T00:00:00Z'} as CertificationEvidence));assert.equal(buildCertificationReport(records).finalDecision,'READY_FOR_HUMAN_GO');assert.equal(buildCertificationReport(records.map(r=>({...r,matter_id:null}))).eligibleForGo,false);assert.equal(buildCertificationReport(records.map(r=>({...r,evidence_reference:null}))).eligibleForGo,false);});
test('P19 credentials in observed values are not copied to certification audit',()=>{assert.deepEqual(sanitizeObservedValue({amount:50,token:'hidden',note:'Bearer hidden-secret',raw_document_bytes:'private'}),{amount:50});});
test('Preview suppression is intentional and the validation opt-in is narrow',()=>{const command=JSON.parse(readFileSync('vercel.json','utf8')).ignoreCommand as string;for(const [environment,message,expected] of [['production','ordinary',1],['preview','ordinary',0],['preview','[validate-preview] reviewed isolated target',1],['preview','validate-preview without marker',0]])assert.equal(spawnSync('bash',['-c',command],{env:{...process.env,VERCEL_ENV:String(environment),VERCEL_GIT_COMMIT_MESSAGE:String(message)}}).status,expected);});
test('P17 weaker direct navigation cannot overwrite first or last meaningful attribution',()=>{const paid={landingPage:'/apostille/italy/power-of-attorney',source:'approved-campaign',language:'en',capturedAt:'2026-11-08T00:00:00Z'} satisfies SeoTouch;const direct={landingPage:'/portal',language:'en',capturedAt:'2026-11-08T01:00:00Z'} satisfies SeoTouch;const merged=mergeSeoAttribution({firstTouch:paid,lastTouch:paid},direct);assert.equal(merged.firstTouch,paid);assert.equal(merged.lastTouch,paid);});

test('P13 courier read projection preserves legal destination and actual delivery country',()=>{const row=projectShippingMatter({id:'controlled',docs_count:3,lane:'Priority',destination_country:'Italy',client_name:'Controlled client',ship_to:{street1:'Controlled street',city:'Controlled city',country:'US',state:'FL',zip:'00000'}});assert.equal(row.document_count,3);assert.equal(row.tier,'Priority');assert.equal(row.destination_country,'Italy');assert.equal(buildRecipientAddressFromMatter(row).country,'US');});

test("courier projection keeps missing destination data unavailable and uses the stored recipient", () => {
  const malformed = projectShippingMatter({ destination_country: "Italy", docs_count: null, ship_to: { country: "unknown", street1: "  " } });
  assert.equal(malformed.document_count, null);
  assert.equal(malformed.shipping_street1, null);
  assert.equal(buildRecipientAddressFromMatter(malformed).country, "");
  const current = projectShippingMatter({ client_name: "Client", execution_tier: "priority", docs_count: 2,
    is_paid_and_released: false, ship_to: { name: "Recipient", country: "Italy", address_line1: "Via Roma", city: "Rome", postal_code: "00100", is_paid_and_released: true } });
  assert.equal(buildRecipientAddressFromMatter(current).name, "Recipient");
  assert.equal(buildRecipientAddressFromMatter(current).country, "IT");
  assert.equal(current.is_paid_and_released, false);
});
