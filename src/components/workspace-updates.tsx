"use client";
import {createContext,useContext,useEffect,useState,useCallback,useRef,type ReactNode} from 'react';
import {useRouter} from "next/navigation";
import Link from 'next/link';
import {Bell,Star,Check} from 'lucide-react';
import type {HistoricalUpdate} from '@/lib/property-lifecycle/read-models/update-history';
import type {UpdateRecap,WorkspaceFeedItem} from '@/lib/workspace-update-model';
import {formatCurrency,formatDate,formatNumber} from '@/lib/formatting';
import {EXIT_LABELS} from '@/lib/property-lifecycle/read-models/intelligence';
type State={feed?:WorkspaceFeedItem[];updates?:Record<string,Record<string,UpdateRecap>>;notices:Record<string,Record<string,string>>;favorites:string[]};
const Context=createContext<{state:State;save:(body:unknown)=>Promise<void>;error:string}|null>(null);
export function WorkspaceUpdates({children}:{children:ReactNode}){
 const router=useRouter(),requestSequence=useRef(0);
 const [state,setState]=useState<State>({notices:{},favorites:[]}),[error,setError]=useState('');
 const refresh=useCallback(async()=>{const sequence=++requestSequence.current;try{const r=await fetch('/api/workspace-state',{cache:'no-store'});if(sequence!==requestSequence.current)return;if(r.status===401){setError('Accedi nuovamente per aggiornare gli avvisi');return;}if(!r.ok)throw Error();const next=await r.json();if(sequence!==requestSequence.current)return;setState(next);setError('');}catch{if(sequence!==requestSequence.current)return;setError('Avvisi non aggiornati; riprova tra poco');}},[]);
 useEffect(()=>{const initial=setTimeout(()=>void refresh(),0);const timer=setInterval(()=>{if(!document.hidden)void refresh()},60000);const focus=()=>void refresh();window.addEventListener('focus',focus);return()=>{clearTimeout(initial);clearInterval(timer);window.removeEventListener('focus',focus)}},[refresh]);
 async function save(body:unknown){try{const r=await fetch('/api/workspace-state',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok){await refresh();setError(r.status===409?'Sono disponibili nuove modifiche: controlla il riepilogo e riprova.':'Modifica non salvata. Riprova.');return;}await refresh();if((body as {action:string}).action==="favorite")router.refresh();}catch{setError('Modifica non salvata. Riprova.');}}
 return <Context.Provider value={{state,save,error}}>{children}</Context.Provider>;
}
export function TabNotice({tab}:{tab:string}){const c=useContext(Context),n=tab==='nuove'?c?.state.feed?.length??0:Object.keys(c?.state.notices[tab]??{}).length;return n?<span className="lr-notice-count" title={`${n} record nuovi o aggiornati da leggere`}>{n}</span>:null;}

const feedLabels:Record<string,string>={mercato:'Mercato',opportunita:'Opportunità',privati:'Radar privati',usciti:'Usciti e venduti',notizie:'Notizie'};
const feedFilters=[['new','Nuovi'],['updated','Aggiornati'],['all','Tutti']] as const;
export function WorkspaceFeed(){
 const context=useContext(Context);
 const [filter,setFilter]=useState<typeof feedFilters[number][0]>('all'),[limit,setLimit]=useState(25),[busy,setBusy]=useState('');
 const feed=context?.state.feed;
 const rows=(feed??[]).filter(row=>filter==='all'||filter===row.notice);
 return <section className="lr-workspace-feed" aria-label="Annunci e notizie da leggere">
  <div className="lr-feed-controls">
   {feedFilters.map(([id,label])=><button type="button" key={id} aria-pressed={filter===id} onClick={()=>{setFilter(id);setLimit(25)}}>{label} {feed?feed.filter(row=>id==='all'||row.notice===id).length:null}</button>)}
  </div>
  {context?.error?<p role="status">{context.error}</p>:!feed?<p role="status">Caricamento degli avvisi…</p>:null}
  {feed&&!rows.length?<p>Nessun risultato da leggere in questa vista.</p>:null}
  <ul>{rows.slice(0,limit).map(row=>{
   const key=row.tab+':'+row.id;
   const href=row.tab==='notizie'?'/intelligence?vista=notizie#notizia-'+encodeURIComponent(row.id)
    :`/casa/${encodeURIComponent(row.id)}?`+new URLSearchParams({origine:row.tab,ritorno:'/intelligence?vista=nuove'});
   return <li key={key}><div>
    <span className="lr-feed-tag">{row.notice==='new'?'Nuovo':'Aggiornato'} · {feedLabels[row.tab]}</span>
    <Link href={href} prefetch={false}>{row.title}</Link>
    {row.agency||row.changes.length?<small>{[row.agency,...row.changes].filter(Boolean).join(' · ')}</small>:null}
   </div><button type="button" disabled={Boolean(busy)} onClick={async()=>{setBusy(key);try{
    await context?.save(row.tab==='notizie'?{action:'read',tab:row.tab,id:row.id}:{action:'read-property',tab:row.tab,id:row.id,expectedHash:row.hash??undefined});
   }finally{setBusy('')}}}>{busy===key?'Salvataggio…':'Segna come letto'}</button></li>;
  })}</ul>
  {rows.length>limit?<button type="button" onClick={()=>setLimit(value=>value+25)}>Mostra altri</button>:null}
 </section>;
}
export function NotificationBell(){const c=useContext(Context);if(!c)return null;const labels:Record<string,string>={mercato:'Mercato',opportunita:'Opportunità',privati:'Privati',usciti:'Usciti e venduti',notizie:'Notizie'};const total=new Set(Object.entries(c.state.notices).flatMap(([tab,records])=>Object.keys(records).map(id=>(tab==='notizie'?'news:':'property:')+id))).size;return <details className="lr-notification-menu"><summary aria-label={`${total} record da leggere`}><Bell size={18}/>{total?<span className="lr-notice-count">{total}</span>:null}</summary><div role="region" aria-label="Notifiche interne"><strong>Aggiornamenti dell’archivio</strong><p><Link href="/intelligence?vista=nuove">Apri Nuove</Link></p>{Object.entries(labels).map(([tab,label])=><div key={tab}><Link href={`/intelligence?vista=${tab}`}>{label} <TabNotice tab={tab}/></Link><button onClick={()=>void c.save({action:'read',tab})}>Segna letti</button></div>)}{!total?<p>Nessun aggiornamento da leggere.</p>:null}{c.error?<p role="status">{c.error}</p>:null}</div></details>}
export function RecordTools({id,tab}:{id:string;tab:string}){const c=useContext(Context),[busy,setBusy]=useState(false);if(!c)return null;const active=c.state.favorites.includes(id),notice=c.state.notices[tab]?.[id];return <span className="lr-record-tools"><button disabled={busy} aria-label={active?'Rimuovi dai preferiti':'Aggiungi ai preferiti'} aria-pressed={active} onClick={async()=>{setBusy(true);try{await c.save({action:'favorite',id,active:!active})}finally{setBusy(false)}}}><Star size={15} fill={active?'currentColor':'none'}/></button>{notice?<button className="lr-unread" title="Segna questo record come letto" onClick={()=>void c.save(notice==='updated'&&tab!=='notizie'?{action:'read-property',tab,id,expectedHash:c.state.updates?.[tab]?.[id]?.hash}:{action:'read',tab,id})}>{notice==='updated'?'Aggiornato':'Nuovo'}</button>:null}</span>}
export function NewsNotice({id}:{id:string}){const c=useContext(Context),notice=c?.state.notices.notizie?.[id];return notice?<button className="lr-unread" onClick={()=>void c?.save({action:'read',tab:'notizie',id})}>{notice==='updated'?'Aggiornata':'Nuova'} · Segna letta</button>:null;}

function recapValue(field:string,value:string|number|null){
 if(value==null||value==='')return 'Non disponibile';
 if(field==='latest_asking_price'&&typeof value==='number')return formatCurrency(value);
 if(field==='earliest_market_evidence_at'||field==='site_publication')return formatDate(String(value));
 if(field==='surface_sqm'&&typeof value==='number')return formatNumber(value)+' m²';
 if(field==='latitude'||field==='longitude')return String(value);
 if(typeof value==='number')return formatNumber(value);
 const labels:Record<string,string>={...EXIT_LABELS,UNKNOWN:'Da verificare',NOT_SOLD_CONFIRMED:'Non venduto, confermato',OUR_AGENCY:'La nostra agenzia',OBSERVED_AGENCY:'Altra agenzia',private:'Privato',unknown:'Venditore da verificare',agency:'Agenzia'};
 return labels[value]??value;
}
export function PropertyUpdateRecap({id,preferredTab='mercato'}:{id:string;preferredTab?:string}){
 const c=useContext(Context),[busy,setBusy]=useState(false);
 const tabs=[...new Set([preferredTab,...['mercato','opportunita','privati','usciti']])].filter(tab=>tab!=='notizie'&&tab!=='preferiti');
 const tab=tabs.find(tab=>c?.state.notices[tab]?.[id]==='updated');
 const recap=tab?c?.state.updates?.[tab]?.[id]:undefined;
 const [historical,setHistorical]=useState<{key:string;changes:HistoricalUpdate[];error?:boolean}|null>(null);
 const key=[id,tab,recap?.hash].join(':');
 useEffect(()=>{if(!tab||!recap?.previousUnavailable)return;const controller=new AbortController();void fetch(`/api/properties/${id}/updates?tab=${tab}`,{cache:'no-store',signal:controller.signal}).then(async r=>{if(!r.ok)throw Error();const result=await r.json();if(!controller.signal.aborted)setHistorical({key,changes:result.changes});}).catch(()=>{if(!controller.signal.aborted)setHistorical({key,changes:[],error:true});});return()=>controller.abort();},[id,tab,recap?.hash,recap?.previousUnavailable,key]);
 if(!c||!tab)return null;
 const archive=historical?.key===key?historical:null;
 const changes=recap?.changes.length?recap.changes:archive?.changes??[];
 if(recap?.previousUnavailable&&archive&&!archive.error&&!changes.length)return null;

 return <section className="lr-property-update" aria-label="Riepilogo aggiornamenti dell’immobile">
 <header><div><h2>Aggiornamenti dell’immobile</h2><p>{recap?.previousUnavailable?'Cambiamenti documentati nelle letture conservate dopo la tua ultima conferma.':'Modifiche rispetto all’ultima versione che hai segnato come letta.'}</p></div><button type="button" className="lr-unread" disabled={busy} onClick={async()=>{setBusy(true);try{await c.save({action:'read-property',id,tab,expectedHash:recap?.hash})}finally{setBusy(false)}}}><Check size={14} aria-hidden="true"/>{busy?'Salvataggio…':'Segna come letto'}</button></header>
 {changes.length?<div className="lr-update-table"><table><caption className="sr-only">Confronto tra dati precedenti e attuali</caption><thead><tr><th>Dato cambiato</th><th>Prima</th><th>Adesso</th></tr></thead><tbody>{changes.map((change,index)=><tr key={change.field+index}><th scope="row">{change.label}{'at' in change?<small className="block">{formatDate(String(change.at))}{'sourceUrl' in change&&change.sourceUrl?<a href={String(change.sourceUrl)} target="_blank" rel="noreferrer"> · Fonte</a>:null}</small>:null}</th><td>{recapValue(change.field,change.before)}</td><td>{recapValue(change.field,change.after)}</td></tr>)}</tbody></table></div>:recap?.previousUnavailable||!recap?<p role="status">{!archive?'Recupero il confronto dalle letture conservate…':archive.error?'Non riesco a leggere il confronto storico: riprova riaprendo la scheda.':'Per questo vecchio avviso non è disponibile un confronto documentato. Non risultano variazioni ricostruibili dalle letture conservate dopo la tua conferma.'}</p>:<p>Sono cambiati dati di riferimento dell’archivio; i campi riepilogati risultano invariati.</p>}
 {c.error?<p role="status">{c.error}</p>:null}
 </section>;
}
