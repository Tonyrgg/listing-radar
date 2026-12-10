import {describe,expect,it} from "vitest";
import {nextPropertyCheck} from "../../src/lib/property-lifecycle/read-models/next-check";

describe("controllo suggerito nel registro e nel dossier",()=>{
 const base={hasAgency:true};
 it("dà priorità all’esito rispetto al civico e alla data",()=>{
   expect(nextPropertyCheck({...base,classification:"UNKNOWN_EXIT"}).label).toBe("Verifica l’esito");
   expect(nextPropertyCheck({...base,saleStatus:"SOLD_CONFIRMED"}).label).toBe("Consulta la vendita");
 });
 it("un pin preciso da solo lascia aperta la verifica del civico",()=>{
   expect(nextPropertyCheck({...base,precision:"EXACT_COORDINATES"}).label).toBe("Individua il civico");
 });
 it("chiede la data solo dopo avere identificato l’indirizzo e l’agenzia",()=>{
   const facts={...base,civic:"16",precision:"EXACT_ADDRESS"};
   expect(nextPropertyCheck(facts).label).toBe("Verifica la data in agenzia");
   expect(nextPropertyCheck({...facts,hasAgency:false}).target).toBe("storico");
 });
 it("propone SISTER per un civico singolo con un indirizzo documentato",()=>{
   const facts={...base,preferSister:true,street:"Via Gorizia",civic:"20/A",precision:"EXACT_ADDRESS"};
   expect(nextPropertyCheck(facts).target).toBe("confronto-sister");
   for(const uncertain of [{civic:"20–22"},{precision:"EXACT_COORDINATES"},{approximateCivic:true},{street:null}]){
     expect(nextPropertyCheck({...facts,...uncertain}).label).toBe("Verifica il civico e la posizione");
   }
   expect(nextPropertyCheck({...facts,approximateCivic:true,verifiedPosition:true}).target).toBe("confronto-sister");
   expect(nextPropertyCheck({...facts,classification:"SOLD_CONFIRMED"}).target).toBe("storico");
 });
});
