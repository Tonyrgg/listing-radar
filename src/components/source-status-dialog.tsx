"use client";
import {useEffect,useRef,useState,useId} from 'react';
import {Activity,RefreshCw,TriangleAlert,X} from 'lucide-react';
import Link from 'next/link';
import {buttonClass} from './ui/primitives';
import type {SourcesSummary} from '@/lib/sources-health';
import type {ManualOpenTabsSummary} from '@/lib/property-lifecycle/read-models/manual-open-tabs';
import type {SourceCapacity,SourceOperation} from '@/lib/property-lifecycle/read-models/source-operations';
type Status={checkedAt:string;archive:{status:'unavailable'|'error'|'pending'|'ready';refreshedAt:string|null};agencies:SourcesSummary;manual?:ManualOpenTabsSummary[]|null;
 operations?:{capacity:SourceCapacity|null;agencies:SourceOperation[];external:SourceOperation[]}|null;
 privates:{available:boolean;rows:(Pick<SourceOperation,'state'|'successAt'|'created'|'updated'|'reason'> & {source:string;checked_at:string|null;discovered_count:number|null})[]}};
const portals:Record<string,string>={idealista:'Idealista',immobiliare:'Immobiliare.it',casa:'Casa.it',subito:'Subito',casadaprivato:'CasaDaPrivato'};
function date(value:string|null){return value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('it-IT',{timeZone:'Europe/Rome',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):'Non disponibile';}
const mb=(bytes:number)=>new Intl.NumberFormat('it-IT',{maximumFractionDigits:1}).format(bytes/1_000_000)+' MB';
let capacityRequest:{at:number;promise:Promise<SourceCapacity|null>}|undefined;
function readCapacity(){
 if(!capacityRequest||Date.now()-capacityRequest.at>=120_000)capacityRequest={at:Date.now(),promise:fetch('/api/source-status?capacity=1',{cache:'no-store'})
  .then(async response=>response.ok?(await response.json()).capacity??null:null).catch(()=>null)};
 return capacityRequest.promise;
}
function Counts({created,updated}:{created:number|null;updated:number|null}){
 return created==null&&updated==null?<span title="Conteggi non registrati per questa lettura">—</span>:<>{created??'—'} nuovi · {updated??'—'} aggiornati</>;
}
function OperationsTable({rows,checkedAt}:{rows:SourceOperation[];checkedAt:string}){
 return <div className="lr-reading-table"><table><thead><tr><th scope="col">Fonte</th><th scope="col">Stato e ultimo controllo</th><th scope="col">Ultima lettura riuscita</th><th scope="col">Annunci nell’ultimo controllo</th></tr></thead>
 <tbody>{rows.map(row=>{
  const stale=row.checkedAt&&Date.parse(checkedAt)-Date.parse(row.checkedAt)>48*3600000;
  const labels:Record<string,string>={CAPACITY_PAUSED:'In pausa',FAILED:'Lettura fallita',PARTIAL:'Lettura parziale',DEGRADED:'Lettura parziale',RUNNING:'In lettura',SUCCEEDED:'Riuscita',HEALTHY:'Riuscita',UNKNOWN:'In attesa della prima lettura'};
  const pending=['CAPACITY_PAUSED','RUNNING','UNKNOWN'].includes(row.state)||stale;
  return <tr key={row.id}><th scope="row">{row.name}</th><td><span className="lr-reading-status" data-state={pending?'pending':row.reason?'error':'ready'}>{(stale&&['SUCCEEDED','HEALTHY'].includes(row.state))?'Controllo non recente':labels[row.state]??'Da verificare'}</span>
   <small>{row.reason??date(row.checkedAt)}{row.reason&&row.checkedAt?' · '+date(row.checkedAt):''}</small>
   {row.retryAt?<small>Riprovabile dal {date(row.retryAt)}</small>:null}</td><td>{date(row.successAt)}</td><td><Counts created={row.created} updated={row.updated}/></td></tr>;
 })}</tbody></table></div>;
}
export function SourceStatusDialog(){
 const dialog=useRef<HTMLDialogElement>(null),opener=useRef<HTMLButtonElement>(null),generation=useRef(0),titleId=useId();
 const [data,setData]=useState<Status|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const [capacity,setCapacity]=useState<SourceCapacity|null>(null);
 useEffect(()=>{let mounted=true;void readCapacity().then(value=>{if(mounted)setCapacity(value);});return()=>{mounted=false;};},[]);
 async function reload(){const current=++generation.current;setLoading(true);setError('');try{const r=await fetch('/api/source-status',{cache:'no-store'});if(!r.ok)throw Error(r.status===401?'Accedi nuovamente per consultare le letture.':'Stato delle letture non disponibile. Riprova.');const next=await r.json();if(current===generation.current)setData(next);}catch(e){if(current===generation.current)setError(e instanceof Error?e.message:'Lettura non disponibile');}finally{if(current===generation.current)setLoading(false);}}
 const issues=[...(data?.agencies.broken??[]),...(data?.agencies.partial??[])];
 const currentCapacity=data?.operations?.capacity??capacity;
 return <><button ref={opener} type="button" className={buttonClass('secondary',{compact:true})} onClick={()=>{dialog.current?.showModal();void reload();}}>
  {currentCapacity&&currentCapacity.state!=='ok'?<TriangleAlert size={16} aria-hidden="true"/>:<Activity size={16} aria-hidden="true"/>}
  Stato delle letture{currentCapacity?.state==='warning'?' · Spazio quasi esaurito':currentCapacity?.state==='paused'?' · Mercato in pausa':''}</button>
 <dialog ref={dialog} className="lr-reading-dialog" aria-labelledby={titleId} onClose={()=>{generation.current++;setLoading(false);opener.current?.focus();}} onClick={e=>{if(e.target!==e.currentTarget)return;const r=e.currentTarget.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.currentTarget.close();}}>
  <header><div><h2 id={titleId}>Stato delle letture</h2><p>Copertura delle fonti e aggiornamento dell’archivio</p></div><button type="button" aria-label="Chiudi stato delle letture" className={buttonClass('quiet',{compact:true,icon:true})} onClick={()=>dialog.current?.close()}><X size={20}/></button></header>
  <div className="lr-reading-content" aria-busy={loading}>
   {error?<p role="alert" className="lr-reading-error">{error}{data?' Le informazioni sotto appartengono all’ultimo controllo riuscito.':''}</p>:null}
   {loading&&!data?<p role="status">Caricamento dello stato delle letture…</p>:null}
   {data?<>
    {currentCapacity?<section aria-label="Spazio per la raccolta">
      <h3>Spazio per la raccolta</h3>
      <p className="lr-reading-capacity" data-state={currentCapacity.state}>
       <strong>{mb(currentCapacity.bytes)} usati su {mb(currentCapacity.pauseBytes)} prima della pausa</strong>
       <span>{currentCapacity.state==='paused'?'Sincronizzazioni delle agenzie in pausa. I lavori restano in coda.':currentCapacity.state==='warning'?`Restano ${mb(currentCapacity.pauseBytes-currentCapacity.bytes)} prima del rinvio delle raccolte.`:`Avviso attivo da ${mb(currentCapacity.warningBytes)}.`}</span>
      </p>
    </section>:null}
    <section aria-label="Aggiornamento archivio"><h3>Archivio</h3><dl className="lr-reading-facts"><div><dt>Ultima elaborazione</dt><dd>{date(data.archive.refreshedAt)}</dd></div><div><dt>Stato</dt><dd><span className="lr-reading-status" data-state={data.archive.status}>{({ready:'Aggiornato',pending:'Nuovi dati in elaborazione',error:'Aggiornamento da riprovare',unavailable:'Stato non disponibile'})[data.archive.status]}</span></dd></div></dl></section>
    <section aria-label="Letture agenzie"><div className="lr-reading-section-heading"><h3>Agenzie</h3><span>{data.agencies.available?`${data.agencies.healthy} regolari · ${issues.length} da verificare`:'Stato non disponibile'}</span></div>
    {data.operations?.agencies.length?<OperationsTable rows={data.operations.agencies} checkedAt={data.checkedAt}/>:issues.length?<div className="lr-reading-table"><table><caption className="sr-only">Fonti agenzia da verificare</caption><thead><tr><th scope="col">Fonte</th><th scope="col">Ultima lettura</th><th scope="col" className="lr-numeric">Immobili in archivio</th></tr></thead><tbody>{issues.map(row=><tr key={row.name}><th scope="row">{row.name}</th><td>{row.note??'Lettura da verificare'}</td><td className="lr-numeric">{row.read}</td></tr>)}</tbody></table></div>:data.agencies.available?<p>{data.agencies.total?'Nessuna anomalia rilevata nelle letture delle agenzie.':'Nessuna fonte agenzia abilitata.'}</p>:<p>Non è stato possibile verificare le letture delle agenzie.</p>}
    </section>
    {data.operations?.external.length?<section aria-label="Verifiche esterne"><h3>Verifiche esterne</h3><OperationsTable rows={data.operations.external} checkedAt={data.checkedAt}/></section>:null}
    {data.manual?.length ? <section aria-label="Acquisizioni dal Worker"><h3>Acquisizioni dal Worker</h3>
    <div className="lr-reading-table"><table><thead><tr><th>Agenzia</th><th>Ultima acquisizione</th><th>Esito in archivio</th></tr></thead><tbody>{data.manual.map(row=><tr key={row.agencyId}><th scope="row">{row.agencyName}</th><td>{date(row.finishedAt)}</td><td>{row.created} nuovi · {row.updated} aggiornati · {row.unchanged} invariati{row.review ? ` · ${row.review} da verificare` : ""}{row.errors ? ` · ${row.errors} errori` : ""}</td></tr>)}</tbody></table></div>
    </section> : null}
    <section aria-label="Letture portali privati"><h3>Portali privati</h3>{!data.privates.available?<p>Stato dei portali temporaneamente non disponibile.</p>:<OperationsTable checkedAt={data.checkedAt} rows={Object.entries(portals).map(([id,name])=>{
      const row=data.privates.rows.find(r=>r.source===id);
      return {id,name,state:row?.state==='OBSERVED'?'SUCCEEDED':row?.state??'UNKNOWN',checkedAt:row?.checked_at??null,successAt:row?.successAt??null,
       created:row?.created??null,updated:row?.updated??null,reason:row?.reason??null,retryAt:null};
    })}/>}</section>
    <aside className="lr-reading-note">Una lettura bloccata conserva i dati precedenti e non dimostra la scomparsa di un annuncio. Gli URL raccolti non certificano la copertura completa. La data pubblica dell’annuncio è distinta dall’inizio del monitoraggio.</aside>
   </>:null}
  </div>
  <footer><span>{data?`Controllato il ${date(data.checkedAt)}`:''}</span><Link href="/fonti" onClick={()=>dialog.current?.close()}>Apri tutte le fonti</Link><button type="button" disabled={loading} className={buttonClass('secondary',{compact:true})} onClick={()=>void reload()}><RefreshCw size={14} aria-hidden="true"/>{loading?'Aggiornamento…':'Aggiorna'}</button></footer>
 </dialog></>;
}
