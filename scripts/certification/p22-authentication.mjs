#!/usr/bin/env -S node --import tsx
import {writeFileSync,mkdirSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {certificationRun,isolatedCanonicalDatabase,wiseFixtures,syntheticIdentifierLock} from './shared.mjs';
import {projectQuoteRouteIntelligence} from '../../lib/pricing/destinationDocumentQuoteIntelligence.ts';
import {versionBytes} from '../../lib/documents/versions.ts';
import { exerciseItalyCourier } from '../acceptance/italy-apostille-courier.mjs';
import {prepareAuthenticationMatter} from './release-chain-fixture.mjs';
const run=certificationRun('P22'),{report,check,assert}=run;let db;
const registryFiles=['data/country-execution-intelligence.ts','lib/compliance/verified-country-overrides.ts','lib/milano-seal/global-acceptance/hague-country-registry.ts'];
const registryHash=()=>createHash('sha256').update(registryFiles.map(p=>readFileSync(p)).join('\n')).digest('hex');
try{
 run.guard();report.registry_hash_before=registryHash();db=await isolatedCanonicalDatabase(run.files);const f=await wiseFixtures(db),actor=randomUUID();await db.query("insert into auth.users(id,raw_app_meta_data) values($1,'{\"role\":\"founder_admin\"}')",[actor]);
 const {matter,authority,setFacts,bytes,insert,approve}=await prepareAuthenticationMatter(db,f,actor);
 const source=await insert('executed');await approve(source);
 const negativeInsert=async(id,label,patch,stage='apostille_packet',parent=source,metadata={submission_reference:'SIM-AUTHORITY-SUBMISSION'})=>check(id,label,async()=>{await db.exec('begin');try{if(patch)await setFacts(patch);await assert.rejects(()=>insert(stage,parent,metadata));}finally{await db.exec('rollback');}});
 await check('CASE_01','unknown origin requires route review',async()=>assert.ok(projectQuoteRouteIntelligence({destination_country:'France',document_type:'Power of Attorney'}).reviewCodes.includes('ROUTE_ORIGIN_UNRESOLVED')));
 await check('CASE_02','destination alone grants no automatic route approval',async()=>assert.equal(projectQuoteRouteIntelligence({destination_country:'France'}).reviewRequired,true));
 await check('CASE_03','unknown document requires review',async()=>assert.equal(projectQuoteRouteIntelligence({destination_country:'France',origin_state:'Florida',document_type:'unknown'}).reviewRequired,true));
 await negativeInsert('CASE_04','unsupported or absent governed route',{execution_truth:{authority_packet:{authority_id:authority}}});
 await negativeInsert('CASE_05','missing authority',{execution_truth:{authority_packet:{route_type:'florida_dos_apostille'}}});
 await negativeInsert('CASE_06','missing submitted parent',null,'apostilled',null);
 await check('CASE_07','submitted evidence requires exact immutable hash',async()=>assert.rejects(()=>db.query("update document_versions set file_hash='' where id=$1",[source]),/IMMUTABLE/));
 await check('CASE_08','superseded submitted source cannot be used',async()=>{await db.exec('begin');try{const replacement=await insert('executed');await db.query("update document_versions set superseded_by=$1 where id=$2",[replacement,source]);await assert.rejects(()=>insert('apostille_packet',source),/CURRENT_AUTHORITY_SOURCE/);}finally{await db.exec('rollback');}});
 const submitted=await insert('apostille_packet',source);await approve(submitted);
 const release=ids=>db.query('select record_document_release($1,$2,$3) result',[actor,matter,ids]);
 await check('CASE_09','missing returned artifact prevents final release',async()=>{await db.exec('begin');try{const final=await insert('final_packet',submitted);await approve(final);await assert.rejects(()=>release([final]),/AUTHENTICATION_VERSION|AUTHORITY_RETURN/);}finally{await db.exec('rollback');}});
 const returned=await insert('apostilled',submitted);await approve(returned);const final=await insert('final_packet',returned);await approve(final);
 const admin={from(table){const filters={};return {select(){return this;},eq(key,value){filters[key]=value;return this;},async maybeSingle(){const keys=Object.keys(filters);assert.ok(table==='document_versions'&&keys.every(k=>['id','matter_id'].includes(k)));return {data:(await db.query(`select * from document_versions where ${keys.map((k,i)=>`${k}=$${i+1}`).join(' and ')}`,Object.values(filters))).rows[0]??null,error:null};},async insert(data){assert.equal(table,'compliance_incidents');await db.query('insert into compliance_incidents(matter_id,incident_type,severity,status,summary,release_frozen) values($1,$2,$3,$4,$5,$6)',[data.matter_id,data.incident_type,data.severity,data.status,data.summary,data.release_frozen]);return {error:null};}};},storage:{from(){return {download:async path=>({data:new Blob([bytes.get(path)??Buffer.from('missing')]),error:null})};}}};
 await check('CASE_10','returned artifact byte mismatch opens hold',async()=>{await db.exec('begin');try{const path=(await db.query('select storage_path from document_versions where id=$1',[returned])).rows[0].storage_path,original=bytes.get(path);bytes.set(path,Buffer.from('corrupted'));try{await assert.rejects(()=>versionBytes(admin,matter,returned),/VERSION_HASH_MISMATCH/);await assert.rejects(()=>release([final]),/RELEASE_FROZEN/);}finally{bytes.set(path,original);}}finally{await db.exec('rollback');}});
 await negativeInsert('CASE_11','returned artifact must link submitted version',null,'apostilled',source);
 await check('CASE_12','wrong Matter bytes and release denied',async()=>{const foreign=await f.create();await assert.rejects(()=>versionBytes(admin,foreign,returned),/NOT_AUTHORIZED/);await assert.rejects(()=>release([randomUUID()]),/VERSION/);});
 await check('CASE_13','changed destination invalidates returned evidence',async()=>{await db.exec('begin');try{await setFacts({destination_country:'Germany'});await assert.rejects(()=>release([final]),/AUTHORITY_RETURN/);}finally{await db.exec('rollback');}});
 await check('CASE_14','open exception freezes release',async()=>{await db.exec('begin');try{await db.query("insert into compliance_incidents(matter_id,incident_type,severity,status,summary,release_frozen) values($1,'DOCUMENT_INTEGRITY','HIGH','OPEN','Synthetic authentication exception',true)",[matter]);await assert.rejects(()=>release([final]),/RELEASE_FROZEN/);}finally{await db.exec('rollback');}});
 await check('CASE_15','missing founder QC cannot release',async()=>{await db.exec('begin');try{await db.query("update document_versions set approval_status='pending_review' where id=$1",[returned]);await assert.rejects(()=>release([final]),/AUTHENTICATION_VERSION|AUTHORITY_RETURN/);}finally{await db.exec('rollback');}});
 await check('CASE_16','courier cannot bypass custody release',async()=>{const shipment=randomUUID();await db.query("insert into shippo_shipments(id,matter_id,shippo_rate_id,rate_status) values($1,$2,'SIM-RATE','SHIPPING_RATE_SELECTED')",[shipment,matter]);await assert.rejects(()=>db.query('select claim_final_delivery_label($1,$2,$3)',[actor,matter,shipment]),/EXACT_DOCUMENT_RELEASE/);});
 await check('CASE_17','wrong release version rejected',async()=>assert.rejects(()=>release([returned]),/RELEASE_VERSION|COMPLETE_RELEASE/));
 await check('CASE_18','valid exact chain releases once with actual custody',async()=>{await versionBytes(admin,matter,returned);const first=(await release([final])).rows[0].result;assert.equal((await release([final])).rows[0].result.hash,first.hash);assert.equal(Number((await db.query("select count(*) n from custody_ledger where deal_id=$1 and event='DOC_RELEASE_CONFIRMED'",[matter])).rows[0].n),1);report.release_custody_hash=first.hash;});
 let italyMatter;
 await check('CASE_19','Florida-origin Italy-bound Power of Attorney: route review stays governed and the exact chain releases once',async()=>{
  const italyRoute=projectQuoteRouteIntelligence({destination_country:'Italy',origin_state:'Florida',document_type:'Power of Attorney'});
  report.italy_route={review_required:italyRoute.reviewRequired,review_codes:italyRoute.reviewCodes};
  const italy=await prepareAuthenticationMatter(db,f,actor,{destination_country:'Italy'});
  const c=await italy.chain();
  // Storage reads must come from this fixture's own synthetic object store.
  const italyAdmin={...admin,storage:{from(){return {download:async path=>({data:new Blob([italy.bytes.get(path)??Buffer.from('missing')]),error:null})};}}};
  await versionBytes(italyAdmin,italy.matter,c.returned);
  // Italy-bound release requires a confirmed codice fiscale identifier lock.
  await assert.rejects(()=>italy.release([c.final]),/IDENTIFIER_LOCK_REQUIRED/);
  assert.equal(Number((await db.query("select count(*) n from custody_ledger where deal_id=$1 and event='DOC_RELEASE_CONFIRMED'",[italy.matter])).rows[0].n),0);
  await syntheticIdentifierLock(db,italy.matter,actor);
  const first=(await italy.release([c.final])).rows[0].result;
  assert.equal((await italy.release([c.final])).rows[0].result.hash,first.hash);
  assert.equal(Number((await db.query("select count(*) n from custody_ledger where deal_id=$1 and event='DOC_RELEASE_CONFIRMED'",[italy.matter])).rows[0].n),1);
  assert.equal((await db.query('select destination_country from deals where id=$1',[italy.matter])).rows[0].destination_country,'Italy');
  report.italy_release_custody_hash=first.hash;
  report.italy_courier=await exerciseItalyCourier({db,matterId:italy.matter,actor});
  italyMatter=italy.matter;
 });
 await check('CASE_20','governed closure: premature and unauthorized closure refused; the delivered Italy Matter closes exactly once and keeps its history',async()=>{
  const blockers=async(id,basis='PHYSICAL_DELIVERY')=>(await db.query('select public.matter_closure_blockers($1,$2) b',[id,basis])).rows[0].b;
  const close=(id,basis='PHYSICAL_DELIVERY',who=actor)=>db.query('select public.close_matter_governed($1,$2,$3,$4) r',[who,id,basis,'Synthetic governed closure after delivery']);
  const open=randomUUID();await db.query("insert into deals(id,deal_id,email,status) values($1,$2,'closure@example.invalid','intake_received')",[open,'SIM-'+open]);
  const premature=await blockers(open);
  for(const code of ['FINANCIAL_CLEARANCE_REQUIRED','AUTHORIZED_RELEASE_REQUIRED','DELIVERY_EVIDENCE_REQUIRED'])assert.ok(premature.includes(code),code);
  await assert.rejects(()=>close(open),/MATTER_CLOSURE_BLOCKED/);
  const operator=randomUUID();await db.query("insert into auth.users(id,email,raw_app_meta_data) values($1,'closure-operator@example.invalid','{\"role\":\"admin_operator\"}')",[operator]);
  await assert.rejects(()=>close(italyMatter,'PHYSICAL_DELIVERY',operator),/GOVERNANCE_FORBIDDEN/);
  await assert.rejects(()=>close(italyMatter,'DIGITAL_RELEASE'),/MATTER_CLOSURE_BLOCKED/);
  assert.deepEqual(await blockers(italyMatter),[]);
  const before=(await db.query("select count(*) filter (where event='DOC_RELEASE_CONFIRMED') r from custody_ledger where deal_id=$1",[italyMatter])).rows[0].r;
  const closed=(await close(italyMatter)).rows[0].r;assert.equal(closed.duplicate,false);
  const replay=(await close(italyMatter)).rows[0].r;assert.equal(replay.duplicate,true);assert.equal(replay.custody_hash,closed.custody_hash);
  const after=(await db.query("select status,completed_at from deals where id=$1",[italyMatter])).rows[0];assert.equal(after.status,'completed');assert.ok(after.completed_at);
  const ledger=(await db.query("select count(*) filter (where event='MATTER_CLOSED') c, count(*) filter (where event='DOC_RELEASE_CONFIRMED') r from custody_ledger where deal_id=$1",[italyMatter])).rows[0];
  assert.equal(Number(ledger.c),1);assert.equal(Number(ledger.r),Number(before),'release history preserved');
  assert.equal((await db.query("select custody_status from matter_shipment_legs where matter_id=$1 and leg_type='final_international'",[italyMatter])).rows[0].custody_status,'delivered','delivery history preserved');
  await assert.rejects(()=>db.query("update matter_closures set reason='rewritten closure reason' where matter_id=$1",[italyMatter]),/MATTER_CLOSURE_IMMUTABLE/);
  report.italy_closure={custody_hash:closed.custody_hash,basis:'PHYSICAL_DELIVERY'};
 });
 report.registry_hash_after=registryHash();assert.equal(report.registry_hash_after,report.registry_hash_before);Object.assign(report,{matter_id:matter,origin:'Florida',destination:'France',document_type:'Power of Attorney',authority_id:authority,submission_reference:'SIM-AUTHORITY-SUBMISSION',source_version_id:source,submitted_version_id:submitted,returned_version_id:returned,release_version_id:final,versions:(await db.query('select id,stage,file_hash,parent_version_id,approval_status from document_versions where matter_id=$1 order by id',[matter])).rows,scope:'SYNTHETIC_ISSUING_AUTHORITY_NOT_LEGAL_ACCEPTANCE',status:'PASS'});
 const policy=randomUUID();await db.query("insert into policy_versions(id,policy_type,version,effective_at,status,content_sha256,content_reference,required_surfaces,created_by) values($1,'TERMS_OF_SERVICE','SIM-RESTORE','2026-01-01','active',$2,'simulation:policy',array['simulation'],$3)",[policy,'d'.repeat(64),actor]);
 await db.query("insert into policy_acceptances(policy_version_id,policy_type,version,content_sha256,effective_at,actor_user_id,matter_id,surface,required,idempotency_key) values($1,'TERMS_OF_SERVICE','SIM-RESTORE',$2,'2026-01-01',$3,$4,'simulation',true,$5)",[policy,'d'.repeat(64),actor,matter,'SIM-POLICY-'+policy]);
 await db.query("insert into referral_ledger(matter_id,source_type,attribution_status,utm_source) values($1,'utm','captured','simulation-only')",[matter]);
 await db.query('select queue_matter_notification($1,$2,$3,$4,null)',[matter,'intake_received','Synthetic restore notice','Simulation only; no provider transmission']);
 if(report.status==='PASS'){const archive=await db.dumpDataDir();const data=Buffer.from(await archive.arrayBuffer());report.synthetic_archive_sha256=createHash('sha256').update(data).digest('hex');mkdirSync('artifacts/certification',{recursive:true});writeFileSync('artifacts/certification/p22-synthetic-db.tar.gz',data);}
}catch(error){report.status='FAIL';if(!report.failures.length)report.failures.push({id:'HARNESS',message:String(error.message).slice(0,240)});process.exitCode=1;console.error('P22 failed: '+report.failures.at(-1).message);}finally{await db?.close();run.save();console.log(`P22 ${report.status}: ${report.checks.filter(c=>c.status==='PASS').length} checks; live_certification=false.`);}
