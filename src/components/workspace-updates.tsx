"use client";
import {createContext,useContext,useEffect,useState,useCallback,useRef,type ReactNode} from 'react';
import {useRouter} from "next/navigation";
import Link from 'next/link';
import {Bell,Star,Check,ArrowRight,ChevronLeft,ChevronRight} from 'lucide-react';
import type {HistoricalUpdate} from '@/lib/property-lifecycle/read-models/update-history';
import type {UpdateRecap,WorkspaceFeedItem} from '@/lib/workspace-update-model';
import {formatCurrency,formatDate,formatDateTime,formatNumber} from '@/lib/formatting';
import {PropertyThumbnail} from '@/components/property-thumbnail';
import {displayPropertyAddress} from '@/lib/property-lifecycle/read-models/display-address';
import {propertyNoticeTabs} from '@/lib/workspace-update-model';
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
export function TabNotice({ tab }: { tab: string }) {
 const count = useContext(Context)?.state.feed?.length ?? 0;
 return tab === 'nuove' && count > 0 ? <span className="lr-notice-count" aria-label={`${count} da leggere`}>{count}</span> : null;
}

const feedLabels = { mercato:'Mercato', opportunita:'Opportunità', privati:'Radar privati', usciti:'Usciti e venduti', notizie:'Notizie' };
const feedFilters = [['all','Tutti'], ['new','Nuovi'], ['updated','Aggiornati']] as const;
const feedPageSize = 25;

export function WorkspaceFeed() {
 const context = useContext(Context);
 const [filter, setFilter] = useState<typeof feedFilters[number][0]>('all');
 const [page, setPage] = useState(0);
 const [busy, setBusy] = useState('');
 const feed = context?.state.feed;
 const rows = (feed ?? []).filter(row => filter === 'all' || filter === row.notice);
 const lastPage = Math.max(0, Math.ceil(rows.length / feedPageSize) - 1);
 const currentPage = Math.min(page, lastPage);
 const visible = rows.slice(currentPage * feedPageSize, (currentPage + 1) * feedPageSize);
 const thumbnailIds = visible.filter(row => row.tab !== 'notizie').map(row => row.id).sort().join(',');
 const [photoPage, setPhotoPage] = useState<{ ids: string; urls: Record<string, string> }>();
 useEffect(() => {
  if (!thumbnailIds) return;
  const controller = new AbortController();
  const url = '/api/workspace-state?' + new URLSearchParams({ thumbnails: thumbnailIds });
  void fetch(url, { signal: controller.signal }).then(async response => {
   if (!response.ok || controller.signal.aborted) return;
   const { photos } = await response.json() as { photos: Record<string, string> };
   if (!controller.signal.aborted) setPhotoPage({ ids: thumbnailIds, urls: photos });
  }).catch(() => { /* Keep the fallback icon if photos cannot be fetched. */ });
  return () => controller.abort();
 }, [thumbnailIds]);


 async function acknowledge(items: WorkspaceFeedItem[], key: string) {
  setBusy(key);
  try {
   await context?.save({ action: 'read-visible', items: items.map(row => ({ id: row.id, tab: row.tab, expectedHash: row.hash })) });
  } finally { setBusy(''); }
 }

 return <section className="lr-workspace-feed" aria-label="Notifiche da leggere">
  <div className="lr-feed-toolbar">
   <div className="lr-feed-controls" aria-label="Filtra gli avvisi">
    {feedFilters.map(([id, label]) => <button type="button" key={id} aria-pressed={filter === id}
     onClick={() => { setFilter(id); setPage(0); }}>{label}{feed && <span>{id === 'all' ? feed.length : feed.filter(row => row.notice === id).length}</span>}</button>)}
   </div>
   {visible.length > 1 && <button className="lr-feed-action" type="button" disabled={Boolean(busy)}
    onClick={() => void acknowledge(visible, 'visible')}>{busy === 'visible' ? 'Salvataggio…' : 'Segna come letti i visibili'}</button>}
  </div>
  {context?.error && <p className="lr-feed-message" role="status">{context.error}</p>}
  {!feed && !context?.error && <p className="lr-feed-message" role="status">Caricamento degli avvisi…</p>}
  {feed && !rows.length && <div className="lr-feed-message"><strong>{filter === 'all' ? 'Sei in pari' : 'Nessun avviso in questo filtro'}</strong>
   <p>{filter === 'all' ? 'I prossimi annunci e aggiornamenti compariranno qui.' : 'Scegli Tutti per vedere gli altri avvisi da leggere.'}</p></div>}
  {visible.length > 0 && <>
   <div className="lr-feed-columns" aria-hidden="true"><span>Immobile o notizia</span><span>Novità</span><span>Azioni</span></div>
   <ul className="lr-feed-list">
    {visible.map(row => {
     const key = row.tab + ':' + row.id;
     const href = row.tab === 'notizie' ? '/intelligence?vista=notizie&periodo=all#notizia-' + encodeURIComponent(row.id)
      : `/casa/${encodeURIComponent(row.id)}?` + new URLSearchParams({ origine: row.tab, ritorno:'/intelligence?vista=nuove' });
     const statusLabel = row.notice === 'updated' ? 'Aggiornato' : row.tab === 'usciti' ? 'Da leggere' : 'Nuovo';
     const details = [feedLabels[row.tab], row.agency, row.tab === 'usciti' && row.outcome ? EXIT_LABELS[row.outcome] : null].filter(Boolean).join(' · ');
     const property = row.tab !== 'notizie';
     const address = property && row.street ? displayPropertyAddress(row.street, row.street, row.civic) : row.title;
     const missingAddress = property && (!row.street ? row.civic ? `Via non disponibile · Civico ${row.civic}` : 'Indirizzo da verificare'
      : !row.civic ? 'Civico non disponibile' : null);
     const thumbnail = photoPage?.ids === thumbnailIds ? photoPage?.urls[row.id] : undefined;
     return <li key={key} className="lr-feed-row">
      <div className="lr-feed-identity">
       <Link className="lr-feed-property" href={href} prefetch={false}>
        {property && <PropertyThumbnail src={thumbnail} address={address} preview/>}
        <span className="lr-feed-property-text">
         <strong>{address}<ArrowRight size={14} aria-hidden="true"/></strong>
         <small>{details}</small>
         {missingAddress && <small>{missingAddress}</small>}
        </span>
       </Link>
      </div>
      <div className="lr-feed-summary">
       <span className="lr-feed-status" data-status={row.notice}>{statusLabel}</span>
       {row.changes.length > 0 ? <div className="lr-feed-changes">
        {row.changes.slice(0, 2).map(change => <FeedChange key={change.field} change={change}/>)}
        {row.changes.length > 2 && <details><summary>Altre modifiche ({row.changes.length - 2})</summary>
         {row.changes.slice(2).map(change => <FeedChange key={change.field} change={change}/>)}</details>}
       </div> : row.notice === 'new' ? <div className="lr-feed-changes">
        {row.price !== null && <span>{row.tab === 'usciti' ? 'Ultimo prezzo richiesto ' : ''}{formatCurrency(row.price)}</span>}
        {row.createdAt && <small>Notifica creata il <time dateTime={row.createdAt}>{formatDateTime(row.createdAt)}</time></small>}
       </div> : <small>{row.tab === 'notizie' ? 'Apri la notizia' : 'Apri la scheda per vedere il confronto'}</small>}
      </div>
      <button className="lr-feed-action" type="button" disabled={Boolean(busy)}
       aria-label={`Segna come letto: ${address}`} onClick={() => void acknowledge([row], key)}>
       <Check size={15} aria-hidden="true"/>{busy === key ? 'Salvataggio…' : 'Segna come letto'}
      </button>
     </li>;
    })}
   </ul>
  </>}
  {lastPage > 0 && <div className="lr-feed-pages" aria-label="Pagine degli avvisi">
   <button className="lr-feed-action" type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={15} aria-hidden="true"/>Indietro</button>
   <span>{currentPage + 1} di {lastPage + 1}</span>
   <button className="lr-feed-action" type="button" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>Avanti<ChevronRight size={15} aria-hidden="true"/></button>
  </div>}
 </section>;
}

function FeedChange({ change }: { change: WorkspaceFeedItem['changes'][number] }) {
 return <div className="lr-feed-change"><span>{change.label}</span>
  <span><span className="lr-feed-before"><span className="sr-only">Prima </span>{recapValue(change.field, change.before)}</span><ArrowRight size={12} aria-hidden="true"/>
  <strong><span className="sr-only">Ora </span>{recapValue(change.field, change.after)}</strong></span></div>;
}

export function NotificationBell() {
 const count = useContext(Context)?.state.feed?.length ?? 0;
 return <Link className="lr-notification-link" href="/intelligence?vista=nuove"
  aria-label={count ? `Notifiche, ${count} da leggere` : 'Notifiche'} prefetch={false}>
  <Bell size={18} aria-hidden="true"/>{count > 0 && <span className="lr-notice-count" aria-hidden="true">{count}</span>}
 </Link>;
}

export function RecordTools({ id, tab, dossier = false }: { id: string; tab: string; dossier?: boolean }) {
 const context = useContext(Context), [busy, setBusy] = useState(false);
 if (!context) return null;
 const favorite = context.state.favorites.includes(id);
 const notice = context.state.feed?.find(row => row.id === id && row.tab !== 'notizie' && (dossier || row.tab === tab));
 return <span className="lr-record-tools">
  <button type="button" disabled={busy} aria-label={favorite ? 'Rimuovi dai preferiti' : 'Aggiungi ai preferiti'} aria-pressed={favorite}
   onClick={async () => { setBusy(true); try { await context.save({ action:'favorite', id, active:!favorite }); } finally { setBusy(false); } }}>
   <Star size={15} fill={favorite ? 'currentColor' : 'none'}/></button>
  {notice && (!dossier || notice.notice === 'new') && <button type="button" className="lr-unread"
   title="Segna questo immobile come letto" onClick={() => void context.save({ action:'read-property', tab:notice.tab, id, expectedHash:notice.hash })}>
   {notice.notice === 'updated' ? 'Aggiornato' : 'Nuovo'}</button>}
 </span>;
}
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
export function PropertyUpdateRecap({id}:{id:string}){
 const c=useContext(Context),[busy,setBusy]=useState(false);
 const tab=propertyNoticeTabs.find(tab=>c?.state.notices[tab]?.[id]==='updated');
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
