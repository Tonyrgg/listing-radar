"use client";
import { useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {SlidersHorizontal,X} from "lucide-react";
import {buttonClass} from "./ui/primitives";
function subscribe(listener:()=>void){const m=window.matchMedia("(min-width:900px)");m.addEventListener("change",listener);return()=>m.removeEventListener("change",listener)}
function getDesktop(){return window.matchMedia("(min-width:900px)").matches}
export function RadarFilterPanel({count,filters,activeFilters,shortcuts,children}:{count:number;filters:ReactNode;activeFilters:ReactNode;shortcuts?:ReactNode;children:ReactNode}){
 const desktop=useSyncExternalStore(subscribe,getDesktop,()=>true);
 const [expanded,setExpanded]=useState<boolean|null>(null);
 const open=expanded??desktop;
 const sidebarId=useId(),toggle=useRef<HTMLButtonElement>(null);
 function close(){setExpanded(false);toggle.current?.focus();}
 return <div className="lr-radar-body" data-filters={open?"open":"closed"}>
  <section className="lr-radar-results" aria-label="Risultati immobili">
   <div className="lr-radar-tools">{shortcuts}<button ref={toggle} type="button" className="lr-filter-toggle" onClick={()=>setExpanded(!open)} aria-expanded={open} aria-controls={sidebarId}><SlidersHorizontal size={15} aria-hidden="true"/>{open?"Nascondi filtri":"Mostra filtri"}{count?<span aria-label={`${count} attivi`}>{count}</span>:null}</button></div>
   {activeFilters}
   {children}
  </section>
  <aside id={sidebarId} hidden={!open} className="lr-radar-filters" aria-label="Filtri immobili"
    onKeyDown={event=>{if(event.key==="Escape"){event.preventDefault();close();}}}>
   <header><h2>Filtri</h2><div className="lr-filter-actions">
     <button type="submit" form="radar-filter-form" className={buttonClass("primary",{compact:true})}>Applica filtri</button>
     <button type="button" onClick={close} aria-label="Chiudi filtri"><X size={18} aria-hidden="true"/></button>
   </div></header>{filters}
  </aside>
 </div>;
}
