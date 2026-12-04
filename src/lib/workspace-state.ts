import type {RecordVersion,RecordFields,WorkspacePreference} from './workspace-update-model';
import 'server-only';
import {createHash} from 'node:crypto';
import {unstable_cache} from 'next/cache';
import {getCurrentUser} from '@/lib/auth';
import {getSupabaseServiceClient} from '@/lib/supabase/service';
import {readNewsCandidates} from '@/lib/property-lifecycle/buildings/news-read-model';
export const noticeTabs=['mercato','opportunita','privati','usciti','notizie'] as const;
export type NoticeTab=typeof noticeTabs[number];
export type NoticeSnapshot=Record<string,Record<string,RecordVersion>>;
export function recordFingerprint(value:unknown){return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,20);}
export async function workspaceOwner(){const user=await getCurrentUser(),allowed=process.env.AUTH_ALLOWED_EMAIL?.trim().toLowerCase();return user&&(!allowed||user.email?.toLowerCase()===allowed)?user.id:null;}
export async function readWorkspacePreferences(owner:string|null){
 if(!owner)return [];
 const db = getSupabaseServiceClient();
 const rows: WorkspacePreference[] = [];
 const pageSize = 500;
 let cursor: string | undefined;
 while (true) {
  const page = db.from('app_settings').select('key,value,updated_at')
   .like('key', `workspace:${owner}:%`).order('key').limit(pageSize);
  if (cursor) page.gt('key', cursor);
  const { data, error } = await page;
  if (error || !data) throw new Error('Preferenze temporaneamente non disponibili');
  rows.push(...data);
  if (data.length < pageSize) return rows;
  cursor = data.at(-1)!.key;
 }
}
export async function readFavoriteIds(){const owner=await workspaceOwner(),rows=await readWorkspacePreferences(owner);return rows.filter(r=>r.key.startsWith(`workspace:${owner}:favorite:`)&&r.value===true).map(r=>r.key.split(':').at(-1)!);}
export const latestWorkspaceSnapshot=unstable_cache(async()=>{
 const db=getSupabaseServiceClient(),snapshot:NoticeSnapshot=Object.fromEntries(noticeTabs.map(tab=>[tab,{}]));
 const agencies=await db.from('agencies').select('id,name');
 const names=new Map((agencies.data??[]).map(a=>[a.id,a.name]));
 for(let offset=0;offset<20000;offset+=1000){
  const r=await db.from('radar_property_live_archive').select('property_id,address,latest_asking_price,exit_classification,sale_status,agency_role,private_seller_type,opportunity_score,drop_count,agency_id,row_id,earliest_market_evidence_at,surface_sqm,rooms,property_type,street_number,first_seen_at,street_name').order('property_id').order('row_id').range(offset,offset+999);if(r.error)throw new Error('Notifiche archivio non disponibili');
  for(const row of r.data??[]){
   const id=row.property_id,fields:RecordFields={...Object.fromEntries(Object.entries(row).filter(([key,value])=>!['property_id','row_id','agency_id','first_seen_at','opportunity_score','street_name'].includes(key)&&(value===null||typeof value==='string'||typeof value==='number'))),agency_id:row.agency_id??null,agency_name:row.agency_id?names.get(row.agency_id)??'Agenzia non specificata':null};
   const version={hash:recordFingerprint(fields),fields,at:row.first_seen_at,street:row.street_name},closed=['SOLD_CONFIRMED','SOLD_PROBABLE'].includes(row.exit_classification);
   snapshot.mercato![id]=version;
   if(row.opportunity_score>0&&!closed&&row.sale_status!=='SOLD_CONFIRMED'&&row.agency_role!=='OUR_AGENCY')snapshot.opportunita![id]=version;
   if(row.private_seller_type&&!closed&&row.sale_status!=='SOLD_CONFIRMED'&&row.agency_role!=='OUR_AGENCY')snapshot.privati![id]=version;
   if(['SOLD_CONFIRMED','SOLD_PROBABLE','WITHDRAWN','RELISTED','AGENCY_CHANGED','UNKNOWN_EXIT','MISSING_UNCONFIRMED'].includes(row.exit_classification))snapshot.usciti![id]=version;
  }
  if((r.data?.length??0)<1000)break;
  if(offset===19000)throw new Error('Notifiche: archivio oltre il limite di lettura');
 }
 for(const c of await readNewsCandidates(db,Date.now()))if(c.utility!=="ARCHIVE_ONLY")snapshot.notizie![c.id]={hash:recordFingerprint(c.signature),fields:{address:c.title},at:c.anchor.event_date};
 return snapshot;
},['workspace-notifications-v4-details'],{revalidate:60,tags:['lifecycle']});
