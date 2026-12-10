import {hydrateImportQueue} from '../src/territory/import-queue.js';
import {afterEach,describe,expect,it,vi}from'vitest';
import {mkdtemp,rm}from'node:fs/promises';
import os from'node:os';import path from'node:path';
import {TerritoryStore}from'../src/territory/store.js';
import {TerritoryApplication}from'../src/territory/application.js';
import {SimulationProvider}from'../src/territory/providers.js';
import {runActivitySummary}from'../src/territory/activity-plan.js';
import {ImportV2Error}from'../src/import-v2/errors.js';
import type{Street}from'../src/territory/model.js';
import type{ActivityWriteGuard}from'../src/import-v2/activity-write-guard.js';
const street:Street={id:'one',name:'Via di prova',sisterName:'VIA DI PROVA',locality:'Bitonto',geometry:null,geometryEvidence:null,needsReview:false};
const dirs:string[]=[];
afterEach(async()=>{vi.useRealTimers();for(const dir of dirs.splice(0))await rm(dir,{recursive:true,force:true});});
async function setup(){
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-11-10T10:00:00Z'));
 const dir=await mkdtemp(path.join(os.tmpdir(),'worker-calendar-'));dirs.push(dir);
 const store=await TerritoryStore.open(dir,[street]),provider=new SimulationProvider(store,0),app=new TerritoryApplication(store,provider);
 await app.start(street.id,'scan');await app.waitForIdle();
 const keys=app.detail(street.id).units.filter(u=>['1','2'].includes(u.source.cadastral.subaltern)).map(u=>u.key);
 return{store,app,provider,keys};
}
describe('activity-driven queue results',()=>{
 it('reports the slow phase and only prepares recoverable checkpoints with their original plan', async () => {
  const { store, keys } = await setup();
  const key = keys[0]!;
  let fails = true;
  class RetryProvider extends SimulationProvider {
   override async port() {
    const port = await super.port(), update = port.replaceManagedOwnerships.bind(port);
    port.replaceManagedOwnerships = (...args) => {
     if (fails) throw new ImportV2Error('Rilettura temporaneamente indisponibile', 'verification_failed', { retryable: true });
     return update(...args);
    };
    return port;
   }
  }
  const app = new TerritoryApplication(store, new RetryProvider(store, 0), undefined, 0);
  await app.enqueue([key]);
  const runId = await app.startQueue([key]);
  await app.waitForIdle();
  const report = await app.runReport(runId, 0);
  expect(report).toMatchObject({ count: 1, retryCount: 1, rows: [{
   key, status: 'Accantonato', next: 'Riprendi dal passaggio conservato',
   slowest: { durationMs: expect.any(Number) },
  }] });
  const checkpoint = Object.values(store.read().checkpoints)[0]!;
  expect(await app.prepareRunRetry(runId)).toEqual([key]);
  fails = false;
  const resumed = await app.startQueue([key]);
  await app.waitForIdle();
  expect(Object.values(store.read().checkpoints)[0]!.itemId).toBe(checkpoint.itemId);
  expect(await app.runReport(resumed, 0)).toMatchObject({ retryCount: 0, rows: [{ status: 'Scheda verificata senza attività' }] });
  await expect(app.prepareRunRetry(runId)).rejects.toThrow('Non ci sono più immobili');
 });
 it('keeps an uncertain secondary relationship open while recording exactly one verified activity',async()=>{
  const{store,keys}=await setup();
  class UncertainOwner extends SimulationProvider{override async port(){const port=await super.port(),replace=port.replaceManagedOwnerships.bind(port);port.replaceManagedOwnerships=async(...args)=>{await replace(...args);throw new ImportV2Error('Soggetto correlato non confermato','verification_failed',{retryable:true});};return port;}}
  const app=new TerritoryApplication(store,new UncertainOwner(store,0));
  await app.enqueue([keys[0]!]);await app.startQueue([keys[0]!],{activityMode:'plain'});await app.waitForIdle();
  expect(Object.values(store.read().virtualActivities??{})).toHaveLength(1);
  const checkpoint=Object.values(store.read().checkpoints).find(cp=>cp.lastError?.details.activityHandled===true);
  expect(checkpoint?.activityEvidence?.activityId).toBeTruthy();expect(checkpoint?.stage).toBe('property_synced');
  const run=store.read().runs.at(-1)!;
  expect(Object.keys(run.imports??{})).toHaveLength(1);expect(Object.keys(run.skipped??{})).toHaveLength(0);expect(Object.keys(run.followUps??{})).toHaveLength(1);expect(Object.keys(store.read().importQueue??{})).toHaveLength(0);
  const historical=store.read(),oldRun=historical.runs.at(-1)!,key=keys[0]!;
  oldRun.imports={};oldRun.followUps={};oldRun.skipped={[key]:{at:checkpoint!.updatedAt,reason:checkpoint!.lastError!.message}};
  hydrateImportQueue(historical);
  expect(Object.keys(oldRun.imports??{})).toHaveLength(1);expect(Object.keys(oldRun.skipped??{})).toHaveLength(0);expect(Object.keys(oldRun.followUps??{})).toHaveLength(1);
  expect(Object.values(historical.virtualActivities??{})).toHaveLength(1);
 });
 it('skips an unchanged person save while still applying an independent property correction',async()=>{
  const{store,keys}=await setup();let saves=0;
  class CountWrites extends SimulationProvider{override async port(){const port=await super.port(),overwrite=port.overwritePerson.bind(port);port.overwritePerson=async(...args)=>{saves++;return overwrite(...args);};return port;}}
  const app=new TerritoryApplication(store,new CountWrites(store,0));
  const correctedAddress = app.unitDetail(keys[1]!).source.fullAddress + ' Piano 1';
  await app.correct(keys[1]!,{address:correctedAddress},'');
  await app.enqueue(keys);await app.startQueue(keys,{activityMode:'plain'});await app.waitForIdle();
  const state=store.read(), run=state.runs.at(-1)!;
  expect(saves).toBe(1);expect(Object.keys(run.imports??{})).toHaveLength(2);
  expect(state.virtualCrm[run.imports![keys[1]!]!.crmId]?.fullAddress).toBe(correctedAddress);
  expect(runActivitySummary(state,run)).toMatchObject({created:1,coveredClient:1});
 });
 it('updates new contact data even when no second activity is required for that client',async()=>{
  const{store,app,keys}=await setup();const source=app.unitDetail(keys[1]!).source;
  await app.correct(keys[1]!,{owners:source.owners.map(owner=>({...owner,contacts:{phones:['3331234567'],emails:[]}}))},'');
  await app.enqueue(keys);await app.startQueue(keys,{activityMode:'plain'});await app.waitForIdle();
  expect(Object.values(store.read().virtualPeople)[0]?.phones).toContain('3331234567');
  expect(Object.values(store.read().virtualActivities??{})).toHaveLength(1);
 });
 it('reserves the shared client before the write, marks submission after a durable checkpoint and confirms after CRM readback',async()=>{
  const{store,keys}=await setup();const events:string[]=[];
  const guard:ActivityWriteGuard={reserve:async()=>{events.push('reserve');return{granted:true,submitted:false,proof:null};},
   submitted:async()=>{expect(Object.values(store.read().checkpoints).some(cp=>cp.activityWrite?.submittedAt)).toBe(true);events.push('submitted');},
   confirm:async(_claim,proof)=>{expect(Object.values(store.read().virtualActivities??{})).toHaveLength(1);expect(proof.createdAt).toBe('2026-11-10');events.push('confirm');},release:async()=>{events.push('release');}};
  class Guarded extends SimulationProvider{activityWriteGuard=()=>guard;}
  const app=new TerritoryApplication(store,new Guarded(store,0));await app.enqueue(keys);await app.startQueue(keys,{activityMode:'plain'});await app.waitForIdle();
  expect(events).toEqual(['reserve','submitted','confirm']);expect(Object.values(store.read().virtualActivities??{})).toHaveLength(1);
 });
 it('does not create an activity claimed by another workstation',async()=>{
  const{store,keys}=await setup();
  const guard:ActivityWriteGuard={reserve:async()=>({granted:false,submitted:true,proof:null}),submitted:async()=>{throw Error('unexpected write');},confirm:async()=>{},release:async()=>{}};
  class Guarded extends SimulationProvider{activityWriteGuard=()=>guard;}
  const app=new TerritoryApplication(store,new Guarded(store,0));await app.enqueue(keys);await app.startQueue(keys,{activityMode:'plain'});await app.waitForIdle();
  expect(Object.values(store.read().virtualActivities??{})).toHaveLength(0);expect(Object.keys(store.read().runs.at(-1)!.imports??{})).toHaveLength(0);
 });
 it('uses a confirmed Task from another workstation as daily coverage without inserting another one',async()=>{
  const{store,keys}=await setup();
  const guard:ActivityWriteGuard={reserve:async()=>({granted:false,submitted:true,proof:{id:'00T000000000001AAA',propertyId:'remote-property',clientId:Object.values(store.read().virtualPeople)[0]!.id,
   description:'',status:'Eseguito',activityDate:null,createdAt:'2026-11-10'}}),submitted:async()=>{},confirm:async()=>{},release:async()=>{}};
  class Guarded extends SimulationProvider{activityWriteGuard=()=>guard;}
  const app=new TerritoryApplication(store,new Guarded(store,0));await app.enqueue([keys[0]!]);await app.startQueue([keys[0]!],{activityMode:'plain'});await app.waitForIdle();
  expect(Object.values(store.read().virtualActivities??{})).toHaveLength(0);expect(runActivitySummary(store.read(),store.read().runs.at(-1)!)).toMatchObject({coveredClient:1,created:0});
 });
 it('settles an already covered client without a redundant property or a second activity',async()=>{
  const{store,app,keys}=await setup();await app.enqueue(keys);
  expect(app.previewQueueActivities(keys,{activityMode:'plain'})).toMatchObject({properties:2,candidateActivities:1,consolidated:1});
  await app.startQueue(keys,{activityMode:'plain'});await app.waitForIdle();
  const state=store.read(),run=state.runs.at(-1)!;
  expect(Object.keys(run.imports??{})).toEqual([keys[0]]);
  expect(Object.keys(run.dailyCovered??{})).toEqual([keys[1]]);
  expect(Object.values(state.virtualActivities??{})).toHaveLength(1);
  expect(runActivitySummary(state,run)).toMatchObject({created:1,coveredClient:1,coveredProperty:0,unconfirmed:0});
  expect(state.units[keys[0]!]!.crmId).toBeTruthy();
  expect(state.units[keys[1]!]!.crmId).toBeNull();
  expect(state.checkpoints[run.applySources![keys[1]!]!.sourcePropertyId]).toBeUndefined();
  expect(Object.keys(state.importQueue??{})).toHaveLength(0);
 });
 it('verifica la quota e le note dei comproprietari anche se l’attività è già coperta',async()=>{
  const{store,app,keys}=await setup();const unit=app.unitDetail(keys[1]!);
  const principal=unit.source.owners[0]!;
  await app.correct(keys[1]!,{owners:[
   {...principal,sharePercentage:55},
   {...principal,sourcePersonId:'second-owner',taxCode:'VRDLCU82B02A893X',fullName:'Verdi Luca',sharePercentage:30,
    birthDate:'1982-02-02',birthPlace:'Bitonto',birthProvince:'BA',
    contacts:{phones:['+39 333 1234567','3331234567','0801112222'],emails:['Luca@example.test','luca@example.test','altro@example.test','terzo@example.test']}},
   {...principal,sourcePersonId:'third-owner',taxCode:'BNCLRA86C03A893V',fullName:'Bianchi Laura',rightType:'Nuda proprietà',sharePercentage:15},
  ]},'');
  await app.enqueue(keys);await app.startQueue(keys,{activityMode:'plain',includeCoOwners:true});await app.waitForIdle();
  const state=store.read(), property=state.virtualCrm[state.units[keys[1]!]!.crmId!]!;
  expect(property.owners).toHaveLength(1);
  expect(property.owners[0]?.sharePercentage).toBe(55);
  expect(property.cadastralNotes).toContain('Verdi Luca · VRDLCU82B02A893X · Proprietà 30% · 02/02/1982 Bitonto (BA)');
  expect(property.cadastralNotes).toContain('3331234567 · 0801112222 · luca@example.test · altro@example.test · terzo@example.test');
  expect(property.cadastralNotes).toContain('\nBianchi Laura · BNCLRA86C03A893V · Nuda proprietà 15%');
  expect(property.cadastralNotes!.length).toBeLessThanOrEqual(500);
  expect(app.unitDetail(keys[1]!).ownerNotes).toMatchObject({ omitted: 0, included: ['VRDLCU82B02A893X', 'BNCLRA86C03A893V'] });
  expect(app.ownerClipboardText(keys[1]!, 'second-owner')).toContain('Verdi Luca\nVRDLCU82B02A893X');
  expect(Object.values(state.virtualPeople)).toHaveLength(1);
  expect(Object.values(state.virtualActivities??{})).toHaveLength(1);
 });
 it('conserva il principale CRM anche con quota minore e lascia i collegamenti esistenti',async()=>{
  const {store,app,keys}=await setup(),key=keys[0]!,source=app.unitDetail(key).source;
  const original=source.owners[0]!;
  await app.correct(key,{owners:[{...original,sharePercentage:30},{...original,sourcePersonId:'second',taxCode:'VRDLCU82B02A893X',fullName:'Verdi Luca',sharePercentage:70}]},'');
  await store.change(state=>{
   state.virtualPeople.principal={id:'principal',fullName:original.fullName,taxCode:original.taxCode,phones:[],emails:[],birthDate:null,birthPlace:null,birthProvince:null,privateNotes:null};
   state.virtualCrm.existing={id:'existing',displayName:'IM - Via di prova',fullAddress:source.fullAddress,cadastral:source.cadastral,cadastralNotes:'Nota manuale',owners:[
    {linkId:'default',personId:'principal',taxCode:original.taxCode,sharePercentage:100,rightType:null,role:'Proprietario Principale'},
    {linkId:'untouched',personId:'manual-link',taxCode:null,sharePercentage:null,rightType:null,role:'Informante'},
   ]};
  });
  await app.enqueue([key]);await app.startQueue([key]);await app.waitForIdle();
  const result=store.read(),property=result.virtualCrm.existing!;
  expect(result.runs.at(-1)?.imports?.[key]?.crmId).toBe('existing');
  expect(property.owners).toEqual(expect.arrayContaining([
   expect.objectContaining({personId:'principal',role:'Proprietario Principale',sharePercentage:30}),
   expect.objectContaining({linkId:'untouched'}),
  ]));
  expect(property.cadastralNotes).toContain('Nota manuale\n\n[Comproprietari SISTER]');
  expect(property.cadastralNotes).toContain('Verdi Luca');
  expect(Object.keys(result.virtualPeople)).toEqual(['principal']);
 });
 it('excludes verified properties from the queue through 30 days even when the month changes',async()=>{
  const{store,app,keys}=await setup();const key=keys[0]!;
  await app.enqueue([key]);await app.startQueue([key],{activityMode:'plain'});await app.waitForIdle();
  vi.setSystemTime(new Date('2026-11-20T10:00:00Z'));
  expect(await app.enqueue([key])).toBe(0);
  expect(app.unitDetail(key)).toMatchObject({lastActivityDay:'2026-11-10',recentActivity:true});
  expect(app.detail(street.id).street.progress.distribution).toMatchObject({recent:1,confirmedTone:'recent'});
  expect(Object.values(store.read().virtualActivities??{})).toHaveLength(1);
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
  expect(await app.enqueue([key])).toBe(0);
  vi.setSystemTime(new Date('2026-12-11T10:00:00Z'));
  await app.enqueue([key]);await app.startQueue([key],{activityMode:'plain'});await app.waitForIdle();
  expect(Object.values(store.read().virtualActivities??{})).toHaveLength(2);
 });
 it('runs flash directly for the nominated co-owner, preserving the complete archive and queue',async()=>{
  const{store,app,keys}=await setup(),key=keys[0]!;
  const source=app.unitDetail(key).source;
  const contact={...source.owners[0]!,sourcePersonId:'flash-owner',taxCode:'VRDLCU82B02A893X',fullName:'Verdi Luca',sharePercentage:30};
  await app.correct(key,{owners:[...source.owners,contact]},'');
  await app.enqueue([keys[1]!]);
  await app.startFlash({ownerTaxCodes:[contact.taxCode]},key,contact.taxCode);
  await app.waitForIdle();
  const state=store.read();
  expect(Object.keys(state.importQueue??{})).toEqual([keys[1]]);
  expect(state.runs.at(-1)?.imports?.[key]?.crmId).toBeTruthy();
  expect(Object.values(state.virtualPeople).map(person=>person.taxCode)).toEqual([contact.taxCode]);
  expect(app.unitDetail(key).source.owners).toHaveLength(source.owners.length+1);
  expect(Object.values(state.virtualActivities??{})).toHaveLength(0);
 });
 it('defers an incomplete CRM activity read once without creating or counting a success',async()=>{
  const{store,keys}=await setup();let reads=0;
  class PartialHistory extends SimulationProvider{override async port(){const port=await super.port();port.readActivityHistory=async()=>{reads++;return{records:[],propertyComplete:false,clientComplete:true,checkedAt:new Date().toISOString()};};return port;}}
  const app=new TerritoryApplication(store,new PartialHistory(store,0));await app.enqueue([keys[0]!]);await app.startQueue([keys[0]!],{activityMode:'plain'});await app.waitForIdle();
  expect(reads).toBe(2);expect(Object.keys(store.read().runs.at(-1)!.imports??{})).toHaveLength(0);
  expect(Object.values(store.read().virtualActivities??{})).toHaveLength(0);expect(Object.keys(store.read().importQueue??{})).toHaveLength(0);
  expect(Object.keys(store.read().runs.at(-1)!.skipped??{})).toHaveLength(1);
 });
 it('blocks another property of the client after an uncertain save, even when CRM temporarily hides it',async()=>{
  const{store,keys}=await setup();
  class LostResponse extends SimulationProvider{override async port(){const port=await super.port();port.readActivityHistory=async()=>({records:[],propertyComplete:true,clientComplete:true,checkedAt:new Date().toISOString()});
    port.ensureActivity=async(_id,_plan,request)=>{if(request){request.state={...request.state,submittedAt:new Date().toISOString()};await request.persist(request.state);}throw new ImportV2Error('Salvataggio da verificare','verification_failed');};return port;}}
  const app=new TerritoryApplication(store,new LostResponse(store,0));await app.enqueue(keys);await app.startQueue(keys,{activityMode:'plain'});await app.waitForIdle();
  const checkpoints=Object.values(store.read().checkpoints);expect(checkpoints.filter(cp=>cp.activityWrite?.submittedAt)).toHaveLength(1);
  expect(Object.keys(store.read().runs.at(-1)!.imports??{})).toHaveLength(0);
 });
});
