import { describe, expect, it, vi } from "vitest";
import { chromium, type Locator } from "playwright";

import { actionablePersonValidationMessages, chooseLookupRecordCandidate, choosePersonLookupCandidate, editableLinkedOwnerships, lookupCommitConfirmed, ownershipSyncConfirmed, personLookupTerms, propertyAddressFilterTerms, propertySubtype, protectedUnknownOwnerships, sameCrmRecordId } from "../src/import-v2/tecnocloud-ui-port.js";
it('recognizes an already selected accented birthplace written with an apostrophe in the source',()=>{
 expect(lookupCommitConfirmed({value:'CANTÙ (CO)',expected:"CANTU'",visibleOptionCount:0,optionMarkedSelected:false,readonly:true,hasSelectionClass:true,dependentFieldsVisible:true})).toBe(true);
});
import { TecnocloudUiV2Port } from "../src/import-v2/tecnocloud-ui-port.js";
import type { ImportV2Plan } from "../src/import-v2/model.js";

describe("Ricerca nominativo nel lookup", () => {
  it("seleziona per id verificato anche quando il nominativo resta fuori dai primi 20 risultati", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.setContent(`<section role="dialog"><c-lookup><label>Cliente</label><div class="slds-combobox_container"><input placeholder="Cerca"></div></c-lookup><label for="quota">Quota</label><input id="quota"></section>
        <script>const lookup=document.querySelector('c-lookup'), input=lookup.querySelector('input'), container=lookup.querySelector('div');let selected='';Object.defineProperty(lookup,'value',{get(){return selected},set(value){selected=value;input.value='Rosa Antonia Mitolo';input.readOnly=true;container.classList.add('slds-has-selection')}});</script>`);
      const port = new TecnocloudUiV2Port(page);
      const internal = port as unknown as { fillPersonLookup: (component: Locator, input: Locator, personId: string, terms: string[], dependent: Locator, minimum: number, label: string) => Promise<void> };
      const component = page.locator("c-lookup");
      await internal.fillPersonLookup(component, component.locator("input"), "001RD00001DfsULYAZ", ["ROSA ANTONIA MITOLO"], page.locator("#quota"), 1, "Cliente comproprietario");
      expect(await component.evaluate((element: HTMLElement & { value?: string }) => element.value)).toBe("001RD00001DfsULYAZ");
      expect(await component.locator("input").getAttribute("readonly")).not.toBeNull();
    } finally { await browser.close(); }
  });

  it("conferma Cliente nel modulo correlato anche con Quota in c-input-field", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.setContent(`<section role="dialog"><c-lookup><label>Cliente</label><div class="slds-combobox_container"><input placeholder="Cerca"><ul></ul></div></c-lookup><c-picklist><label>Ruolo</label><button>Comproprietario</button></c-picklist><c-input-field><label for="quota">Quota</label><input id="quota"></c-input-field></section>
        <script>const i=document.querySelector('input'), u=document.querySelector('ul'); i.oninput=()=>{u.innerHTML='<li role="option" data-id="001RD00000ywHCnYAM">Mario Rossi</li>';};u.onclick=()=>{i.readOnly=true;i.parentElement.classList.add('slds-has-selection');u.innerHTML='';};</script>`);
      const port = new TecnocloudUiV2Port(page);
      const internal = port as unknown as { pick: (...args: unknown[]) => Promise<void>; fillOwnershipForm: (dialog: Locator, desired: unknown, select: boolean) => Promise<void> };
      vi.spyOn(internal, "pick").mockResolvedValue();
      await internal.fillOwnershipForm(page.locator('[role="dialog"]'), { personId: "001RD00000ywHCnYAM", taxCode: "RSSMRA80A01A893P", fullName: "Rossi Mario", phones: [], role: "Comproprietario", sharePercentage: 50 }, true);
      expect(await page.locator('#quota').inputValue()).toBe("50");
      expect(await page.locator('c-lookup input').getAttribute('readonly')).not.toBeNull();
    } finally { await browser.close(); }
  }, 15_000);

  it("mantiene il principale Cloud quando SISTER propone per primo il comproprietario", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<body><h1>IM - VIA TEST</h1><div>Indirizzo Completo Immobile</div><label>Catasto Foglio</label></body>" }));
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const port = new TecnocloudUiV2Port(page);
      const owners = [
        { personId: "mario", taxCode: "RSSMRA80A01A893P", sharePercentage: 50, role: "Proprietario Principale", rightType: "Proprietà", linkId: "primary" },
        { personId: "luca", taxCode: "VRDLCU82B02A893X", sharePercentage: 50, role: "Comproprietario", rightType: "Proprietà", linkId: "linked" },
      ];
      const internal = port as unknown as { readOwnerships: () => Promise<typeof owners>; syncPrimaryOwnership: (...args: unknown[]) => Promise<boolean>; addOwnership: (...args: unknown[]) => Promise<void>; deleteOwnership: (...args: unknown[]) => Promise<void> };
      vi.spyOn(internal, "readOwnerships").mockResolvedValue(owners);
      const sync = vi.spyOn(internal, "syncPrimaryOwnership").mockResolvedValue(false);
      const add = vi.spyOn(internal, "addOwnership").mockResolvedValue();
      const remove = vi.spyOn(internal, "deleteOwnership").mockResolvedValue();
      const result = await port.replaceManagedOwnerships("property", [...owners].reverse().map((o, i) => ({ ...o, fullName: o.personId, phones: [], role: i === 0 ? "Proprietario Principale" : "Comproprietario" })));
      expect(result.owners.find(o => o.role === "Proprietario Principale")?.personId).toBe("mario");
      expect(add).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      await expect(port.replaceManagedOwnerships("property", [{ personId: "other", taxCode: "BNCNNA80B42A893X", fullName: "Other", phones: [], sharePercentage: 100, role: "Proprietario Principale" }])).rejects.toThrow(/senza cambiare proprietario/);
      expect(sync).not.toHaveBeenCalled();
    } finally { await browser.close(); }
  });
  it("affianca all'ordine SISTER quello che il gestionale usa per proporre i record", () => {
    expect(personLookupTerms("Coviello Caterina", "CVLCRN36E57A893C"))
      .toEqual(["Caterina Coviello", "Coviello Caterina"]);
  });

  it("separa anche i cognomi composti usando il codice fiscale", () => {
    expect(personLookupTerms("De Ruvo Vito Antonio", "DRVVNT58L15A893Q"))
      .toEqual(["Vito Antonio De Ruvo", "De Ruvo Vito Antonio"]);
  });

  it("cerca con il solo ordine della fonte quando il nome non e' separabile", () => {
    expect(personLookupTerms("Coviello Caterina", "non-un-codice")).toEqual(["Coviello Caterina"]);
    expect(personLookupTerms("Coviello", "CVLCRN36E57A893C")).toEqual(["Coviello"]);
  });

  it("apre Immobili residenziali, pulisce i filtri e usa il nome Cloud nel filtro Indirizzo", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      const applied: string[] = [];
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/applied") {
          applied.push(new URL(route.request().url()).searchParams.get("values") ?? "");
          await route.fulfill({ body: "ok" });
          return;
        }
        if (path.endsWith("/s/immobile/Immobile__c/Default")) {
          await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
            <input placeholder="--- Seleziona ---" value="Immobili residenziali">
            <button title="Filters" aria-expanded="true">Filters</button>
            <div>Altro filtro:<div><div><lightning-input c-queryviewerfilters_queryviewerfilters data-index="1"><input value="vecchio"></lightning-input></div></div></div>
            <div>Indirizzo:<div><div><lightning-input c-queryviewerfilters_queryviewerfilters data-index="9"><input></lightning-input></div></div></div>
            <button id="apply">Applica</button><div id="results"></div>
            <script>document.querySelector('#apply').onclick = () => {
              const values = ['1','9'].map(index => document.querySelector('lightning-input[data-index="'+index+'"] input').value).join('|');
              fetch('/applied?values=' + encodeURIComponent(values));
              document.querySelector('#results').innerHTML = '<lightning-input c-queryviewer_queryviewer data-id="property-1"></lightning-input><lightning-input c-queryviewer_queryviewer data-id="property-2"></lightning-input>';
            };</script>
          </body>` });
          return;
        }
        const id = path.match(/\/s\/immobile\/([^/]+)/)?.[1] ?? "property-1";
        const second = id === "property-2";
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <h1>IM - Via Cesare Cantù ${second ? "2" : "1"}</h1>
          ${!second ? "<div>Importato da visura</div>" : ""}
          ${[["Indirizzo Completo Immobile", `Via Cesare Cantù ${second ? "2" : "1"}, 70032 BITONTO (BA)`], ["Catasto Sezione Urbana", ""], ["Catasto Foglio", "48"], ["Catasto Particella", "89"], ["Catasto Denom Particella", ""], ["Catasto Subalterno", second ? "2" : "1"], ["Catasto Rendita", "100,00"]].map(([label, value]) => `<div><div><label>${label}</label></div><div class="slds-form-element__static"><span class="slds-grow">${value}</span></div></div>`).join("")}
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const navigationWaits: Array<unknown> = [];
      const originalGoto = page.goto.bind(page);
      page.goto = ((url, options) => {
        navigationWaits.push(options?.waitUntil);
        return originalGoto(url, options);
      }) as typeof page.goto;
      const progress: string[] = [];
      const found = await new TecnocloudUiV2Port(page).listPropertiesByStreet("via cesare cantù", (item) => progress.push(`${item.phase}:${item.current}/${item.total}`));
      expect(found.map((property) => property.id)).toEqual(["property-1", "property-2"]);
      expect(found.map((property) => property.importedFromRegistry)).toEqual([true, false]);
      expect(applied).toEqual(["|via cesare cantù"]);
      expect(page.url()).not.toContain("global-search");
      expect(progress).toContain("reading:2/2");
      expect(navigationWaits).toEqual(["commit", "commit", "commit"]);
    } finally {
      await browser.close();
    }
  }, 20_000);
});

describe("Mappatura sottotipologia immobile", () => {
  it.each([
    ["A/2", "3 vani", "Monolocale"],
    ["A/2", "8 vani", "6 locali"],
    ["A/2", "8,5 vani", "Multilocale"],
    ["A/2", "10 vani", "Multilocale"],
    ["C/6", "20 mq", "Posto auto"],
  ])("mappa %s con consistenza %s su %s", (category, consistency, expected) => {
    expect(propertySubtype(category, consistency)).toBe(expected);
  });
});

describe("Tecnocloud UI V2", () => {
  it("tratta gli ID Salesforce da 15 e 18 caratteri come lo stesso record", () => {
    expect(sameCrmRecordId("001RD00000ywHCn", "001RD00000ywHCnYAM")).toBe(true);
    expect(sameCrmRecordId("001RD00000ywHCnYAM", "001RD00000ywHCoYAM")).toBe(false);
  });

  it("svuota la quota precedente prima di inserire e verificare quella nuova", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.setContent('<input id="quota" value="100">');
      const port = new TecnocloudUiV2Port(page);
      await (port as unknown as {
        replaceInputValue(input: Locator, value: string, label: string): Promise<void>;
      }).replaceInputValue(page.locator("#quota"), "33,33", "Quota comproprietario");
      expect(await page.locator("#quota").inputValue()).toBe("33,33");
    } finally {
      await browser.close();
    }
  });

  it("riconosce l'id esatto del comproprietario anche nel data-value interno", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.setContent(`<ul>
        <li role="option" data-value='{"recordId":"001000000000001AAA"}'>Mario Rossi 3331111111</li>
        <li role="option" data-value='{"recordId":"001000000000002"}'>Mario Rossi 0801111111</li>
      </ul>`);
      const port = new TecnocloudUiV2Port(page);
      const candidates = await (port as unknown as {
        lookupRecordCandidates(options: Locator, expectedRecordId: string): Promise<Array<{ recordId: string }>>;
      }).lookupRecordCandidates(page.locator('[role="option"]'), "001000000000002AAA");
      expect(candidates.map((candidate) => candidate.recordId)).toEqual(["", "001000000000002AAA"]);
    } finally {
      await browser.close();
    }
  });

  it("legge il nominativo visibile anche quando LWC lo rende nello shadow DOM", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.setContent(`<li role="option"><lookup-name></lookup-name></li><script>
        customElements.define('lookup-name', class extends HTMLElement {
          connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<span>Luigi Francesco Cappiello</span>'; }
        });
      </script>`);
      const port = new TecnocloudUiV2Port(page);
      const candidates = await (port as unknown as {
        lookupRecordCandidates(options: Locator): Promise<Array<{ text: string }>>;
      }).lookupRecordCandidates(page.locator('[role="option"]'));
      expect(candidates[0]?.text).toBe("Luigi Francesco Cappiello");
    } finally {
      await browser.close();
    }
  });

  it("non sceglie un omonimo quando il lookup nasconde gli ID", () => {
    const candidates = [
      { index: 0, recordId: "", text: "Mario Rossi" },
      { index: 1, recordId: "", text: "ROSSI MARIO 3331111111" },
      { index: 2, recordId: "", text: "ROSSI MARIO 0802222222" },
    ];
    expect(choosePersonLookupCandidate(candidates, "001RD00000ywHCnYAM", "Mario Rossi", [], true)).toBeNull();
    expect(choosePersonLookupCandidate(candidates, "001RD00000ywHCnYAM", "Mario Rossi", ["080 2222222"], true)?.index).toBe(2);
    expect(choosePersonLookupCandidate(candidates, "001RD00000ywHCnYAM", "Mario Rossi", ["080 2222222"], false)?.index).toBe(2);
  });

  it("sceglie la riga nominativo visibile e non l'eco della ricerca", () => {
    const candidates = [
      { index: 0, recordId: "", text: "Luigi Francesco Cappiello" },
      { index: 1, recordId: "", text: "Luigi Francesco Cappiello" },
      { index: 2, recordId: "", text: "Nuovo record" },
    ];
    expect(choosePersonLookupCandidate(
      candidates,
      "001RD00000ywHCnYAM",
      "Luigi Francesco Cappiello",
      [],
      false,
    )?.index).toBe(1);
  });

  it.each([
    { count: 1, alternate: false },
    { count: 2, alternate: false },
    { count: 1, alternate: true },
  ])("rilegge i riscontri catastali ($count iniziali, denominazione alternativa: $alternate)", async ({ count, alternate }) => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      const searches: string[] = [];
      const addressIndex = alternate ? 19 : 9;
      await page.route("https://tecnocasa-group.my.site.com/**", (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (/\/immobile\/record-/.test(pathname)) return route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <li class="slds-page-header__detail-block"><span class="slds-text-title">Indirizzo Completo Immobile</span><c-output-field>Via Guidone 10, 70032 BITONTO (BA)</c-output-field></li>
          <script>setTimeout(() => {
            const fields = [['Catasto Foglio', '38'], ['Catasto Particella', '215'], ['Catasto Subalterno', '${alternate && !pathname.endsWith("record-exact") ? "18" : "17"}']];
            for (const [label, value] of fields) document.body.insertAdjacentHTML('beforeend', '<div><div><label>' + label + '</label></div><div class="slds-form-element__static">' + value + '</div></div>');
          }, 650);</script></body>` });
        if (pathname === '/applied') {
          searches.push(new URL(route.request().url()).searchParams.get('values') ?? '');
          return route.fulfill({ body: 'ok' });
        }
        return route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <input placeholder="--- Seleziona ---" value="Immobili residenziali">
          ${[1, addressIndex, 26, 27, 28, 31].map(index => {
            const field = '<lightning-input c-queryviewerfilters_queryviewerfilters data-index="' + index + '"><input></lightning-input>';
            return index === addressIndex ? '<div>Indirizzo:<div><div>' + field + '</div></div></div>' : field;
          }).join('')}
          <button id="apply">Applica</button><div id="results"></div>
          <script>document.querySelector('#apply').onclick = () => {
            const values = [${addressIndex},26,27,28,31].map(index => document.querySelector('[data-index="' + index + '"] input').value).join('|');
            fetch('/applied?values=' + encodeURIComponent(values));
            const ids = ${alternate} && document.querySelector('[data-index="28"] input').value
              ? ['record-exact'] : Array.from({length: ${count}}, (_, i) => 'record-' + i);
            document.querySelector('#results').innerHTML = ids.map(id => '<lightning-input c-queryviewer_queryviewer data-id="' + id + '"><input type="checkbox"></lightning-input>').join('');
          };</script></body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const plan: ImportV2Plan = { version: 2, fingerprint: "exact", source: {
        sourcePropertyId: "p", jobId: "j", municipality: "BITONTO", fullAddress: "VIA GUIDONE n. 10 Piano T, 70032 BITONTO (BA)",
        cadastral: { urbanSection: null, sheet: "38", parcel: "215", parcelDenomination: null, subaltern: "17", income: null },
        category: "A/2", propertyClass: "3", consistency: "6 vani", owners: [],
        activity: { enabled: false, description: null, contactMode: "Contatto diretto", status: "Eseguito" },
      } };
      const found = await new TecnocloudUiV2Port(page).findPropertiesByCadastralIdentity(plan);
      const ids = Array.from({ length: count }, (_, i) => `record-${i}`);
      expect(found.map(item => item.id)).toEqual(alternate ? [...ids, "record-exact"] : ids);
      expect(found.filter(item => item.cadastral?.subaltern === "17").map(item => item.id)).toEqual(alternate ? ["record-exact"] : ids);
      expect(searches).toEqual(alternate ? ["|38|215||17", "|38||215|17"] : ["|38|215||17"]);
    } finally { await browser.close(); }
  }, 20_000);

  it("restringe la ricerca per via con civico e interno invece di aprire tutta la via", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      const searches: string[] = [];
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === "/applied") {
          searches.push(new URL(route.request().url()).searchParams.get("values") ?? "");
          return route.fulfill({ body: "ok" });
        }
        // Il pannello reale tiene l'etichetta nel contenitore, non sul campo.
        const filter = (index: number, label: string) =>
          `<div>${label} :<div class="slds-col"><div class="slds-form-element__control"><lightning-input c-queryviewerfilters_queryviewerfilters data-index="${index}"><input></lightning-input></div></div></div>`;
        return route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <input placeholder="--- Seleziona ---" value="Immobili residenziali">
          ${filter(9, "Indirizzo")}${filter(10, "Civico")}${filter(12, "Interno")}
          ${filter(26, "Catasto Foglio")}${filter(27, "Catasto Particella")}${filter(28, "Catasto Denom Particella")}${filter(31, "Catasto Subalterno")}
          <button id="apply">Applica</button><div id="results"></div>
          <script>document.querySelector('#apply').onclick = () => {
            const value = (index) => document.querySelector('[data-index="' + index + '"] input').value;
            const values = [9,10,12,26,27,28,31].map(value).join('|');
            fetch('/applied?values=' + encodeURIComponent(values));
            // Nessun riscontro: qui conta solo con quali filtri si cerca.
            document.querySelector('#results').innerHTML = '<div>Nessun risultato</div>';
          };</script></body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const plan: ImportV2Plan = { version: 2, fingerprint: "wide", source: {
        sourcePropertyId: "p", jobId: "j", municipality: "BITONTO", fullAddress: "VIALE GIOVANNI XXIII n. 195 Interno 5 Piano 2, 70032 BITONTO (BA)",
        cadastral: { urbanSection: null, sheet: "38", parcel: "215", parcelDenomination: null, subaltern: "17", income: null },
        category: "A/2", propertyClass: "3", consistency: "6 vani", owners: [],
        activity: { enabled: false, description: null, contactMode: "Contatto diretto", status: "Eseguito" },
      } };
      await new TecnocloudUiV2Port(page).findPropertiesByCadastralIdentity(plan);

      // Due verifiche catastali distinte: la particella nell'uno e nell'altro campo.
      expect(searches[0]).toBe("|||38|215||17");
      expect(searches[1]).toBe("|||38||215|17");
      // Poi il controllo per indirizzo, che porta con sé civico e interno.
      expect(searches.slice(2).length).toBeGreaterThan(0);
      for (const applied of searches.slice(2)) expect(applied).toMatch(/^[^|]+\|195\|5\|\|\|\|$/);
    } finally { await browser.close(); }
  }, 60_000);

  it("attende che la vista immobili sia idratata prima di usarla", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <input id="view" placeholder="--- Seleziona ---" value="">
          <div class="slds-spinner">Caricamento</div>
          ${[1, 9, 26, 27, 31].map(index => '<lightning-input c-queryviewerfilters_queryviewerfilters data-index="' + index + '"><input></lightning-input>').join('')}
          <button>Applica</button><div id="result"></div>
          <script>
            setTimeout(() => {
              document.querySelector('#view').value = '• Immobili residenziali';
              document.querySelector('.slds-spinner').remove();
            }, 700);
            document.querySelector('button').onclick = () => document.querySelector('#result').textContent = 'Nessun risultato';
          </script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const plan: ImportV2Plan = { version: 2, fingerprint: "hydrated-view", source: {
        sourcePropertyId: "p", jobId: "j", municipality: "BITONTO", fullAddress: "VIA GUIDONE n. 10, 70032 BITONTO (BA)",
        cadastral: { urbanSection: null, sheet: "38", parcel: "215", parcelDenomination: null, subaltern: "17", income: null },
        category: "A/2", propertyClass: "3", consistency: "6 vani", owners: [],
        activity: { enabled: false, description: null, contactMode: "Contatto diretto", status: "Eseguito" },
      } };
      await expect(new TecnocloudUiV2Port(page).findPropertiesByCadastralIdentity(plan)).resolves.toEqual([]);
    } finally {
      await browser.close();
    }
  }, 20_000);

  it.each([650, 2_200])("attende la riconciliazione dopo %s ms anche se il modulo scompare sulla scheda già aperta", async (delay) => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        if (new URL(route.request().url()).pathname === "/merge-check") {
          await new Promise(resolve => setTimeout(resolve, delay));
          return route.fulfill({ body: "ok" });
        }
        return route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
        <div><div><label>Codice Fiscale</label></div><div class="slds-form-element__static">RSSMRA80A01A893P</div></div>
        <section role="dialog" id="form"><label>Codice Fiscale<input value="RSSMRA80A01A893P"></label><button id="submit">Salva</button></section>
        <script>
          document.querySelector('#submit').onclick = () => {
            document.querySelector('#form').remove();
            fetch('/merge-check').then(() => {
              document.body.insertAdjacentHTML('beforeend', '<section role="dialog" id="merge"><h2>Nominativo</h2></section><div id="fields"><input type="radio" name="FirstName" value="master" checked><input type="radio" name="FirstName" value="slave"><input type="radio" name="LastName" value="master"><input type="radio" name="LastName" value="slave" checked><p id="blocked">Non si può procedere al salvataggio</p><p id="ready" hidden>Tutti i campi sono stati riconciliati</p><button id="confirm" disabled>Salva</button></div>');
              const clicked = new Set();
              document.querySelectorAll('input[value="master"]').forEach(input => input.onclick = () => {
                clicked.add(input.name);
                if (clicked.size === 2) setTimeout(() => {
                  document.querySelector('#blocked').remove();
                  document.querySelector('#ready').hidden = false;
                  setTimeout(() => document.querySelector('#confirm').disabled = false, 350);
                }, 350);
              });
              document.querySelector('#confirm').onclick = () => {
                document.body.dataset.merged = 'yes';
                document.querySelector('#merge').remove();
                document.querySelector('#fields').remove();
              };
            });
          };
        </script></body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/account/001RD00000ywHCnYAM");
      const port = new TecnocloudUiV2Port(page);
      expect(await (port as unknown as { savePersonForm(): Promise<{ personId: string; merged: boolean }> }).savePersonForm())
        .toEqual({ personId: "001RD00000ywHCnYAM", merged: true });
      expect(await page.locator('body').getAttribute('data-merged')).toBe('yes');
      expect(await page.locator('[role="dialog"]').count()).toBe(0);
    } finally { await browser.close(); }
  }, 20_000);

  it("cerca prima la via completa e poi il nome distintivo", () => {
    expect(propertyAddressFilterTerms("Via Zuavo")).toEqual(["Via Zuavo", "Zuavo"]);
  });

  it("non scambia il testo digitato per una selezione del lookup", () => {
    expect(lookupCommitConfirmed({
      value: "BITONTO",
      expected: "BITONTO",
      visibleOptionCount: 2,
      optionMarkedSelected: false,
      readonly: false,
      hasSelectionClass: false,
      dependentFieldsVisible: true,
    })).toBe(false);
  });

  it("non accetta il solo testo quando la lista si è chiusa da sola", () => {
    expect(lookupCommitConfirmed({
      value: "BITONTO",
      expected: "BITONTO",
      visibleOptionCount: 0,
      optionMarkedSelected: false,
      readonly: false,
      hasSelectionClass: false,
      dependentFieldsVisible: true,
    })).toBe(false);
  });

  it("accetta soltanto il record realmente agganciato dal lookup", () => {
    expect(lookupCommitConfirmed({
      value: "BITONTO",
      expected: "BITONTO",
      visibleOptionCount: 0,
      optionMarkedSelected: false,
      readonly: true,
      hasSelectionClass: true,
      dependentFieldsVisible: true,
    })).toBe(true);
  });

  it("ignora la riga sintetica di ricerca e sceglie il record CRM di città e provincia", () => {
    expect(chooseLookupRecordCandidate([
      { index: 0, recordId: "", text: "BITONTO" },
      { index: 1, recordId: "a0Q3Y00000ecOpjUAE", text: "BITONTOBITONTO - BA" },
      { index: 2, recordId: "a0Q3Y00000ecOpkUAE", text: "BITONTOBITONTO - XX" },
    ], "BITONTO", "BA")).toEqual({
      index: 1,
      recordId: "a0Q3Y00000ecOpjUAE",
      text: "BITONTOBITONTO - BA",
    });
    expect(chooseLookupRecordCandidate([
      { index: 0, recordId: "", text: "BITONTO" },
    ], "BITONTO", "BA")).toBeNull();
    expect(chooseLookupRecordCandidate([
      { index: 0, recordId: "a0Q3Y00000ecOpjUAE", text: "BITONTOBITONTO - BA" },
    ], "BITONTO", null)?.recordId).toBe("a0Q3Y00000ecOpjUAE");
  });

  it("sceglie TORINO esatto senza confonderlo con i comuni che contengono Torino", () => {
    expect(chooseLookupRecordCandidate([
      { index: 0, recordId: "", text: "TORINO" },
      { index: 1, recordId: "a0Q000000000001AAA", text: "CAMAGNA DI TORINOCAMAGNA DI TORINO - TO" },
      { index: 2, recordId: "a0Q000000000002AAA", text: "MOMBELLO DI TORINOMOMBELLO DI TORINO - TO" },
      { index: 3, recordId: "a0Q000000000003AAA", text: "RIVALTA DI TORINORIVALTA DI TORINO - TO" },
      { index: 4, recordId: "a0Q000000000004AAA", text: "SANT'AMBROGIO DI TORINOSANT'AMBROGIO DI TORINO - TO" },
      { index: 5, recordId: "a0Q000000000005AAA", text: "TORINOTORINO - TO" },
      { index: 6, recordId: "a0Q000000000006AAA", text: "TORINO DI SANGROTORINO DI SANGRO - CH" },
    ], "TORINO", "TO")).toEqual({
      index: 5,
      recordId: "a0Q000000000005AAA",
      text: "TORINOTORINO - TO",
    });
  });

  it("se manca il toponimo esatto usa l'unico risultato della provincia che inizia allo stesso modo", () => {
    const candidates = [
      { index: 0, recordId: "", text: "CARBONARA" },
      { index: 1, recordId: "a0Q000000000001AAA", text: "CARBONARA AL TICINOCARBONARA AL TICINO - PV" },
      { index: 2, recordId: "a0Q000000000002AAA", text: "CARBONARA DI BARICARBONARA DI BARI - BA" },
      { index: 3, recordId: "a0Q000000000003AAA", text: "CARBONARA DI NOLACARBONARA DI NOLA - NA" },
      { index: 4, recordId: "a0Q000000000004AAA", text: "CARBONARA DI POCARBONARA DI PO - MN" },
    ];
    expect(chooseLookupRecordCandidate(candidates, "CARBONARA", "BA")).toEqual(candidates[2]);
  });

  it("non forza il fallback provinciale se restano due risultati compatibili", () => {
    expect(chooseLookupRecordCandidate([
      { index: 0, recordId: "a0Q000000000001AAA", text: "CARBONARA DI BARICARBONARA DI BARI - BA" },
      { index: 1, recordId: "a0Q000000000002AAA", text: "CARBONARA VECCHIACARBONARA VECCHIA - BA" },
    ], "CARBONARA", "BA")).toBeNull();
  });

  it("aspetta il vero record del luogo di nascita prima di cliccare", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <c-lookup>
            <label>Luogo Di Nascita</label>
            <div class="slds-combobox_container">
              <input placeholder="Cerca">
              <ul id="results"></ul>
            </div>
          </c-lookup>
          <script>
            const input = document.querySelector('input');
            const results = document.querySelector('#results');
            let timer;
            input.addEventListener('input', () => {
              clearTimeout(timer);
              results.innerHTML = '<li role="option">' + input.value + '</li>';
              timer = setTimeout(() => {
                results.insertAdjacentHTML('beforeend', '<li role="option" data-item-id="a0Q3Y00000ecOpjUAE">BITONTO<span>BITONTO - BA</span></li>');
              }, 650);
            });
            results.addEventListener('click', (event) => {
              const option = event.target.closest('[data-item-id]');
              if (!option) return;
              input.value = 'BITONTO';
              input.readOnly = true;
              document.querySelector('.slds-combobox_container').classList.add('slds-has-selection');
              document.body.dataset.selectedId = option.dataset.itemId;
              results.innerHTML = '';
            });
          </script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/account/new");
      const port = new TecnocloudUiV2Port(page);
      await (port as unknown as { fillBirthPlace(value: string, province: string | null): Promise<void> })
        .fillBirthPlace("BITONTO", "BA");
      expect(await page.locator("body").getAttribute("data-selected-id")).toBe("a0Q3Y00000ecOpjUAE");
      expect(await page.locator("input").getAttribute("readonly")).not.toBeNull();
    } finally {
      await browser.close();
    }
  });

  it("compila CARBONARA scegliendo CARBONARA DI BARI tramite provincia BA", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><body>
        <c-lookup><label>Luogo Di Nascita</label><div class="slds-combobox_container">
          <input placeholder="Cerca"><ul id="results"></ul>
        </div></c-lookup>
        <script>
          const input = document.querySelector('input');
          const container = document.querySelector('.slds-combobox_container');
          const results = document.querySelector('#results');
          input.addEventListener('input', () => {
            results.innerHTML = '<li role="option">CARBONARA</li>'
              + '<li role="option" data-item-id="a0Q000000000001AAA">CARBONARA AL TICINO<span>CARBONARA AL TICINO - PV</span></li>'
              + '<li role="option" data-item-id="a0Q000000000002AAA">CARBONARA DI BARI<span>CARBONARA DI BARI - BA</span></li>'
              + '<li role="option" data-item-id="a0Q000000000003AAA">CARBONARA DI NOLA<span>CARBONARA DI NOLA - NA</span></li>';
          });
          results.addEventListener('click', event => {
            const option = event.target.closest('[data-item-id]');
            if (!option) return;
            input.value = option.firstChild.textContent;
            input.readOnly = true;
            container.classList.add('slds-has-selection');
            document.body.dataset.selectedId = option.dataset.itemId;
            results.innerHTML = '';
          });
        </script>
      </body>`);
      const port = new TecnocloudUiV2Port(page);
      await (port as unknown as { fillBirthPlace(value: string, province: string | null): Promise<void> })
        .fillBirthPlace("CARBONARA", "BA");
      expect(await page.locator("body").getAttribute("data-selected-id")).toBe("a0Q000000000002AAA");
      expect(await page.locator("input").inputValue()).toBe("CARBONARA DI BARI");
    } finally {
      await browser.close();
    }
  }, 12_000);

  it("non clicca il record del lookup mentre la richiesta Cloud e ancora pendente", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        if (new URL(route.request().url()).pathname === "/lookup-ready") {
          await new Promise(resolve => setTimeout(resolve, 800));
          return route.fulfill({ body: "ok" });
        }
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <c-lookup>
            <label>Luogo Di Nascita</label>
            <div class="slds-combobox_container">
              <input placeholder="Cerca">
              <ul id="results"></ul>
            </div>
          </c-lookup>
          <script>
            const input = document.querySelector('input');
            const results = document.querySelector('#results');
            let timer;
            input.addEventListener('input', () => {
              clearTimeout(timer);
              timer = setTimeout(() => {
                document.body.dataset.requestDone = 'no';
                fetch('/lookup-ready').then(() => document.body.dataset.requestDone = 'yes');
                results.innerHTML = '<li role="option" data-item-id="a0Q3Y00000ecOpjUAE">TORINO<span>TORINO - TO</span></li>';
              }, 50);
            });
            results.addEventListener('click', (event) => {
              const option = event.target.closest('[data-item-id]');
              if (!option) return;
              if (document.body.dataset.requestDone !== 'yes') document.body.dataset.clickedTooSoon = 'yes';
              input.value = 'TORINO';
              input.readOnly = true;
              document.querySelector('.slds-combobox_container').classList.add('slds-has-selection');
              results.innerHTML = '';
            });
          </script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/account/new");
      const port = new TecnocloudUiV2Port(page);
      await (port as unknown as { fillBirthPlace(value: string, province: string | null): Promise<void> })
        .fillBirthPlace("TORINO", "TO");
      expect(await page.locator("body").getAttribute("data-clicked-too-soon")).toBeNull();
      expect(await page.locator("body").getAttribute("data-request-done")).toBe("yes");
    } finally {
      await browser.close();
    }
  }, 10_000);

  it("interrompe rapidamente un lookup Cloud fermo quando l'operatore mette in pausa", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <c-lookup>
            <label>Luogo Di Nascita</label>
            <div class="slds-combobox_container"><input placeholder="Cerca"><ul><li role="option">TORINO</li></ul></div>
          </c-lookup>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/account/new");
      let pauseRequested = false;
      const port = new TecnocloudUiV2Port(page, false, { isInterruptionRequested: () => pauseRequested });
      setTimeout(() => { pauseRequested = true; }, 300);
      const startedAt = Date.now();
      await expect((port as unknown as { fillBirthPlace(value: string, province: string | null): Promise<void> })
        .fillBirthPlace("TORINO", "TO")).rejects.toMatchObject({ kind: "operator_pause" });
      expect(Date.now() - startedAt).toBeLessThan(2_000);
    } finally {
      await browser.close();
    }
  }, 5_000);

  it("attende che un lookup preselezionato torni modificabile prima di riscriverlo", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <c-lookup>
            <label>Luogo Di Nascita</label>
            <div class="slds-combobox_container slds-has-selection">
              <input placeholder="Cerca" value="TORINO" readonly>
              <button title="Remove selected option">Rimuovi</button>
              <ul id="results"></ul>
            </div>
          </c-lookup>
          <script>
            const input = document.querySelector('input');
            const container = document.querySelector('.slds-combobox_container');
            const results = document.querySelector('#results');
            document.querySelector('button').onclick = () => setTimeout(() => {
              input.readOnly = false;
              input.value = '';
              container.classList.remove('slds-has-selection');
            }, 700);
            input.addEventListener('input', () => {
              if (input.readOnly) document.body.dataset.typedWhileReadonly = 'yes';
              results.innerHTML = '<li role="option" data-item-id="a0Q3Y00000ecOpjUAE">BITONTO<span>BITONTO - BA</span></li>';
            });
            results.onclick = (event) => {
              const option = event.target.closest('[data-item-id]');
              if (!option) return;
              input.value = 'BITONTO';
              input.readOnly = true;
              container.classList.add('slds-has-selection');
              results.innerHTML = '';
            };
          </script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/account/new");
      const port = new TecnocloudUiV2Port(page);
      await (port as unknown as { fillBirthPlace(value: string, province: string | null): Promise<void> })
        .fillBirthPlace("BITONTO", "BA");
      expect(await page.locator("body").getAttribute("data-typed-while-readonly")).toBeNull();
      expect(await page.locator("input").inputValue()).toBe("BITONTO");
    } finally {
      await browser.close();
    }
  }, 12_000);

  it("conferma un nominativo dall'id CRM anche se il lookup mostra cognome e nome", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <c-lookup>
            <label>Cliente</label>
            <div class="slds-combobox_container">
              <input placeholder="Cerca">
              <ul id="results"></ul>
            </div>
          </c-lookup>
          <c-picklist><label>Ruolo</label></c-picklist><lightning-input><label>Quota</label></lightning-input>
          <script>
            const input = document.querySelector('input');
            const container = document.querySelector('.slds-combobox_container');
            const results = document.querySelector('#results');
            input.addEventListener('input', () => setTimeout(() => {
              results.innerHTML = '<li role="option">' + input.value + '</li><li role="option" data-item-id="001RD00000ywHCnYAM">ROSSI MARIO</li>';
            }, 250));
            results.onclick = (event) => {
              const option = event.target.closest('[data-item-id]');
              if (!option) return;
              input.value = 'ROSSI MARIO';
              input.readOnly = true;
              container.classList.add('slds-has-selection');
              document.body.dataset.selectedId = option.dataset.itemId;
              results.innerHTML = '';
            };
          </script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/immobile/property-1");
      const port = new TecnocloudUiV2Port(page);
      const component = page.locator('c-lookup');
      await (port as unknown as {
        fillPersonLookup(component: Locator, input: Locator, personId: string, searchTerms: string[], dependentFields: Locator, minimumDependentFields: number, label: string): Promise<void>;
      }).fillPersonLookup(component, component.locator('input'), "001RD00000ywHCnYAM", ["MARIO ROSSI"], page.locator('c-picklist, lightning-input'), 2, "Cliente comproprietario");
      expect(await page.locator("body").getAttribute("data-selected-id")).toBe("001RD00000ywHCnYAM");
      expect(await component.locator('input').inputValue()).toBe("ROSSI MARIO");
    } finally {
      await browser.close();
    }
  }, 12_000);

  it("seleziona il nominativo quando Lightning nasconde l'id nel DOM ma il cloud lo ha restituito", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === "/lookup") {
          return route.fulfill({ contentType: "application/json", body: JSON.stringify({ id: "001RD00000ywHCnYAM", name: "ROSSI MARIO" }) });
        }
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <c-lookup>
            <label>Cliente</label>
            <div class="slds-combobox_container">
              <input placeholder="Cerca">
              <ul id="results"></ul>
            </div>
          </c-lookup>
          <c-picklist><label>Ruolo</label></c-picklist><lightning-input><label>Quota</label></lightning-input>
          <script>
            const input = document.querySelector('input');
            const container = document.querySelector('.slds-combobox_container');
            const results = document.querySelector('#results');
            input.addEventListener('input', async () => {
              await fetch('/lookup?q=' + encodeURIComponent(input.value));
              results.innerHTML = '<li role="option">' + input.value + '</li><li role="option" data-person="true">ROSSI MARIO</li>';
            });
            results.onclick = (event) => {
              const option = event.target.closest('[data-person]');
              if (!option) return;
              input.value = 'ROSSI MARIO';
              input.readOnly = true;
              container.classList.add('slds-has-selection');
              document.body.dataset.selected = 'yes';
              results.innerHTML = '';
            };
          </script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/immobile/property-1");
      const port = new TecnocloudUiV2Port(page);
      const component = page.locator('c-lookup');
      await (port as unknown as {
        fillPersonLookup(component: Locator, input: Locator, personId: string, searchTerms: string[], dependentFields: Locator, minimumDependentFields: number, label: string): Promise<void>;
      }).fillPersonLookup(component, component.locator('input'), "001RD00000ywHCnYAM", ["MARIO ROSSI"], page.locator('c-picklist, lightning-input'), 2, "Cliente comproprietario");
      expect(await page.locator("body").getAttribute("data-selected")).toBe("yes");
    } finally {
      await browser.close();
    }
  }, 15_000);

  it("clicca il nominativo esatto gia' visibile anche senza dipendere dalla telemetria di rete", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><body>
        <c-lookup>
          <label>Cliente</label>
          <div class="slds-combobox_container">
            <input placeholder="Cerca"><ul id="results"></ul>
          </div>
        </c-lookup>
        <c-picklist><label>Ruolo</label></c-picklist><lightning-input><label>Quota</label></lightning-input>
        <script>
          const input = document.querySelector('input');
          const container = document.querySelector('.slds-combobox_container');
          const results = document.querySelector('#results');
          input.addEventListener('input', () => {
            results.innerHTML = '<li role="option" data-search="true">' + input.value + '</li>'
              + '<li role="option" data-person="true"><span data-item-id="001RD00000ywHCnYAM">Luigi Francesco Cappiello</span></li>'
              + '<li role="option">Nuovo record</li>';
          });
          results.addEventListener('click', event => {
            const option = event.target.closest('[role="option"][data-person]');
            if (!option) return;
            input.value = 'Luigi Francesco Cappiello';
            input.readOnly = true;
            container.classList.add('slds-has-selection');
            document.body.dataset.selected = 'yes';
            results.innerHTML = '';
          });
        </script>
      </body>`);
      const port = new TecnocloudUiV2Port(page);
      const component = page.locator('c-lookup');
      await (port as unknown as {
        fillPersonLookup(component: Locator, input: Locator, personId: string, searchTerms: string[], dependentFields: Locator, minimumDependentFields: number, label: string): Promise<void>;
      }).fillPersonLookup(
        component,
        component.locator('input'),
        "001RD00000ywHCnYAM",
        ["Luigi Francesco Cappiello"],
        page.locator('c-picklist, lightning-input'),
        2,
        "Cliente comproprietario",
      );
      expect(await page.locator("body").getAttribute("data-selected")).toBe("yes");
    } finally {
      await browser.close();
    }
  }, 12_000);

  it("non lascia un ID esatto bloccato da una richiesta Lightning persistente", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === "/slow-lightning") return await new Promise<void>(() => undefined);
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <c-lookup><label>Cliente</label><div class="slds-combobox_container">
            <input placeholder="Cerca"><ul id="results"></ul>
          </div></c-lookup>
          <c-picklist><label>Ruolo</label></c-picklist><lightning-input><label>Quota</label></lightning-input>
          <script>
            const input = document.querySelector('input');
            const container = document.querySelector('.slds-combobox_container');
            const results = document.querySelector('#results');
            input.addEventListener('input', () => {
              fetch('/slow-lightning').catch(() => {});
              results.innerHTML = '<li role="option">' + input.value + '</li><li role="option" data-item-id="001RD00001C9aXuYAJ">SARACINO FRANCESCO</li>';
            });
            results.onclick = (event) => {
              const option = event.target.closest('[data-item-id]');
              if (!option) return;
              input.value = 'Francesco Saracino';
              input.readOnly = true;
              container.classList.add('slds-has-selection');
              document.body.dataset.selected = option.dataset.itemId;
              results.innerHTML = '';
            };
          </script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/immobile/property-1");
      const port = new TecnocloudUiV2Port(page);
      const component = page.locator('c-lookup');
      await (port as unknown as {
        fillPersonLookup(component: Locator, input: Locator, personId: string, searchTerms: string[], dependentFields: Locator, minimumDependentFields: number, label: string): Promise<void>;
      }).fillPersonLookup(component, component.locator('input'), "001RD00001C9aXuYAJ", ["Francesco Saracino"], page.locator('c-picklist, lightning-input'), 2, "Cliente comproprietario");
      expect(await page.locator("body").getAttribute("data-selected")).toBe("001RD00001C9aXuYAJ");
    } finally {
      await browser.close();
    }
  }, 12_000);

  it("clicca il nodo interno che porta l'id nel lookup Cliente live", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.setContent(`<c-lookup><label>Cliente</label><div class="slds-combobox_container">
        <input placeholder="Cerca"><div id="results"></div>
      </div></c-lookup>
      <c-picklist><label>Ruolo</label></c-picklist><lightning-input><label>Quota</label></lightning-input>
      <script>
        const input = document.querySelector('input');
        const container = document.querySelector('.slds-combobox_container');
        const results = document.querySelector('#results');
        input.addEventListener('input', () => {
          results.innerHTML = '<div role="option" style="width:400px;height:40px"><span data-item-id="001RD00001C9aXuYAJ" style="display:block;width:1px;height:1px"></span></div>';
          results.querySelector('[data-item-id]').onclick = (event) => {
            input.value = 'Francesco Saracino';
            input.readOnly = true;
            container.classList.add('slds-has-selection');
            document.body.dataset.clickedNode = event.currentTarget.dataset.itemId;
            results.innerHTML = '';
          };
        });
      </script>`);
      const port = new TecnocloudUiV2Port(page);
      const component = page.locator('c-lookup');
      await (port as unknown as {
        fillPersonLookup(component: Locator, input: Locator, personId: string, searchTerms: string[], dependentFields: Locator, minimumDependentFields: number, label: string): Promise<void>;
      }).fillPersonLookup(component, component.locator('input'), "001RD00001C9aXuYAJ", ["Francesco Saracino"], page.locator('c-picklist, lightning-input'), 2, "Cliente comproprietario");
      expect(await page.locator("body").getAttribute("data-clicked-node")).toBe("001RD00001C9aXuYAJ");
    } finally {
      await browser.close();
    }
  }, 12_000);

  it("cerca subito con nome e cognome nell'ordine usato dal gestionale", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <c-lookup>
            <label>Cliente</label>
            <div class="slds-combobox_container">
              <input placeholder="Cerca">
              <ul id="results"></ul>
            </div>
          </c-lookup>
          <c-picklist><label>Ruolo</label></c-picklist><lightning-input><label>Quota</label></lightning-input>
          <script>
            const input = document.querySelector('input');
            const container = document.querySelector('.slds-combobox_container');
            const results = document.querySelector('#results');
            // Come il gestionale: propone il record solo per "Nome Cognome".
            input.addEventListener('input', () => setTimeout(() => {
              results.innerHTML = input.value.trim().toUpperCase() === 'MARIO ROSSI'
                ? '<li role="option" data-item-id="001RD00000ywHCnYAM">ROSSI MARIO</li>'
                : '';
              document.body.dataset.lastSearch = input.value;
            }, 200));
            results.onclick = (event) => {
              const option = event.target.closest('[data-item-id]');
              if (!option) return;
              input.value = 'ROSSI MARIO';
              input.readOnly = true;
              container.classList.add('slds-has-selection');
              document.body.dataset.selectedId = option.dataset.itemId;
              results.innerHTML = '';
            };
          </script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/immobile/property-1");
      const port = new TecnocloudUiV2Port(page);
      const component = page.locator('c-lookup');
      await (port as unknown as {
        fillPersonLookup(component: Locator, input: Locator, personId: string, searchTerms: string[], dependentFields: Locator, minimumDependentFields: number, label: string): Promise<void>;
      }).fillPersonLookup(
        component,
        component.locator('input'),
        "001RD00000ywHCnYAM",
        personLookupTerms("Rossi Mario", "RSSMRA80A01A893P"),
        page.locator('c-picklist, lightning-input'),
        2,
        "Cliente comproprietario",
      );
      expect(await page.locator("body").getAttribute("data-selected-id")).toBe("001RD00000ywHCnYAM");
    } finally {
      await browser.close();
    }
  }, 25_000);

  it("aspetta che un picklist completi le opzioni prima di dichiarare assente il valore", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body><c-input-field>
          <input role="textbox" value="Telefonata">
          <div id="options"></div>
          <script>
            const input = document.querySelector('input');
            input.addEventListener('click', () => {
              document.querySelector('#options').innerHTML = '<div role="option">Telefonata</div>';
              setTimeout(() => document.querySelector('#options').insertAdjacentHTML('beforeend', '<div role="option">Contatto diretto</div>'), 650);
            });
            document.querySelector('#options').addEventListener('click', event => {
              const option = event.target.closest('[role=option]');
              if (option) input.value = option.textContent.trim();
            });
          </script>
        </c-input-field></body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const port = new TecnocloudUiV2Port(page);
      await (port as unknown as { pick(component: Locator, expected: string, label: string): Promise<void> })
        .pick(page.locator("c-input-field"), "Contatto diretto", "Modalità contatto");
      expect(await page.locator("input").inputValue()).toBe("Contatto diretto");
    } finally {
      await browser.close();
    }
  });

  it("nel merge clicca ogni radio master anche se il controllo nativo misura un pixel", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.includes("/s/account/001RD00000ywHCnYAM")) {
          await route.fulfill({ contentType: "text/html", body: "<!doctype html><body>Scheda nominativo</body>" });
          return;
        }
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <section role="dialog"><h2>Nominativo</h2><p>Merge dei campi</p></section>
          <div id="merge-fields">
            <span><input style="width:1px;height:1px" type="radio" name="FirstName" value="master" checked></span>
            <span><input style="width:1px;height:1px" type="radio" name="FirstName" value="slave"></span>
            <span><input style="width:1px;height:1px" type="radio" name="LastName" value="master"></span>
            <span><input style="width:1px;height:1px" type="radio" name="LastName" value="slave" checked></span>
          </div>
          <p id="ready" hidden>Tutti i campi sono stati riconciliati</p>
          <button id="save" disabled>Salva</button>
          <script>
            const clicked = new Set();
            const masters = [...document.querySelectorAll('input[value="master"]')];
            for (const input of masters) input.addEventListener('click', () => {
              clicked.add(input.name);
              if (clicked.size === masters.length) {
                document.querySelector('#ready').hidden = false;
                document.querySelector('#save').disabled = false;
              }
            });
            document.querySelector('#save').addEventListener('click', () => {
              location.href = '/CRMImmobiliareLightning/s/account/001RD00000ywHCnYAM/merge-test?left=' + clicked.size;
            });
          </script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/account/Account");
      const port = new TecnocloudUiV2Port(page);
      const personId = await (port as unknown as { resolveVisibleMerge(): Promise<string> }).resolveVisibleMerge();
      expect(personId).toBe("001RD00000ywHCnYAM");
      expect(page.url()).toContain("left=2");
    } finally {
      await browser.close();
    }
  });

  it("riattiva un nominativo archiviato e attende la conferma Cloud prima di leggerlo", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        if (new URL(route.request().url()).pathname === "/reactivate") {
          await new Promise(resolve => setTimeout(resolve, 650));
          return route.fulfill({ body: "ok" });
        }
        return route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <h1>Nominativo Paolo Scolamacchia</h1>
          <button id="reactivate">Riattiva</button>
          <div id="archived">Il cliente è stato archiviato per renderlo modificabile utilizzare il pulsante riattiva</div>
          <div><div><label>Codice Fiscale</label></div><div class="slds-form-element__static"><span class="slds-grow">SCLPLA36R29A893M</span></div></div>
          <div><div><label>Nome</label></div><div class="slds-form-element__static"><span class="slds-grow">PAOLO</span></div></div>
          <div><div><label>Cognome</label></div><div class="slds-form-element__static"><span class="slds-grow">SCOLAMACCHIA</span></div></div>
          <script>
            document.querySelector('#reactivate').addEventListener('click', async () => {
              document.body.dataset.reactivationStarted = 'yes';
              await fetch('/reactivate');
              document.querySelector('#reactivate').remove();
              document.querySelector('#archived').remove();
              document.body.dataset.reactivationConfirmed = 'yes';
            });
          </script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/account/0013Y00002m1SfMQAU/paolo-scolamacchia");
      const person = await new TecnocloudUiV2Port(page).readPerson("0013Y00002m1SfMQAU", "SCLPLA36R29A893M");
      expect(person.taxCode).toBe("SCLPLA36R29A893M");
      expect(await page.locator("body").getAttribute("data-reactivation-started")).toBe("yes");
      expect(await page.locator("body").getAttribute("data-reactivation-confirmed")).toBe("yes");
      expect(await page.getByRole("button", { name: "Riattiva", exact: true }).count()).toBe(0);
    } finally {
      await browser.close();
    }
  }, 12_000);

  it("non salva un comproprietario finché ruolo e quota non sono comparsi", () => {
    expect(lookupCommitConfirmed({
      value: "Mario Rossi",
      expected: "Mario Rossi",
      visibleOptionCount: 0,
      optionMarkedSelected: false,
      readonly: true,
      hasSelectionClass: true,
      dependentFieldsVisible: false,
    })).toBe(false);
  });

  it("non considera sincronizzato un comproprietario soltanto inviato", () => {
    const desired = [
      { personId: "owner-1", taxCode: "TESTCF0000000001", fullName: "PRIMO TEST", sharePercentage: 50, role: "Proprietario Principale" as const },
      { personId: "owner-2", taxCode: "TESTCF0000000002", fullName: "SECONDO TEST", sharePercentage: 50, role: "Comproprietario" as const },
    ];
    expect(ownershipSyncConfirmed([
      { linkId: "link-1", personId: "owner-1", taxCode: desired[0]!.taxCode, sharePercentage: 50, rightType: "Proprietà", role: "Proprietario Principale" },
    ], desired)).toBe(false);
    expect(ownershipSyncConfirmed([
      { linkId: "link-1", personId: "owner-1", taxCode: desired[0]!.taxCode, sharePercentage: 50, rightType: "Proprietà", role: "Proprietario Principale" },
      { linkId: "link-2", personId: "owner-2", taxCode: desired[1]!.taxCode, sharePercentage: 25, rightType: "Proprietà", role: "Comproprietario" },
    ], desired)).toBe(false);
    expect(ownershipSyncConfirmed([
      { linkId: "link-1", personId: "owner-1", taxCode: desired[0]!.taxCode, sharePercentage: 50, rightType: "Proprietà", role: "Proprietario Principale" },
      { linkId: "link-2", personId: "owner-2", taxCode: desired[1]!.taxCode, sharePercentage: 50, rightType: "Proprietà", role: "Comproprietario" },
    ], desired)).toBe(true);
    expect(ownershipSyncConfirmed([
      { linkId: "link-1", personId: "001RD00000ywHCn", taxCode: desired[0]!.taxCode, sharePercentage: 50, rightType: "Proprietà", role: "Proprietario Principale" },
      { linkId: "link-2", personId: "001RD00000ywHCp", taxCode: desired[1]!.taxCode, sharePercentage: 50, rightType: "Proprietà", role: "Comproprietario" },
    ], [
      { ...desired[0]!, personId: "001RD00000ywHCnYAM" },
      { ...desired[1]!, personId: "001RD00000ywHCpYAM" },
    ])).toBe(true);
  });

  it("normalizza un collegamento SISTER senza ruolo ma protegge gli sconosciuti", () => {
    const desired = [
      { personId: "owner-sister", taxCode: "TESTCF0000000001", fullName: "PRIMO TEST", sharePercentage: 50, role: "Comproprietario" as const },
    ];
    const actual = [
      { linkId: "known", personId: "owner-sister", taxCode: "TESTCF0000000001", sharePercentage: null, rightType: null, role: null },
      { linkId: "unknown", personId: "owner-other", taxCode: "TESTCF0000000002", sharePercentage: null, rightType: null, role: null },
    ];

    expect(editableLinkedOwnerships(actual, desired).map((owner) => owner.personId)).toEqual(["owner-sister"]);
    expect(protectedUnknownOwnerships(actual, desired).map((owner) => owner.personId)).toEqual(["owner-other"]);
    expect(ownershipSyncConfirmed([
      { linkId: "primary", personId: "owner-primary", taxCode: "TESTCF0000000003", sharePercentage: 100, rightType: "Proprietà", role: "Proprietario Principale" },
      actual[1]!,
    ], [
      { personId: "owner-primary", taxCode: "TESTCF0000000003", fullName: "TERZO TEST", sharePercentage: 100, role: "Proprietario Principale" },
    ])).toBe(true);
  });

  it("non scambia il banner privacy globale per un errore del nominativo", () => {
    expect(actionablePersonValidationMessages([
      "Attenzione",
      "Attenzione Ti ricordiamo che è necessario caricare l'informativa consegnata al cliente",
      "Il campo Cognome è obbligatorio",
    ])).toEqual(["Il campo Cognome è obbligatorio"]);
  });

  it("ritrova la riga del soggetto collegato quando il DOM espone l'ID corto", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <div>Indirizzo Completo Immobile</div>
          <article><h2>Soggetti collegati (1)</h2><table><tbody><tr id="owner-row">
            <td><a href="/CRMImmobiliareLightning/s/account/001RD00000ywHCn">Secondo Test</a><span>Ruolo: Comproprietario</span></td>
          </tr></tbody></table></article>
        </body>` }));
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/immobile/property-1");
      const port = new TecnocloudUiV2Port(page);
      const row = await (port as unknown as {
        ownershipRow(propertyId: string, personId: string): Promise<Locator>;
      }).ownershipRow("property-1", "001RD00000ywHCnYAM");
      expect(await row.getAttribute("id")).toBe("owner-row");
    } finally {
      await browser.close();
    }
  });

  it("attende che Lightning monti la riga già conteggiata dei soggetti collegati", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <div>Indirizzo Completo Immobile</div>
          <article><h2>Soggetti collegati (1)</h2><ul id="owners"></ul></article>
          <script>setTimeout(()=>document.getElementById('owners').innerHTML='<li id="delayed-owner"><a href="/CRMImmobiliareLightning/s/account/001RD00000ywHCn">Secondo Test</a><span>Ruolo: Comproprietario</span></li>',350)</script>
        </body>` }));
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/immobile/property-1");
      const port = new TecnocloudUiV2Port(page);
      const row = await (port as unknown as {
        ownershipRow(propertyId: string, personId: string): Promise<Locator>;
      }).ownershipRow("property-1", "001RD00000ywHCnYAM");
      expect(await row.getAttribute("id")).toBe("delayed-owner");
    } finally {
      await browser.close();
    }
  });

  it("legge ruolo e quota dall'intera tile anche con una tabella annidata nel lookup", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <div>Indirizzo Completo Immobile</div>
          <article><h2>Soggetti collegati (1)</h2><ul><li data-id="ownership-row">
            <table><tbody><tr><td><a href="/CRMImmobiliareLightning/s/account/owner-linked">Rosa Antonia Mitolo</a></td></tr></tbody></table>
            <div>Ruolo: <span>Comproprietario</span></div>
            <div>Quota: <span>11,33</span></div>
            <c-menu data-recordid="relationship-1"></c-menu>
          </li></ul></article>
        </body>` }));
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/immobile/property-1");
      const port = new TecnocloudUiV2Port(page);
      const links = await (port as unknown as {
        ownershipLinks(propertyId: string): Promise<Array<{ personId: string; linkId: string; text: string }>>;
      }).ownershipLinks("property-1");
      expect(links).toEqual([{
        personId: "owner-linked",
        linkId: "relationship-1",
        text: "Rosa Antonia Mitolo Ruolo: Comproprietario Quota: 11,33",
      }]);
    } finally {
      await browser.close();
    }
  });

  it.each([true, false])("salva quota e Note catasto senza aprire i soggetti collegati (modulo condiviso: %s)", async sharedEditor => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      const field = (label: string, value: string, id = "") => `<div><div><label>${label}</label></div><div class="slds-form-element__static"><span class="slds-grow" id="${id}">${value}</span></div></div>`;
      let relatedVisits = 0;
      const manualNote = "Annotazione preesistente ".repeat(15).trimEnd();
      const owner = "Verdi Luca · VRDLCU82B02A893X · Proprietà 30%";
      const block = { rows: [{ main: owner, extra: ["long-email".repeat(12) + "@example.test"] }] };
      const noteInput = `<label for="note">Note Catasto</label><textarea id="note" maxlength="500">${manualNote}</textarea>`;
      await page.route("https://tecnocasa-group.my.site.com/**", route => {
        const path = new URL(route.request().url()).pathname;
        if (path.includes("/s/account/owner-linked")) relatedVisits++;
        if (path.includes("/s/account/")) return route.fulfill({ contentType: "text/html", body: field("Codice Fiscale", "RSSMRA80A01A662A") });
        return route.fulfill({ contentType: "text/html", body: `
          <h1>IM - Via Francia 10</h1>
          <div>Indirizzo Completo Immobile</div>
          <div class="flex"><label><span>Proprietario Predefinito</span></label>
            <a href="/CRMImmobiliareLightning/s/account/owner-primary">Mario Rossi</a>
            <button class="inline-edit-trigger" onclick="editor.hidden=false">Modifica</button>
          </div>
          ${field("Quota Proprietario", "", "quotaOutput")}
          <div>${field("Note Catasto", manualNote, "noteOutput")}
            ${sharedEditor ? "" : '<button class="inline-edit-trigger" onclick="noteEditor.hidden=false">Modifica note</button>'}
          </div>
          ${field("Catasto Foglio", "38")}${field("Catasto Particella", "215")}${field("Catasto Subalterno", "17")}
          <article><h2>Soggetti collegati (1)</h2><a href="/CRMImmobiliareLightning/s/account/owner-linked">Luca Verdi</a></article>
          <section id="editor" hidden>
            <label for="quota">Quota Proprietario</label><input id="quota">
            ${sharedEditor ? noteInput : ""}
            <button onclick="quotaOutput.textContent=quota.value; ${sharedEditor ? "noteOutput.textContent=note.value;" : ""} editor.hidden=true; document.body.dataset.saves=Number(document.body.dataset.saves||0)+1">Salva</button>
          </section>
          ${sharedEditor ? "" : `<section id="noteEditor" hidden>${noteInput}
            <button onclick="noteOutput.textContent=note.value; noteEditor.hidden=true; document.body.dataset.saves=Number(document.body.dataset.saves||0)+1">Salva</button>
          </section>`}` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/immobile/property-1");
      const port = new TecnocloudUiV2Port(page);
      const desired = [{ personId: "owner-primary", taxCode: "RSSMRA80A01A662A", fullName: "Mario Rossi",
        phones: [], sharePercentage: 70, role: "Proprietario Principale" as const }];
      const options = { keepUnlistedManagedOwners: true, cadastralOwnerNotes: block };
      await port.replaceManagedOwnerships("property-1", desired, options);
      await port.replaceManagedOwnerships("property-1", desired, options);
      const confirmed = await port.readPropertyWithDefaultOwner("property-1");
      expect(confirmed.owners[0]?.sharePercentage).toBe(70);
      expect(confirmed.cadastralNotes).toBe(`${manualNote}\n\n[Comproprietari SISTER]\n${owner}\n[Fine comproprietari SISTER]`);
      expect(await page.locator("body").getAttribute("data-saves")).toBe(sharedEditor ? "1" : "2");
      expect(relatedVisits).toBe(0);
    } finally { await browser.close(); }
  }, 30_000);

  it("rilegge proprietario principale e comproprietario dai due blocchi distinti di Tecnocloud", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      const field = (label: string, value: string) => `<div><div><label>${label}</label></div><div class="slds-form-element__static"><span class="slds-grow">${value}</span></div></div>`;
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.includes("/s/account/owner-primary")) {
          await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>${field("Codice Fiscale", "TESTCF0000000001")}${field("Nome", "PRIMO")}${field("Cognome", "TEST")}</body>` });
          return;
        }
        if (path.includes("/s/account/owner-linked")) {
          await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>${field("Codice Fiscale", "TESTCF0000000002")}${field("Nome", "SECONDO")}${field("Cognome", "TEST")}</body>` });
          return;
        }
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <h1>IM - Via Francia 10</h1>
          <li class="slds-page-header__detail-block"><div class="slds-text-title">Indirizzo Completo Immobile</div><c-output-field>Via Francia 10, 70032 BITONTO (BA)</c-output-field></li>
          ${field("Catasto Foglio", "38")}${field("Catasto Particella", "215")}${field("Catasto Subalterno", "17")}
          <div class="flex"><div><label><span>Proprietario Predefinito</span></label></div><a href="/CRMImmobiliareLightning/s/account/owner-primary">Primo Test</a></div>
          ${field("Quota Proprietario", "50")}
          <article>Potenziale acquisizione 0 Informatori 0 Soggetti collegati 1</article>
          <article><h2>Soggetti collegati (1)</h2><ul><li data-id="ownership-linked"><a href="/CRMImmobiliareLightning/s/account/owner-linked">Secondo Test</a><span>Ruolo: Comproprietario Quota: 50 Diritto: Proprieta'</span></li></ul></article>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/immobile/property-1");
      const property = await new TecnocloudUiV2Port(page).readProperty("property-1");
      expect(property.owners).toEqual([
        expect.objectContaining({ personId: "owner-primary", taxCode: "TESTCF0000000001", sharePercentage: 50, role: "Proprietario Principale" }),
        expect.objectContaining({ personId: "owner-linked", taxCode: "TESTCF0000000002", sharePercentage: 50, role: "Comproprietario" }),
      ]);
    } finally {
      await browser.close();
    }
  });

  it("non riapre la scheda di un intestatario gia' letto a ogni rilettura dei collegamenti", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      const aperture: Record<string, number> = { "owner-primary": 0, "owner-linked": 0 };
      const field = (label: string, value: string) => `<div><div><label>${label}</label></div><div class="slds-form-element__static"><span class="slds-grow">${value}</span></div></div>`;
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        for (const id of ["owner-primary", "owner-linked"]) {
          if (path.includes(`/s/account/${id}`)) {
            aperture[id] = (aperture[id] ?? 0) + 1;
            const numero = id === "owner-primary" ? "1" : "2";
            return route.fulfill({ contentType: "text/html", body: `<!doctype html><body>${field("Codice Fiscale", `TESTCF000000000${numero}`)}${field("Nome", "TIZIO")}${field("Cognome", "TEST")}</body>` });
          }
        }
        return route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <h1>IM - Via Francia 10</h1>
          <li class="slds-page-header__detail-block"><div class="slds-text-title">Indirizzo Completo Immobile</div><c-output-field>Via Francia 10, 70032 BITONTO (BA)</c-output-field></li>
          ${field("Catasto Foglio", "38")}${field("Catasto Particella", "215")}${field("Catasto Subalterno", "17")}
          <div class="flex"><div><label><span>Proprietario Predefinito</span></label></div><a href="/CRMImmobiliareLightning/s/account/owner-primary">Primo Test</a></div>
          ${field("Quota Proprietario", "50")}
          <article>Potenziale acquisizione 0 Informatori 0 Soggetti collegati 1</article>
          <article><h2>Soggetti collegati (1)</h2><ul><li data-id="ownership-linked"><a href="/CRMImmobiliareLightning/s/account/owner-linked">Secondo Test</a><span>Ruolo: Comproprietario Quota: 50 Diritto: Proprieta'</span></li></ul></article>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/immobile/property-1");
      const port = new TecnocloudUiV2Port(page);
      const primo = await port.readProperty("property-1");
      const secondo = await port.readProperty("property-1");

      // Stessa risposta della lettura completa, ma le schede si aprono una volta sola.
      for (const property of [primo, secondo]) {
        expect(property.owners).toEqual([
          expect.objectContaining({ personId: "owner-primary", taxCode: "TESTCF0000000001", role: "Proprietario Principale" }),
          expect.objectContaining({ personId: "owner-linked", taxCode: "TESTCF0000000002", role: "Comproprietario" }),
        ]);
      }
      expect(aperture).toEqual({ "owner-primary": 1, "owner-linked": 1 });
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("riusa nella stessa esecuzione una ricerca CF appena verificata", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      let listVisits = 0;
      let personVisits = 0;
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith("/s/account/Account")) {
          listVisits += 1;
          await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
            <input title="Search..." onkeydown="if(event.key==='Enter') location.href='/CRMImmobiliareLightning/s/global-search/' + encodeURIComponent(this.value)">
          </body>` });
          return;
        }
        if (path.includes("/s/global-search/")) {
          await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
            <h1>Risultati di ricerca</h1>
            <a data-refid="recordId" data-recordid="person-cache" href="/CRMImmobiliareLightning/s/account/person-cache">Nominativo</a>
          </body>` });
          return;
        }
        if (path.includes("/s/account/person-cache")) {
          personVisits += 1;
          const fields = [
            ["Codice Fiscale", "TESTCF0000000000"], ["Nome", "NOME"], ["Cognome", "COLLAUDO"],
          ];
          await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
            ${fields.map(([label, value]) => `<div><div><label>${label}</label></div><div class="slds-form-element__static"><span class="slds-grow">${value}</span></div></div>`).join("")}
          </body>` });
          return;
        }
        await route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const port = new TecnocloudUiV2Port(page);
      const first = await port.searchPeopleByExactTaxCode("TESTCF0000000000");
      const second = await port.searchPeopleByExactTaxCode("TESTCF0000000000");
      const verified = await port.readPerson("person-cache", "TESTCF0000000000");
      expect(first).toEqual(second);
      expect(verified).toEqual(first[0]);
      expect(listVisits).toBe(1);
      expect(personVisits).toBe(1);
    } finally {
      await browser.close();
    }
  });

  it("non interpreta come zero risultati una ricerca CF ancora in caricamento", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith("/s/account/Account")) {
          await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
            <input title="Search..." onkeydown="if(event.key==='Enter') location.href='/CRMImmobiliareLightning/s/global-search/' + encodeURIComponent(this.value)">
          </body>` });
          return;
        }
        if (path.includes("/s/global-search/")) {
          await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
            <h1>Risultati di ricerca</h1><section>Clienti</section>
            <script>setTimeout(() => document.querySelector('section').insertAdjacentHTML('beforeend', '<a data-refid="recordId" data-recordid="person-delayed" href="/CRMImmobiliareLightning/s/account/person-delayed">Nominativo</a>'), 700)</script>
          </body>` });
          return;
        }
        if (path.includes("/s/account/person-delayed")) {
          await route.fulfill({ contentType: "text/html", body: `<!doctype html><body><main></main><script>
            setTimeout(() => {
              document.querySelector('main').innerHTML = [
                ['Codice Fiscale', 'TESTCF0000000000'], ['Nome cliente', 'Nome Collaudo'],
                ['Data Di Nascita', '07/06/49'], ['Luogo Di Nascita', 'BITONTO (BA)']
              ].map(([label, value]) => '<div><div><label>' + label + '</label></div><div class="slds-form-element__static"><span class="slds-grow">' + value + '</span></div></div>').join('');
            }, 600);
          </script></body>` });
          return;
        }
        await route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const matches = await new TecnocloudUiV2Port(page).searchPeopleByExactTaxCode("TESTCF0000000000");
      expect(matches).toEqual([expect.objectContaining({
        id: "person-delayed",
        taxCode: "TESTCF0000000000",
        fullName: "Nome Collaudo",
        birthDate: "1949-06-07",
        birthPlace: "BITONTO",
        birthProvince: "BA",
      })]);
    } finally {
      await browser.close();
    }
  }, 15_000);

  it("attende lo stato Lightning della ricerca CF prima di premere Invio", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      let submittedTerm = "";
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith("/s/account/Account")) {
          await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
            <input title="Search..."
              onkeydown="if(event.key==='Enter') location.href='/CRMImmobiliareLightning/s/global-search/' + encodeURIComponent(this.dataset.query || ' ')"
              onkeyup="if(event.key!=='Enter'){document.querySelector('.slds-spinner').hidden=false;clearTimeout(window.sync);window.sync=setTimeout(()=>{this.dataset.query=this.value;document.querySelector('.slds-spinner').hidden=true},700)}">
            <div class="slds-spinner" hidden>Caricamento</div>
          </body>` });
          return;
        }
        if (path.includes("/s/global-search/")) {
          submittedTerm = decodeURIComponent(path.split("/s/global-search/")[1] ?? "");
          await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
            <h1>Risultati di ricerca</h1><div>Clienti 0 risultati</div>
          </body>` });
          return;
        }
        await route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const matches = await new TecnocloudUiV2Port(page).searchPeopleByExactTaxCode("TESTCF0000000000");
      expect(matches).toEqual([]);
      expect(submittedTerm).toBe("TESTCF0000000000");
    } finally {
      await browser.close();
    }
  });

  it("recupera chiudendo le finestre residue senza ricaricare la home", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      let visits = 0;
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        visits += 1;
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <div role="dialog"><button onclick="this.parentElement.hidden=true">Annulla</button></div>
        </body>` });
      });
      const url = "https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/account/person-1";
      await page.goto(url);
      await new TecnocloudUiV2Port(page).recover("people_resolved", new Error("temporaneo"));
      expect(page.url()).toBe(url);
      expect(await page.locator('[role="dialog"]:visible').count()).toBe(0);
      expect(visits).toBe(1);
    } finally {
      await browser.close();
    }
  });

  it("conferma l'attività solo dopo il salvataggio reale e distingue il popup successivo", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      let savedDescription = "";
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === "/activity-saved") {
          savedDescription = url.searchParams.get("description") ?? "";
          await route.fulfill({ body: "ok" });
          return;
        }
        if (url.pathname === "/activity-options") {
          await route.fulfill({ contentType: "application/json", body: JSON.stringify({ picklistValues: { Description: ["Non sa nulla", "Non vende", "Ci abita"], Status: ["Eseguito", "Da eseguire"] } }) });
          return;
        }
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <h1>IM - VIA TEST 10</h1><label>Catasto Foglio</label>
          <div>Indirizzo Completo Immobile</div>
          <article id="activity"><h2>Attivita e appuntamenti (${savedDescription ? "1+" : "0"})</h2>${savedDescription ? `<div>Ricerca - Eseguito</div><div>Descrizione ${savedDescription}</div>` : '<button id="new">Nuovo</button>'}</article>
          <section id="form" role="dialog" hidden>
            <h2>Attivita e appuntamenti</h2>
            <c-input-field><label>Cliente</label><input value="Maria Collaudo"></c-input-field>
            <c-input-field><label>Correlato a</label><input value="IM - VIA TEST 10"></c-input-field>
            <c-input-field><label>Modalità Contatto</label><input role="textbox" value="Telefonata" data-pick="contact"></c-input-field>
            <c-input-field><label>Stato</label><input role="textbox" value="Da eseguire" data-pick="status"></c-input-field>
            <c-input-field><label>Descrizione</label><textarea></textarea></c-input-field>
            <button id="save">Salva</button>
          </section>
          <section id="follow-up" role="dialog" hidden>
            <h2>Attivita e appuntamenti</h2><p>Vuoi pianificare un'altra attivit&agrave;/appuntamento?</p>
            <button onclick="this.closest('[role=dialog]').hidden=true">Annulla</button>
          </section>
          <div id="options"></div>
          <script>
            fetch('/activity-options');
            const form = document.querySelector('#form');
            const create = document.querySelector('#new');
            if (create) create.onclick = () => form.hidden = false;
            document.querySelectorAll('[data-pick]').forEach(input => input.onclick = () => {
              const values = input.dataset.pick === 'contact' ? ['Telefonata', 'Contatto diretto'] : ['Da eseguire', 'Eseguito'];
              document.querySelector('#options').innerHTML = values.map(value => '<div role="option" data-target="' + input.dataset.pick + '">' + value + '</div>').join('');
            });
            document.querySelector('#options').onclick = event => {
              const option = event.target.closest('[role=option]');
              if (!option) return;
              document.querySelector('[data-pick="' + option.dataset.target + '"]').value = option.textContent.trim();
              document.querySelector('#options').innerHTML = '';
            };
            document.querySelector('#save').onclick = () => {
              const description = form.querySelector('textarea').value;
              fetch('/activity-saved?description=' + encodeURIComponent(description));
              document.querySelector('#activity').innerHTML = '<h2>Attivita e appuntamenti (1+)</h2><div>Ricerca - Eseguito</div><div>Descrizione ' + description + '</div>';
              form.hidden = true;
              document.querySelector('#follow-up').hidden = false;
            };
          </script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/immobile/property-activity");
      const plan = {
        version: 2, fingerprint: "activity-fixture",
        source: {
          sourcePropertyId: "source-1", jobId: "job-1", municipality: "BITONTO",
          fullAddress: "VIA TEST n. 10, 70032 BITONTO (BA)",
          cadastral: { urbanSection: null, sheet: "38", parcel: "215", parcelDenomination: null, subaltern: "17", income: null },
          category: "A/2", propertyClass: "3", consistency: "6 vani",
          activity: { enabled: true, description: "Non sa nulla", contactMode: "Contatto diretto", status: "Eseguito" }, owners: [],
        },
      } satisfies ImportV2Plan;
      const result = await new TecnocloudUiV2Port(page).ensureActivity("property-activity", plan);
      expect(result.outcome).toBe("created");
      expect(result.descriptionVerified).toBe(true);
      expect(result.statusVerified).toBe(true);
      expect(result.expectedStatus).toBe("Eseguito");
      expect(await page.locator('#activity').innerText()).toContain("Non sa nulla");
      expect(await page.locator('[role="dialog"]:visible').count()).toBe(0);
    } finally {
      await browser.close();
    }
  }, 20_000);

  it("riconosce dal payload Cloud un'attività eseguita non mostrata nel riquadro", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        if (new URL(route.request().url()).pathname === "/activity-data") {
          await route.fulfill({ contentType: "application/json", body: JSON.stringify({ Id: "00T000000000001AAA", WhatId: "property-activity", Description: "Non sa nulla", Status: "Eseguito" }) });
          return;
        }
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <h1>IM - VIA TEST 10</h1><label>Catasto Foglio</label>
          <div>Indirizzo Completo Immobile</div>
          <article><h2>Attivita e appuntamenti (0)</h2><button id="new" onclick="window.created=true">Nuovo</button></article>
          <script>fetch('/activity-data')</script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const plan = {
        version: 2, fingerprint: "activity-cloud-evidence", source: {
          sourcePropertyId: "source-1", jobId: "job-1", municipality: "BITONTO",
          fullAddress: "VIA TEST n. 10, 70032 BITONTO (BA)",
          cadastral: { urbanSection: null, sheet: "38", parcel: "215", parcelDenomination: null, subaltern: "17", income: null },
          category: "A/2", propertyClass: "3", consistency: "6 vani",
          activity: { enabled: true, description: "Non sa nulla", contactMode: "Contatto diretto", status: "Eseguito" }, owners: [],
        },
      } satisfies ImportV2Plan;
      const result = await new TecnocloudUiV2Port(page).ensureActivity("property-activity", plan);
      expect(result.outcome).toBe("existing");
      expect(result.descriptionVerified).toBe(true);
      expect(result.statusVerified).toBe(true);
      expect(await page.evaluate(() => (window as unknown as { created?: boolean }).created ?? false)).toBe(false);
    } finally {
      await browser.close();
    }
  }, 20_000);

  it("scorre il pannello filtri fino ai campi catastali prima di compilarli", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage({ viewport: { width: 1_200, height: 500 } });
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <input id="view" placeholder="--- Seleziona ---" value="• Immobili residenziali">
          <button title="Filters">Filters</button>
          <style>lightning-input{display:block;height:32px} lightning-input input{display:block;width:200px;height:30px}</style>
          <div id="drawer" hidden style="position:fixed;right:0;top:50px;width:360px;height:260px;overflow:auto">
            <lightning-input c-queryviewerfilters_queryviewerfilters data-index="1"><input></lightning-input>
            <div style="height:400px"></div>
            <lightning-input c-queryviewerfilters_queryviewerfilters data-index="9"><input></lightning-input>
            <div style="height:500px"></div>
            <lightning-input c-queryviewerfilters_queryviewerfilters data-index="26"><input></lightning-input>
            <div style="height:120px"></div>
            <lightning-input c-queryviewerfilters_queryviewerfilters data-index="27"><input></lightning-input>
            <div style="height:300px"></div>
            <lightning-input c-queryviewerfilters_queryviewerfilters data-index="31"><input></lightning-input>
            <button id="apply">Applica</button>
          </div>
          <p id="empty" hidden>Nessun risultato</p>
          <script>
            window.searches = [];
            setTimeout(() => document.querySelector('[title=Filters]').addEventListener('click', () => {
              document.querySelector('#drawer').hidden = false;
            }), 700);
            document.querySelector('#apply').addEventListener('click', () => {
              document.querySelector('#empty').hidden = false;
              window.searches.push(['9','26','27','31'].map(index => document.querySelector('lightning-input[data-index="'+index+'"] input').value).join('|'));
            });
          </script>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const plan: ImportV2Plan = {
        version: 2,
        fingerprint: "cadastral-filter-fixture",
        source: {
          sourcePropertyId: "source-1", jobId: "job-1", municipality: "BITONTO",
          fullAddress: "VIA FRANCIA n. 10 Piano T, 70032 BITONTO (BA)",
          cadastral: { urbanSection: null, sheet: "38", parcel: "215", parcelDenomination: null, subaltern: "17", income: null },
          category: "A/2", propertyClass: "3", consistency: "6 vani",
          activity: { enabled: false, description: null, contactMode: "Contatto diretto", status: "Eseguito" }, owners: [],
        },
      };
      await new TecnocloudUiV2Port(page).findPropertiesByCadastralIdentity(plan);
      const value = (index: number) => page.locator(`lightning-input[data-index="${index}"] input`).inputValue();
      expect(await Promise.all([value(9), value(26), value(27), value(31)])).toEqual(["FRANCIA", "", "", ""]);
      expect(await page.evaluate(() => (window as unknown as { searches: string[] }).searches)).toEqual([
        "|38|215|17",
        "VIA FRANCIA|||",
        "FRANCIA|||",
      ]);
    } finally {
      await browser.close();
    }
  }, 20_000);

  it("riconosce il posizionamento dal confronto indirizzo e conferma tutti i valori inseriti", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body><main></main><script>
          setTimeout(() => document.querySelector('main').innerHTML = \`
          <section role="dialog">
            <h2>Immobile</h2>
            <input style="width:1px;height:1px" type="radio" name="street" id="street_current-1" value="VIA FRANCIA" checked>
            <input style="width:1px;height:1px" type="radio" name="street" id="street_google-1" value="Via Francia">
            <input style="width:1px;height:1px" type="radio" name="streetN" id="streetN_current-1" value="10">
            <input style="width:1px;height:1px" type="radio" name="streetN" id="streetN_google-1" value="10" checked>
            <input style="width:1px;height:1px" type="radio" name="CAP" id="CAP_current-1" value="70032">
            <input style="width:1px;height:1px" type="radio" name="CAP" id="CAP_google-1" value="70032" checked>
            <c-picklist><label>LOCALITÀ</label><input role="textbox"><div role="option" onclick="this.parentElement.querySelector('input').value=this.textContent">CENTRO BITONTO</div></c-picklist>
            <button onclick="this.closest('[role=dialog]').hidden=true">Salva</button>
          </section>
          \`, 650);
        </script></body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const port = new TecnocloudUiV2Port(page);
      const plan = {
        version: 2, fingerprint: "positioning-fixture",
        source: {
          sourcePropertyId: "source-1", jobId: "job-1", municipality: "BITONTO",
          fullAddress: "VIA FRANCIA n. 10, 70032 BITONTO (BA)",
          cadastral: { urbanSection: null, sheet: "38", parcel: "215", parcelDenomination: null, subaltern: "17", income: null },
          category: "A/2", propertyClass: "3", consistency: "6 vani",
          activity: { enabled: false, description: null, contactMode: "Contatto diretto", status: "Eseguito" }, owners: [],
        },
      } satisfies ImportV2Plan;
      await (port as unknown as { finishPropertyPositioning(plan: ImportV2Plan): Promise<void> }).finishPropertyPositioning(plan);
      expect(await page.locator('#street_current-1').isChecked()).toBe(true);
      expect(await page.locator('#streetN_current-1').isChecked()).toBe(true);
      expect(await page.locator('#CAP_current-1').isChecked()).toBe(true);
      expect(await page.locator('c-picklist input').inputValue()).toBe("CENTRO BITONTO");
      expect(await page.locator('[role=dialog]').isHidden()).toBe(true);
    } finally {
      await browser.close();
    }
  });

  it("apre Visualizza tutto, abbina il nome IM e non visita Notizie o immobili estranei", async () => {
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    try {
      const page = await browser.newPage();
      const visited: string[] = [];
      await page.route("https://tecnocasa-group.my.site.com/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        visited.push(path);
        if (path.includes("/s/account/person-1")) {
          await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
            <article><h2>Immobili/Notizie/Incarichi (3)</h2><button onclick="document.querySelector('[role=dialog]').hidden=false; setTimeout(() => document.querySelector('#related-rows').innerHTML = document.querySelector('#delayed-rows').innerHTML, 700)">Visualizza tutto</button></article>
            <template id="delayed-rows">
              <tr><td><a href="/CRMImmobiliareLightning/s/immobile/property-match">IM - Via Francia 10 [2] - Centro</a></td></tr>
              <tr><td><a href="/CRMImmobiliareLightning/s/notizia/news-1">NT - Via Francia 10 - Centro</a></td></tr>
              <tr><td><a href="/CRMImmobiliareLightning/s/immobile/property-other">IM - Via Altra 4 - Centro</a></td></tr>
            </template>
            <div role="dialog" hidden><h2>Immobili/Notizie/Incarichi (3)</h2><table><tbody id="related-rows"></tbody></table><button aria-label="Chiudi" onclick="this.parentElement.hidden=true">Chiudi</button></div>
          </body>` });
          return;
        }
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><body>
          <h1>IM - Via Francia 10 [2] - Centro</h1>
          <li class="slds-page-header__detail-block"><div class="slds-text-title">Indirizzo Completo Immobile</div><c-output-field>Via Francia 10 [2], 70032 BITONTO (BA)</c-output-field></li>
          ${[["Catasto Sezione Urbana", ""], ["Catasto Foglio", "38"], ["Catasto Particella", "215"], ["Catasto Denom Particella", ""], ["Catasto Subalterno", "17"], ["Catasto Rendita", "356,36"]].map(([label, value]) => `<div class="flex"><div><label>${label}</label></div><div class="slds-form-element__static"><span class="slds-grow">${value}</span></div></div>`).join("")}
          <article><h2>Soggetti collegati (0)</h2></article>
        </body>` });
      });
      await page.goto("https://tecnocasa-group.my.site.com/CRMImmobiliareLightning/s/");
      const plan: ImportV2Plan = {
        version: 2,
        fingerprint: "fixture",
        source: {
          sourcePropertyId: "source-1", jobId: "job-1", municipality: "BITONTO",
          fullAddress: "VIA FRANCIA n. 10 INTERNO 2 Piano T, 70032 BITONTO (BA)",
          cadastral: { urbanSection: null, sheet: "38", parcel: "215", parcelDenomination: null, subaltern: "17", income: 356.36 },
          category: "A/2", propertyClass: "3", consistency: "6 vani",
          activity: { enabled: false, description: null, contactMode: "Contatto diretto", status: "Eseguito" }, owners: [],
        },
      };
      const found = await new TecnocloudUiV2Port(page).listAllPropertiesForPeople(["person-1"], plan);
      expect(found.map((property) => property.id)).toEqual(["property-match"]);
      expect(visited.some((path) => path.includes("property-other"))).toBe(false);
      expect(visited.some((path) => path.includes("news-1"))).toBe(false);
    } finally {
      await browser.close();
    }
  });
});
