import {areaBounds,inSavedArea} from "./area-filter";
import type {GeoJsonGeometry} from "@/lib/map/types";
import {intelligenceSort} from "./intelligence-sorting";
import { opportunityAction, type OpportunityAction } from "./next-check";
import type { SupabaseClient } from "@supabase/supabase-js";

export const INTELLIGENCE_VIEWS = ["mercato", "opportunita", "privati", "usciti", "venduti", "preferiti"] as const;
export type IntelligenceView = typeof INTELLIGENCE_VIEWS[number];
export const EXIT_LABELS: Record<string, string> = {
  ACTIVE: "Online", MISSING_UNCONFIRMED: "Assenza da confermare", SOLD_CONFIRMED: "Vendita confermata",
  SOLD_PROBABLE: "Vendita probabile", UNDER_OFFER: "In trattativa", WITHDRAWN: "Ritirato",
  EXPIRED_POSSIBLE: "Possibile scadenza, da verificare", RELISTED: "Ripubblicato",
  AGENCY_CHANGED: "Cambio agenzia", UNKNOWN_EXIT: "Uscita senza esito noto",
};
export interface IntelligenceRow {
  opportunity_action?: OpportunityAction;
  owner_name?: string | null;
  floor_label?: string | null;
  public_market_date?: string|null;
  public_date_unavailable?:boolean;
  private_seller_type?: string | null; private_source?: string | null; private_image_url?: string | null;
  row_id: string; agency_listing_id: string | null; property_id: string; agency_id: string | null; agency_name: string;
  address: string; locality: string | null; state: string; sale_status: string; property_state: string;
  earliest_market_evidence_at: string; sold_at: string | null; delisted_at: string | null;
  estimated_acquisition_at: string | null; acquisition_confidence: number | null;
  agency_started_at?:string|null; days_with_agency?:number|null;agency_start_source?:string|null;agency_start_url?:string|null;agency_start_exact?:boolean;
  first_seen_at: string; last_seen_at: string; exit_classification: string; exit_confidence: number | null;
  first_asking_price: number | null; latest_asking_price: number | null; reduction_percent: number | null;
  drop_count: number; price_source_url: string | null; opportunity_score: number | null;
  base_opportunity_score?:number|null; identifiability_bonus?:number;
  reasons: string[]; evidence_summary: Record<string, unknown>;
  sold_observed_at?: string | null; classified_at?: string | null; classifier_version?: number | null;
  exit_evidence_ids?: string[]; exit_reasons?: string[]; exit_provenance?: Record<string, unknown>;
  zone_name?: string | null; observed_dom?: number | null; known_market_age?: number | null;
  price_confidence?: number | null; source_price_conflict?: boolean;
  earliest_known_asking?: number | null; earliest_known_asking_at?: string | null;
  agency_role?: string; agent_name?: string | null;
  market_evidence_provenance?: { source?: string; url?: string; observedAt?: string; claimedAt?: string; confidence?: number };
  publication_date_disagreement?: boolean;
  property_type?: string | null; surface_sqm?: number | null; rooms?: number | null;
  attributes?: Record<string,unknown>; publication_count?: number; publication_sources?: string[];
  updated_at?: string; building_id?: string | null; document_count?: number; evidence_count?: number;
  latitude?: number | null; longitude?: number | null; location_precision?: string | null;
  relaunch_count?: number; street_name?: string | null; street_number?: string | null;
  public_record_count?:number;recent_public_record_count?:number;new_territorial_signal_count?:number;
  latest_public_record_date?:string|null;latest_public_record_title?:string|null;latest_public_record_type?:string|null;
  specific_record_count?:number;building_record_count?:number;recent_building_count?:number;recent_street_count?:number;
  context_building_ids?:string[];context_street_id?:string|null;
}
export interface IntelligenceFilters {
  action?:string;
  favoriteIds?:string[];
  workArea?:string;
  view: IntelligenceView; page: number; sort?:string; direction?:string; query?: string; classification?: string;
  agency?: string; locality?: string; zone?: string; state?: string;
  minimumAge?: number; minimumScore?: number; minimumReduction?: number;
  propertyType?: string; minimumPrice?: number; maximumPrice?: number; minimumSqm?: number; maximumSqm?: number;
  reduced?: string; source?: string; publicRecords?:string;
  civic?: string; street?: string; coordinates?: string; locationPrecision?: string;
}
export function marketAgeLabel(firstSeen: string, earliest: string | null, end: string | number): string {
  const publicDate = earliest && Date.parse(earliest) < Date.parse(firstSeen);
  const ended=typeof end === "number" ? end : Date.parse(end);
  if (ended < Date.parse(publicDate ? earliest : firstSeen)) return "Età mercato non ricostruibile";
  const days = observableDays(publicDate ? earliest : firstSeen, end);
  if (days == null) return "Anzianità da verificare";
  return publicDate ? `Sul mercato da almeno ${days} giorni` : `Monitorato da ${days} giorni`;
}
const registerFields = [
  "row_id","property_id","address","agency_id","agency_name","agency_started_at","agency_start_exact","agency_start_source",
  "days_with_agency","drop_count","earliest_market_evidence_at","first_seen_at","last_seen_at","exit_classification","classified_at",
  "identifiability_bonus","latest_asking_price","locality","opportunity_score","private_image_url","private_seller_type","private_source",
  "property_state","property_type","reasons","reduction_percent","rooms","sale_status","sold_at","sold_observed_at","source_price_conflict",
  "street_name","street_number","surface_sqm","zone_name","latitude","longitude","location_precision",
  "owner_name:attributes->>ownerName","floor_label:attributes->>floor",
].join(",");

function intelligenceRequest(db:SupabaseClient,filters:IntelligenceFilters) {
  const opportunities = filters.view === "opportunita";
  let request=db.from(opportunities ? "radar_opportunity_live_archive" : filters.view === "privati" ? "radar_private_live_archive" : "radar_property_live_archive")
    .select(opportunities ? registerFields + ",opportunity_action" : registerFields);
  if(filters.view==="preferiti")request=request.in("property_id",filters.favoriteIds?.length?filters.favoriteIds:["00000000-0000-0000-0000-000000000000"]);
  for(const [column,choice] of [["street_number",filters.civic],["street_name",filters.street]] as const){
    if(choice === "yes")request=request.not(column,"is",null).neq(column,"");
    if(choice === "no")request=request.or(`${column}.is.null,${column}.eq.`);
  }
  if(filters.coordinates === "yes")request=request.not("latitude","is",null).not("longitude","is",null);
  if(filters.coordinates === "no")request=request.or("latitude.is.null,longitude.is.null");
  if(filters.locationPrecision === "UNKNOWN")request=request.or("location_precision.is.null,location_precision.eq.UNKNOWN");
  else if(filters.locationPrecision && ["EXACT_ADDRESS","EXACT_COORDINATES","STREET_ONLY","APPROXIMATE_AREA"].includes(filters.locationPrecision))request=request.eq("location_precision",filters.locationPrecision);
  if(filters.publicRecords==="documents")request=request.gt("public_record_count",0);
  if(filters.publicRecords==="recent")request=request.gt("recent_public_record_count",0);
  if(filters.publicRecords==="signals")request=request.gt("new_territorial_signal_count",0);
  if(filters.publicRecords==='specific')request=request.gt('specific_record_count',0);
  if(filters.publicRecords==='building')request=request.gt('building_record_count',0);
  if(filters.publicRecords==='building_recent')request=request.gt('recent_building_count',0);
  if(filters.publicRecords==='street_recent')request=request.gt('recent_street_count',0);
  if (filters.view === "venduti") request=request.in("exit_classification", ["SOLD_CONFIRMED", "SOLD_PROBABLE"]);
  if (filters.view === "usciti") request=request.in("exit_classification", ["SOLD_CONFIRMED", "SOLD_PROBABLE", "WITHDRAWN", "RELISTED", "AGENCY_CHANGED", "UNKNOWN_EXIT", "MISSING_UNCONFIRMED"]);
  if (opportunities) {
    request=request.gt("opportunity_score", 0).not("exit_classification", "in", "(SOLD_CONFIRMED,SOLD_PROBABLE)").neq("sale_status", "SOLD_CONFIRMED").neq("agency_role", "OUR_AGENCY");
    const action = opportunityAction(filters.action);
    if (action) request = request.eq("opportunity_action", action);
  }
  if (filters.classification && EXIT_LABELS[filters.classification]) request=request.eq("exit_classification", filters.classification);
  if (filters.query?.trim()) {
    const term=filters.query.trim().replace(/[%_\\,()]/g, "").slice(0,120);
    if(term)request=request.or(`address.ilike.%${term}%,agency_name.ilike.%${term}%,zone_name.ilike.%${term}%,locality.ilike.%${term}%`);
  }
  if (filters.agency && /^[0-9a-f-]{36}$/i.test(filters.agency)) request=request.eq("agency_id",filters.agency);
  if (filters.locality) request=request.eq("locality",filters.locality.slice(0,80));
  if (filters.zone?.trim()) request=request.ilike("zone_name",`%${filters.zone.trim().replace(/[%_\\]/g,"").slice(0,80)}%`);
  if (filters.state && ["ACTIVE","EXIT_PENDING","CLOSED_SOLD","CLOSED_WITHDRAWN","CLOSED_SWITCHED","CLOSED_TO_PRIVATE","OFF_MARKET_NO_SALE_EVIDENCE"].includes(filters.state)) request=request.eq("state",filters.state);
  if(filters.propertyType)request=request.ilike("property_type",`%${filters.propertyType.replace(/[%_\\]/g, "").slice(0,60)}%`);
  if(filters.source)request=request.contains("publication_sources",[filters.source.slice(0,100)]);
  if(filters.reduced==="yes")request=request.gt("drop_count",0);
  if(filters.reduced==="no")request=request.eq("drop_count",0);
  for(const [field,min,max] of [["latest_asking_price",filters.minimumPrice,filters.maximumPrice],["surface_sqm",filters.minimumSqm,filters.maximumSqm]] as const){
    if(min!=null && Number.isFinite(min) && min>=0)request=request.gte(field,min);
    if(max!=null && Number.isFinite(max) && max>=0)request=request.lte(field,max);
  }
  for (const [key,value,maximum] of [["known_market_age",filters.minimumAge,36500],["opportunity_score",filters.minimumScore,100],["reduction_percent",filters.minimumReduction,100]] as const) {
    if (value != null && Number.isFinite(value) && value >= 0) request=request.gte(key,Math.min(maximum,value));
  }
  return request;
}
export async function readIntelligence(db:SupabaseClient,filters:IntelligenceFilters){
 const size=40,sort=intelligenceSort(filters.sort,filters.direction,filters.view),offset=(filters.page-1)*size;
 let rows:IntelligenceRow[]=[];
 if(filters.workArea){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(filters.workArea))return{rows:[],hasNext:false};
  const area=await db.from("map_areas").select("id,geometry").eq("id",filters.workArea).maybeSingle();
  if(area.error)throw new Error(area.error.message);
  const geometry=area.data?.geometry as GeoJsonGeometry|undefined,bounds=geometry&&areaBounds(geometry);
  if(!geometry||!bounds)return{rows:[],hasNext:false};
  // Filter the entire ordered candidate stream before pagination. Bounding-box
  // predicates keep the read small; polygon holes/corners are checked exactly.
  const batch=500,target=offset+size+1;
  for(let start=0;start<20000;start+=batch){
   const result=await intelligenceRequest(db,filters).gte("latitude",bounds.south).lte("latitude",bounds.north).gte("longitude",bounds.west).lte("longitude",bounds.east).order(sort.field!,{ascending:sort.ascending,nullsFirst:false}).order("row_id").range(start,start+batch-1);
   if(result.error)throw new Error(result.error.message);
   const candidates=(result.data??[]) as unknown as IntelligenceRow[];
   rows.push(...candidates.filter(row=>inSavedArea(row,geometry)));
   if(rows.length>=target||candidates.length<batch)break;
   if(start+batch>=20000)throw new Error("Filtro zona oltre il limite di lettura: restringi gli altri filtri");
  }
  rows=rows.slice(offset,offset+size+1);
 }else{
  const result=await intelligenceRequest(db,filters).order(sort.field!,{ascending:sort.ascending,nullsFirst:false}).order("row_id").range(offset,offset+size);
  if(result.error)throw new Error(result.error.message);
  rows=(result.data??[]) as unknown as IntelligenceRow[];
 }
 const privateRows=rows.filter(r=>r.private_source);
 if(privateRows.length){
  const dates=await db.from("private_publications").select("property_id,first_public_evidence_at,first_seen_at").in("property_id",privateRows.map(r=>r.property_id)).eq("state","ACTIVE");
  for(const row of privateRows){row.public_date_unavailable=!!dates.error;const base=row.earliest_market_evidence_at&&Date.parse(row.earliest_market_evidence_at)<Date.parse(row.first_seen_at)?[row.earliest_market_evidence_at]:[];const known=[...base,...(dates.data??[]).filter(d=>d.property_id===row.property_id&&d.first_public_evidence_at&&Date.parse(d.first_public_evidence_at)<Date.parse(d.first_seen_at)).map(d=>d.first_public_evidence_at as string)].sort();row.public_market_date=known[0]??null;if(known[0]&&Date.parse(known[0])<Date.parse(row.earliest_market_evidence_at))row.earliest_market_evidence_at=known[0];}
 }

 return {rows:rows.slice(0,size),hasNext:rows.length>size};
}

export interface AgencyMarketIntelligence { agency_id: string; name: string; market_role: string; active_listings: number;
  median_known_age: number | null; sold_observed: number; stale_listing_count: number; unknown_exit_count: number }
export async function readAgencyMarketIntelligence(db: SupabaseClient): Promise<AgencyMarketIntelligence[]> {
  const result = await db.from("market_observer_agency_intelligence")
    .select("agency_id,name,market_role,active_listings,median_known_age,sold_observed,stale_listing_count,unknown_exit_count")
    .gt("monitored_count",0).order("name").limit(50);
  if (result.error) throw new Error(result.error.message); return (result.data ?? []) as AgencyMarketIntelligence[];
}

export function observableDays(start: string | null, end: string | number): number | null {
  if (!start) return null;
  const first=Date.parse(start), last=typeof end === "number" ? end : Date.parse(end);
  return Number.isFinite(first) && Number.isFinite(last) ? Math.max(0,Math.floor((last-first)/86_400_000)) : null;
}
