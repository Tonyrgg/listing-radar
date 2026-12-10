import {NextResponse} from 'next/server';
import {isAuthRequired} from '@/lib/auth';
import {workspaceOwner} from '@/lib/workspace-state';
import {getSupabaseServiceClient} from '@/lib/supabase/service';
import {getSourcesSummary} from '@/lib/sources-health';
import {readManualOpenTabsSummaries} from '@/lib/property-lifecycle/read-models/manual-open-tabs';
import {privateSourceOperation,sourceOperations} from '@/lib/property-lifecycle/read-models/source-operations';
export const dynamic='force-dynamic';
export async function GET(request?:Request){
 if(isAuthRequired()&&!await workspaceOwner())return NextResponse.json({error:'Accesso richiesto'},{status:401});
 try{
  const db=getSupabaseServiceClient();
  const capacityOnly=request?new URL(request.url).searchParams.get('capacity')==='1':false;
  const operationsPromise=Promise.resolve().then(async()=>{
   const result=await db.rpc('radar_source_operations',{p_capacity_only:capacityOnly});
   return result.error?null:sourceOperations(result.data);
  }).catch(()=>null);
  const headers={'Cache-Control':'private, no-store'};
  if(capacityOnly)return NextResponse.json({capacity:(await operationsPromise)?.capacity??null},{headers});
  const [archive,agencies,privates,manual,operations]=await Promise.all([
   db.from('radar_read_model_state').select('source_revision,refreshed_revision,refreshed_at,last_error').single(),
   getSourcesSummary().catch(()=>({available:false,total:0,healthy:0,broken:[],partial:[],unreadListings:0})),
   db.from('private_radar_source_health').select('source,checked_at,state,discovered_count,failed_count,diagnostics').order('source'),
   readManualOpenTabsSummaries(db).catch(()=>null),
   operationsPromise,
  ]);
  return NextResponse.json({checkedAt:new Date().toISOString(),archive:archive.error||!archive.data?{status:'unavailable',refreshedAt:null}:{status:archive.data.last_error?'error':archive.data.source_revision!==archive.data.refreshed_revision?'pending':'ready',refreshedAt:archive.data.refreshed_at},agencies,manual,operations,privates:{available:!privates.error,rows:(privates.data??[]).map(privateSourceOperation)}},{headers});
 }catch{return NextResponse.json({error:'Stato delle letture temporaneamente non disponibile'},{status:503});}
}
