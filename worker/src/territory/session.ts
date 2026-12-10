import { comparePinUnit } from './pin-candidates.js';
import { createClient } from '@supabase/supabase-js';
import { fetchWorkerNews, matchNewsPins, newsCivic } from './news-pins.js';
import { clipboard, dialog, ipcMain, shell, type BrowserWindow, type WebContents } from "electron";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { TerritoryApplication } from "./application.js";
import { TerritoryStore } from "./store.js";
import { SimulationProvider } from "./providers.js";
import { LiveProvider, validateLiveConfig, type LiveConfig, type LiveBrowserConfig } from "./live-provider.js";
import type { Street } from "./model.js";
import { lockTerritoryProfile } from "./profile-lock.js";
import { TerritorySync, territoryDigest, type TerritorySyncConfig } from "./sync.js";
import { testSettings, configureTestSettings } from "./test-settings.js";
import { openOnlineMemory, type OnlineCredentials } from "./online-memory.js";
import { sanitizeSensitiveText } from "../logger.js";
import { consumeAcquisitions, consumePropertyMemory } from "./acquisition-inbox.js";
import { rememberCheckpoint } from "./unit-memory.js";
import { adoptHistory, matchHistoricalStreet } from "./history.js";
import { unitKey } from "./model.js";
import { runSettingsSchema, runSettings } from "./run-options.js";
import { pendingUnitImport } from "./import-queue.js";
import { unitQuerySchema } from "./query.js";
import { sisterStreetSettingsSchema } from "./sister-street-settings.js";
import {assertSynchronized,type TerritoryOperationLease} from "./operation-lease.js";
import { TerritorySyncLoop } from "./sync-loop.js";
import { synchronizeUntilAcknowledged } from './sync-barrier.js';
import { SisterBulk } from "./sister-bulk.js";
import {WorkerWorkAreas} from './work-areas.js';
import {buildZoneStreetDirectory} from './zone-streets.js';
import { resolveSyncConflict } from "./sync-records.js";

const id = z.string().min(1).max(200);
const sourceOwner = z.object({ sourcePersonId: id, taxCode: z.string().max(30), fullName: z.string().max(200), birthDate: z.string().nullable(), birthPlace: z.string().nullable(), birthProvince: z.string().nullable(), rightType: z.string().max(100), sharePercentage: z.number().min(0).max(100).nullable(), ownershipParts: z.array(z.object({ rightType: z.string().max(200), shareOriginal: z.string().max(100) })).max(100).optional(), contacts: z.object({ phones: z.array(z.string().max(50)), emails: z.array(z.string().max(200)) }) });

export type TerritorySessionOptions = {
  profileDirectory: string; assetDirectory: string; live: boolean;
  contents: WebContents; parent: BrowserWindow; integrated?: boolean;
  contactsExcelPath?: string; openBrowser?: () => Promise<unknown>;
  workBrowser?: () => LiveBrowserConfig;
  onlineCredentials?: () => OnlineCredentials;
  beforeStart?: () => void; afterIdle?: () => void; changed?: () => void;
};

/** Shared host for the standalone lab and the isolated Worker V2 section. */
export async function openTerritorySession(options: TerritorySessionOptions) {
  await mkdir(options.profileDirectory, { recursive: true });
  let application: TerritoryApplication;
  let releaseProfile: (() => void) | undefined;
  let syncing = false;
  let closing = false;
  let memoryError: string | null = null;
  let checkedAt: string | null = null;
  let unsubscribeCommits: (() => void) | undefined;
  let sync: TerritorySync | null = null;
  let operationLease:TerritoryOperationLease|null=null;
  let credentialDigest = "";
  let releasePending = false;
  let finishing: Promise<void> | null = null;
  const publish = () => { if (!options.contents.isDestroyed()) options.contents.send("territory:changed"); options.changed?.(); };
  const flushOnline = async () => {
    if (!options.onlineCredentials || !options.live || syncing) return;
    syncing = true;
    try {
      const credentials = options.onlineCredentials();
      const nextDigest = territoryDigest(credentials);
      if (!sync || nextDigest !== credentialDigest) {
        sync = await openOnlineMemory(store, options.profileDirectory, credentials);
        credentialDigest = nextDigest;
      }
      await sync.reconcile();
      if (releasePending && !application?.hasActiveRun && operationLease?.held) {
        const status=await sync.status();
        if (!status.pending) {
          assertSynchronized(status,null);
          await operationLease.release(status.revision); releasePending=false;
        }
      }
      memoryError = null; checkedAt = new Date().toISOString();
    } catch (error) { memoryError = `${error instanceof Error ? sanitizeSensitiveText(error.message) : "Memoria online non raggiungibile"} I dati locali sono conservati. Il Worker riprova automaticamente.`; if(application?.hasActiveRun)application.pause(memoryError); }
    finally {
      syncing = false; publish();
    }
  };
  const scheduleSync = () => {
    if (!options.onlineCredentials || !options.live || closing) return;
    syncLoop.changed();
  };
  const syncLoop = new TerritorySyncLoop(flushOnline);
  const channels: string[] = [];
  const notify = () => { publish(); scheduleSync(); };
  let store: TerritoryStore;
  const consumeDailyMemory = async () => {
    if (!options.live || closing || application.hasActiveRun) return;
    await syncLoop.flush();
    if (syncing) throw new Error("Memoria V2 occupata: acquisizione conservata in attesa");
    syncing = true;
    try {
      const adoptMemories = async (memories: import("../import-v2/memory-store.js").PropertyMemory[]) => { await store.change(state => {
        for (const memory of memories) {
          rememberCheckpoint(state, memory);
          const matches = matchHistoricalStreet(memory.source, state.streets, state.historicalStreetMappings?.[memory.source.sourcePropertyId]);
          const unit = state.units[unitKey(memory.source)]!;
          if (matches.length === 1 && !unit.streetIds.includes(matches[0]!.id)) unit.streetIds.push(matches[0]!.id);
        }
      }); };
      const facts = await consumePropertyMemory(options.profileDirectory, memory => adoptMemories([memory]), adoptMemories);
      const count = facts + await consumeAcquisitions(options.profileDirectory, snapshot => adoptHistory(store, snapshot));
      if (count) notify();
    } catch (error) {
      memoryError = `Memoria immobili conservata in attesa: ${error instanceof Error ? sanitizeSensitiveText(error.message) : "archivio occupato"}`;
      publish(); throw error;
    } finally { syncing = false; }
  };
  try {
    releaseProfile = lockTerritoryProfile(options.profileDirectory);
    const workBrowser = options.integrated ? options.workBrowser?.() : undefined;
    const operational = Boolean(options.integrated && options.live && workBrowser);
    if (options.live) {
      const defaults: LiveConfig = { cdpUrl: "http://127.0.0.1:9223", sisterTabMatch: "sister", crmTabMatch: "tecnocasa-group.my.site.com", allowedCadastralKeys: [], allowedTaxCodes: [], allowCreate: false, ...(options.contactsExcelPath ? { contactsExcelPath: options.contactsExcelPath } : {}) };
      try { await writeFile(path.join(options.profileDirectory, "live-config.json"), JSON.stringify(defaults, null, 2), { flag: "wx", mode: 0o600 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }

    const inventory = JSON.parse(await readFile(path.join(options.assetDirectory, "renderer/inventory.json"), "utf8")) as { streets: Street[] };
    store = await TerritoryStore.open(options.profileDirectory, inventory.streets);
    unsubscribeCommits = store.onCommit(scheduleSync);
    let provider;
    let liveConfig: LiveConfig | null = null;
    if (options.live) {
      const saved = JSON.parse(await readFile(path.join(options.profileDirectory, "live-config.json"), "utf8")) as LiveConfig;
      liveConfig = validateLiveConfig({ ...saved, ...workBrowser }, workBrowser);
      // The desktop's browser binding is authoritative; test identities stay unchanged.
      if (workBrowser && JSON.stringify(saved) !== JSON.stringify(liveConfig)) {
        const file = path.join(options.profileDirectory, "live-config.json");
        await writeFile(`${file}.tmp`, JSON.stringify(liveConfig, null, 2), { mode: 0o600 }); await rename(`${file}.tmp`, file);
      }
      if (!liveConfig.contactsExcelPath && options.contactsExcelPath) {
        liveConfig = { ...liveConfig, contactsExcelPath: options.contactsExcelPath };
        const file = path.join(options.profileDirectory, "live-config.json");
        await writeFile(`${file}.tmp`, JSON.stringify(liveConfig, null, 2), { mode: 0o600 }); await rename(`${file}.tmp`, file);
      }
      provider = new LiveProvider(liveConfig, () => application?.isPaused() ?? false, workBrowser, operational ? "operational" : "test", store,()=>sync?.activityWriteGuard(), options.onlineCredentials&&options.live?async()=>{
        if(!operationLease?.held)throw Error('Sessione operativa non attiva: nessuna scrittura CRM consentita.');
        await operationLease.renew();
      }:undefined);
    } else provider = new SimulationProvider(store);
    application = new TerritoryApplication(store, provider, notify, 5000, options.onlineCredentials && options.live ? async () => {
      await ensureSynchronized();
      if (!operationLease?.held) throw new Error("Sessione condivisa non confermata: lavorazione fermata prima del prossimo immobile.");
      await operationLease.renew();
    } : undefined);
    if (!(options.onlineCredentials && options.live)) try {
      const config = JSON.parse(await readFile(path.join(options.profileDirectory, "sync-config.json"), "utf8")) as TerritorySyncConfig;
      if (config.profileKind !== application.origin) throw new Error("Il profilo della memoria condivisa non corrisponde al laboratorio");
      sync = new TerritorySync(store, options.profileDirectory, config);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    // The local archive becomes available while shared memory is recovered.
    const startupMemory = consumeDailyMemory().catch(error => {
      memoryError = `Acquisizioni V2 conservate in attesa: ${error instanceof Error ? sanitizeSensitiveText(error.message) : "memoria occupata"}`;
    }).finally(publish);
    const handle = (name: string, handler: (value: unknown) => unknown) => {
      channels.push(`territory:${name}`);
      ipcMain.handle(`territory:${name}`, (event, value) => {
        if (event.sender !== options.contents || event.senderFrame !== options.contents.mainFrame) throw new Error("Richiesta non autorizzata");
        if (closing && !["snapshot", "detail", "sync-status", "pause"].includes(name)) throw new Error("Worker V2 si sta chiudendo: attendo il checkpoint");
        return handler(value);
      });
    };
    handle("snapshot", value => ({
      ...application.snapshotForRenderer(z.string().max(64).optional().parse(value)),
      integrated: options.integrated ?? false, operational
    }));
    handle("open-browser", () => options.openBrowser?.() ?? Promise.reject(new Error("Apri il Chrome dedicato dalla procedura di collaudo")));
    handle("test-settings", () => liveConfig ? testSettings(store.read(), liveConfig) : { live: false });
    handle("configure-tests", async value => {
      if (operational) throw new Error("Il Worker V2 integrato usa le selezioni operative, senza una lista di schede di prova");
      if (!liveConfig || !(provider instanceof LiveProvider)) throw new Error("Le prove reali sono escluse dalla simulazione");
      if (application.hasActiveRun) throw new Error("Attendi la fine dell'operazione prima di cambiare le schede di prova");
      const choice = z.object({ keys: z.array(id).max(10), allowCreate: z.boolean(), confirmed: z.boolean() }).refine(v => !v.keys.length || v.confirmed, "Conferma le schede di prova prima di abilitarle").parse(value);
      const config = configureTestSettings(store.read(), liveConfig, choice.keys, choice.allowCreate, workBrowser);
      syncing = true;
      try {
        const file = path.join(options.profileDirectory, "live-config.json");
        await writeFile(`${file}.tmp`, JSON.stringify(config, null, 2), { mode: 0o600 });
        await rename(`${file}.tmp`, file);
        provider.configure(config); liveConfig = config; application.refreshAuthorization();
        return { selected: config.allowedCadastralKeys.length, allowCreate: config.allowCreate };
      } finally { syncing = false; }
    });
    handle("sync-status", async () => sync ? { ...await sync.status(), checkedAt, syncing, error: memoryError } : { configured: Boolean(options.onlineCredentials && options.live), environment: options.onlineCredentials ? "online" : "locale", checkedAt, syncing, error: memoryError });
    handle("sync-review", async () => {
      if (options.onlineCredentials && options.live) { await syncLoop.flush(); return; }
      if (application.hasActiveRun) throw new Error("Attendi la fine del lavoro prima di scegliere tra modifiche concorrenti");
      for (const issue of Object.values(store.read().syncConflicts ?? {}).filter(c => !c.resolvedAt)) {
        const state = store.read(), key = issue.path[1];
        const name = state.streets.find(s => s.id === key)?.name ?? state.units[key ?? ""]?.observations.at(-1)?.source.fullAddress ?? key;
        const result = await dialog.showMessageBox(options.parent, {
          type: "question", title: "Modifiche da confrontare", message: `${name}: ${issue.path.slice(2).join(" / ") || issue.path[0]}`,
          detail: `Due postazioni hanno modificato lo stesso dato. Entrambe le proposte sono conservate.\n\nVersione 1:\n${JSON.stringify(issue.values[0], null, 2).slice(0, 5000)}\n\nVersione 2 (condivisa):\n${JSON.stringify(issue.values[1], null, 2).slice(0, 5000)}`,
          buttons: ["Decidi più tardi", "Usa versione 1", "Usa versione 2"], defaultId: 0, cancelId: 0,
        });
        if (!result.response) break;
        await store.change(s => resolveSyncConflict(s, issue.id, result.response - 1)); notify();
      }
    });
    const ensureSynchronized=async()=>{
      await startupMemory;
      return synchronizeUntilAcknowledged(()=>syncLoop.flush(),async()=>{
        if(!sync)throw Error('Memoria online non disponibile: il Worker riprova automaticamente.');
        return sync.status();
      },()=>memoryError);
    };
    const finishSharedSession=async()=>{
      if (finishing) return finishing;
      if(!operationLease?.held){releasePending=false;return;}
      releasePending=true;
      finishing=(async()=>{
        const status=await ensureSynchronized();
        await operationLease!.release(status.revision); releasePending=false;
      })().finally(()=>{finishing=null;});
      return finishing;
    };
    handle("sync", async value => {
      const direction = z.enum(["push", "pull"]).parse(value);
      if (options.onlineCredentials && options.live) {
        const before = sync ? await sync.status() : null;
        await syncLoop.flush(); if (memoryError) throw new Error(memoryError);
        if(!application.hasActiveRun)await finishSharedSession();
        const after = await sync!.status(); return { ...after, changed: after.revision !== before?.revision };
      }
      if (syncing || application.hasActiveRun) throw new Error("Attendi la fine dell'operazione in corso");
      syncing = true;
      try {
        if (options.onlineCredentials && options.live) sync = await openOnlineMemory(store, options.profileDirectory, options.onlineCredentials());
        if (!sync) throw new Error("Memoria condivisa non configurata nel laboratorio");
        const result = direction === "push" ? await sync.push() : await sync.pull(); memoryError = null; publish(); return result;
      }
      finally { syncing = false; notify(); }
    });
    const sisterBulk = new SisterBulk(application, store, notify);
    const workAreas=new WorkerWorkAreas(options.profileDirectory,options.live?options.onlineCredentials:undefined);
    const zoneDirectory=async()=>{
      const areas=await workAreas.read(),state=store.read(),streets=application.snapshot().streets;
      const canonical=new Map(state.streets.map(s=>[s.id,s.linkedOfficialId??s.id])),counts=new Map<string,number>();
      for(const unit of Object.values(state.units))for(const id of new Set(unit.streetIds.map(id=>canonical.get(id)??id)))counts.set(id,(counts.get(id)??0)+1);
      return{...buildZoneStreetDirectory(streets.map(s=>({...s,count:counts.get(s.id)??0,...state.memories[s.id]?.sisterSearch})),areas.areas),fetchedAt:areas.fetchedAt,stale:areas.stale};
    };
    let newsSnapshot: (Awaited<ReturnType<typeof fetchWorkerNews>> & { at: number }) | null = null;
    handle('news-areas', () => workAreas.read());
    handle('news-open-property', value => {
      const propertyId = z.string().uuid().parse(value);
      return shell.openExternal(`https://listing-radar-mu.vercel.app/casa/${propertyId}`);
    });
    function pinDb() {
      if (!options.live || !options.onlineCredentials) throw new Error("Archivio dei pin condiviso non disponibile.");
      const credentials = options.onlineCredentials();
      return createClient(credentials.url, credentials.key, { auth: { persistSession: false } });
    }
    async function readPins() {
      if (!options.live || !options.onlineCredentials) return { pins: [], unavailable: [] };
      if (!newsSnapshot || Date.now() - newsSnapshot.at > (newsSnapshot.unavailable.length ? 20_000 : 120_000)) {
        const fresh = await fetchWorkerNews(options.onlineCredentials().key);
        // An unavailable level cannot replace markers from its last successful read.
        const cachedPins = newsSnapshot?.pins.flatMap(pin => {
          const layers = (pin.layers ?? ["notizie"]).filter(level => fresh.unavailable.includes(level));
          return layers.length ? [{ ...pin, layers }] : [];
        }) ?? [];
        newsSnapshot = { at: Date.now(), pins: [...fresh.pins, ...cachedPins], unavailable: fresh.unavailable };
      }
      const db = pinDb();
      const byId = new Map<string, { civic: string; sister_unit_key: string | null }>();
      const pageSize = 500;
      for (let offset = 0; ; offset += pageSize) {
        const links = await db.from("worker_pin_civic_links").select("property_id,civic,sister_unit_key")
          .order("property_id").range(offset, offset + pageSize - 1);
        if (links.error) throw new Error("Civici confermati non disponibili. Riprova.");
        for (const link of links.data) byId.set(link.property_id, link);
        if (links.data.length < pageSize) break;
      }
      const pins = newsSnapshot.pins.map(pin => {
        const link = pin.propertyId ? byId.get(pin.propertyId) : null;
        return link ? { ...pin, civics: [link.civic], confirmedCivic: link.civic, linkedUnit: link.sister_unit_key } : pin;
      });
      return { pins: store.readProjected(state => matchNewsPins(pins, state)), unavailable: newsSnapshot.unavailable };
    }
    const pinReviewInput = z.object({ propertyId: z.string().uuid(), civic: z.string().trim().max(35).optional() });
    async function reviewPin(value: z.infer<typeof pinReviewInput>) {
      const { pins: allPins } = await readPins();
      const pins = allPins.filter(pin => pin.propertyId === value.propertyId);
      const pin = pins.find(item => item.streetId) ?? pins[0];
      if (!pin) throw new Error("Questo immobile non è più disponibile sulla mappa. Aggiorna i pin.");
      const civic = value.civic ?? pin.civics[0] ?? "";
      const canonical = civic ? newsCivic(civic) : null;
      if (value.civic && !canonical) throw new Error("Indica un civico valido, ad esempio 16 o 16/A.");
      const query = pin.streetIds.length && canonical ? { streetIds: pin.streetIds, civic } : null;
      const units = query ? application.query(query, 10000).units : [];
      const queued = store.readProjected(state => new Set(Object.keys(state.importQueue ?? {})));
      const candidates = units.map(unit => ({
        key: unit.key, address: unit.source.fullAddress, cadastral: unit.source.cadastral,
        owners: unit.source.owners.map(owner => ({ name: owner.fullName, taxCode: owner.taxCode.trim().toUpperCase() }))
          .filter(owner => /^[A-Z0-9]{16}$/.test(owner.taxCode)),
        writable: unit.canWrite && !unit.writePending && !unit.writeIssue && !queued.has(unit.key),
        blockedReason: queued.has(unit.key) ? "Immobile già in coda" : unit.writeIssue || (unit.writePending ? "Salvataggio da verificare" : null),
        ...comparePinUnit(pin, unit.source),
      })).sort((a, b) => b.score - a.score || a.address.localeCompare(b.address, "it", { numeric: true }));
      return { pin, civic, query, candidates };
    }
    handle("news-pins", readPins);
    handle("news-pin-review", value => reviewPin(pinReviewInput.parse(value)));
    handle("news-pin-save", async value => {
      const selection = pinReviewInput.extend({ civic: z.string().trim().min(1).max(35), unitKey: id.optional() }).parse(value);
      const review = await reviewPin(selection);
      if (selection.unitKey && !review.candidates.some(candidate => candidate.key === selection.unitKey && candidate.writable))
        throw new Error("L’unità selezionata non è più disponibile per l’Import flash. Cerca di nuovo le unità.");
      const sameCivic = newsCivic(review.pin.civics[0] ?? "") === newsCivic(selection.civic);
      const linkedUnit = "linkedUnit" in review.pin ? review.pin.linkedUnit : null;
      const unitKey = selection.unitKey ?? (sameCivic ? linkedUnit : null);
      const saved = await pinDb().from("worker_pin_civic_links").upsert({
        property_id: selection.propertyId, civic: selection.civic, sister_unit_key: unitKey,
        updated_at: new Date().toISOString(),
      }, { onConflict: "property_id" });
      if (saved.error) throw new Error("Civico o collegamento non salvato. Riprova.");
      return { query: review.query, unitKey };
    });
    handle('zone-directory',zoneDirectory);
    handle('zone-directory-export',async value=>{
      const ids=z.array(id).max(10000).parse(value),directory=await zoneDirectory();
      const rows=directory.streets.filter(s=>ids.includes(s.id)).map(s=>({'Via':s.name,'Località':s.locality,'Codice':s.id,'Zone':directory.areas.filter(a=>s.areaIds.includes(a.id)).map(a=>a.name).join(', '),'Immobili':s.count??0,'Ultima acquisizione':s.lastScanAt??'','Ricerca SISTER':s.searchText??'','Voce SISTER':s.resultName??s.sisterName}));
      if(!rows.length)throw new Error('Nessuna via da esportare');
      const target=await dialog.showSaveDialog({defaultPath:'vie-per-zona.xlsx',filters:[{name:'Excel',extensions:['xlsx']}]});
      if(target.canceled||!target.filePath)return {saved:false};
      const XLSX = await import('xlsx');
      const sheet=XLSX.utils.json_to_sheet(rows);sheet['!cols']=[{wch:38},{wch:18},{wch:14},{wch:35},{wch:12},{wch:26},{wch:30},{wch:38}];
      const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,sheet,'Vie');
      await writeFile(target.filePath,XLSX.write(book,{type:'buffer',bookType:'xlsx'}));return{saved:true,count:rows.length};
    });
    handle("sister-queue", () => sisterBulk.list());
    handle('sister-queue-put-many',value=>sisterBulk.putMany(z.array(id).min(1).max(3000).parse(value)));
    handle("sister-queue-put", value => sisterBulk.put(value));
    handle("sister-queue-remove", value => sisterBulk.remove(id.parse(value)));
    handle("sister-queue-clear", () => sisterBulk.clear(async count => {
      const { response } = await dialog.showMessageBox(options.parent, {
        type: "warning", title: "Svuota coda SISTER",
        message: count === 1 ? "Rimuovere la via dalla coda SISTER?" : `Rimuovere tutte le ${count} vie dalla coda SISTER?`,
        detail: "Le acquisizioni e lo storico restano disponibili.",
        buttons: ["Annulla", "Rimuovi tutte"], defaultId: 0, cancelId: 0,
      });
      return response === 1;
    }));
    handle("sister-queue-start", async () => {
      await startupMemory;
      if (application.hasActiveRun) throw Error("Esiste già una lavorazione attiva");
      if (options.onlineCredentials && options.live) {
        await ensureSynchronized();
        if(operationLease?.held)await finishSharedSession();
        operationLease ??= sync!.operationLease();
        await operationLease.acquire(message => { releasePending=false; memoryError=message; sisterBulk.pause(message); publish(); });
        releasePending=false;
      }
      try {
        if (options.onlineCredentials && options.live) await ensureSynchronized();
        options.beforeStart?.();
        sisterBulk.start(async () => {
          if (options.onlineCredentials && options.live) { await ensureSynchronized(); await operationLease!.renew(); }
        });
        void sisterBulk.waitForIdle().catch(error => {
          memoryError=sanitizeSensitiveText(error instanceof Error ? error.message : "Coda Sister interrotta; checkpoint conservati"); publish();
        }).finally(async () => {
          options.afterIdle?.(); notify();
          try { await finishSharedSession(); } catch(error) { memoryError=error instanceof Error ? error.message : "Sessione da sincronizzare"; publish(); }
        });
      } catch(error) { options.afterIdle?.(); await finishSharedSession(); throw error; }
    });
    handle("detail", value => application.detail(id.parse(value)));
    handle("queue", () => application.importQueue());
    handle('queue-preview',value=>{const v=z.object({keys:z.array(id).max(10000),settings:z.unknown().optional()}).strict().parse(value);return application.previewQueueActivities(v.keys,v.settings);});
    handle("queue-add", value => { const v = z.object({ keys: z.array(id).min(1).max(10000), streetId: id.optional() }).strict().parse(value); return application.enqueue(v.keys, v.streetId); });
    handle("queue-remove", value => { const v = z.object({ keys: z.array(id).min(1).max(10000) }).strict().parse(value); return application.dequeue(v.keys); });
    handle("queue-clear", value => { const v = z.object({ revision: z.number().int().nonnegative() }).strict().parse(value); return application.clearQueue(v.revision); });
    handle("quarantine", () => application.quarantineList());
    handle("unit-detail", value => application.unitDetail(id.parse(value)));
    handle("run-report", value => {
      const v = z.object({ runId: id, page: z.number().int().min(0).max(400) }).strict().parse(value);
      return application.runReport(v.runId, v.page);
    });
    handle("run-prepare-retry", value => application.prepareRunRetry(id.parse(value)));
    handle("copy-unit-owner", value => {
      const v = z.object({ key: id, ownerId: id }).strict().parse(value);
      clipboard.writeText(application.ownerClipboardText(v.key, v.ownerId));
    });
    handle("query-catalog", () => {
      const catalog = application.queryCatalog();
      return { ...catalog, owners: catalog.owners.map(({ taxCode, name, properties }) => ({ taxCode, name, properties })) };
    });
    handle("query", value => { const v = z.object({ query: unitQuerySchema, limit: z.number().int().min(1).max(10000).default(100) }).parse(value); return application.query(v.query, v.limit); });
    handle("query-page", value => {
      const v = z.object({ query: unitQuerySchema, page: z.number().int().min(0).max(100000), streetId: z.string().max(200).nullable(), selectAll: z.boolean().default(false) }).parse(value);
      return application.queryPage(v.query, v.page, v.streetId, v.selectAll);
    });
    handle("save-zone", async value => { const v = z.object({ id: id.optional(), name: z.string().trim().min(1).max(80), streetIds: z.array(id).min(1).max(3000) }).parse(value); return application.saveZone(v.name, v.streetIds, v.id); });
    handle("save-query", async value => { const v = z.object({ id: id.optional(), name: z.string().trim().min(1).max(80), query: unitQuerySchema }).parse(value); return application.saveQuery(v.name, v.query, v.id); });
    handle("bind-network", async value => { const v = z.object({ networkId: id, officialId: id }).parse(value); await application.bindNetwork(v.networkId, v.officialId); });
    handle("history-review", () => application.historyReview());
    handle("associate", async value => { const v = z.object({ propertyId: id, streetId: id }).parse(value); await application.associate(v.propertyId, v.streetId); });
    handle("annotate", async value => { const v = z.object({ streetId: id, note: z.string().max(5000), attention: z.boolean() }).parse(value); await application.annotate(v.streetId, v.note, v.attention); });
    handle("sister-street-settings", async value => { const v = z.object({ streetId: id, settings: sisterStreetSettingsSchema }).strict().parse(value); await application.configureSisterStreet(v.streetId, v.settings); });
    handle("correct", async value => { const v = z.object({ key: id, note: z.string().max(5000), correction: z.object({ address: z.string().min(1).max(500).optional(), category: z.string().min(1).max(20).optional(), owners: z.array(sourceOwner).max(100).optional() }) }).parse(value); await application.correct(v.key, v.correction, v.note); });
    handle("start", async value => {
      await startupMemory;
      if(application.hasActiveRun) throw Error("Esiste già una lavorazione attiva");
      if (options.onlineCredentials && options.live) await ensureSynchronized();
      const v = z.object({ queue: z.boolean().default(false), flashOwner: z.string().regex(/^[A-Z0-9]{16}$/).optional(), streetId: id.optional(), query: unitQuerySchema.optional(), operation: z.enum(["scan", "compare", "apply"]), selected: z.array(id).max(10000).default([]), resumeId: id.optional(), settings: runSettingsSchema.optional() }).parse(value);
      if (v.flashOwner && (v.operation !== "apply" || v.queue || !v.query || v.streetId || v.resumeId || v.settings || v.selected.length !== 1)) throw new Error("L’import flash richiede un proprietario e un immobile della query");
      if (v.operation === "apply" && !v.queue && !v.flashOwner) throw new Error("Avvia dalla coda o scegli Import flash nella query");
      if (v.operation === "apply" && v.resumeId) throw new Error("Questo lavoro è terminato: scegli dalla coda gli immobili da lavorare");
      if (v.queue && (v.operation !== "apply" || v.query || v.streetId)) throw new Error("Selezione della coda non valida");
      if (!v.queue && (!v.query && !v.streetId || v.query && (v.operation === "scan" || v.resumeId))) throw new Error("Scegli una via per acquisire, oppure una query per confrontare e applicare");
      if (options.live && v.operation === "apply" && !v.flashOwner) {
        const state = store.read();
        const settings = runSettings(v.settings);
        const recoveries = v.selected.map(key => pendingUnitImport(state, key)).filter(r => r !== null);
        const activityPlan = application.previewQueueActivities(v.selected, settings);
        const activityText = activityPlan.enabled
          ? `Al massimo ${activityPlan.candidateActivities} nuove attività per ${activityPlan.enabled} immobili: gli immobili dello stesso cliente sono raggruppati. Le attività già inserite nel mese sull'immobile o oggi sul cliente possono ridurre ancora il totale. Si controlla la data di inserimento, non la scadenza. Opzione scelta: ${{ plain: "Telefonata da eseguire", direct_contact: "Contatto diretto automatico: senza recapiti, Eseguito; con recapiti, Telefonata da eseguire", killer: "Killer: contatto Eseguito, Telefonata con recapiti oppure Contatto diretto senza recapiti", none: "nessuna nuova attività" }[settings.activityMode]}. I piani senza attività possono attivarla; un'attività già inviata da verificare conserva le opzioni originali.`
          : "Nessuna nuova attività.";
        const result = await dialog.showMessageBox(options.parent, {
          type: "warning", title: operational ? "Conferma lavorazione nel gestionale" : "Schede di prova concordate",
          message: `Applicare le modifiche a ${v.selected.length} immobili selezionati nel gestionale reale?`,
          detail: `Per i nuovi lavori verranno aggiornati l’anagrafica del principale, la sua quota e i dati dell’immobile. I comproprietari acquisiti vengono conservati in Note catasto. ${settings.replaceUnlistedPrimary ? "Un principale Cloud verificato ma assente dagli intestatari SISTER verrà sostituito con quello con quota maggiore; a parità di quota, il primo SISTER." : "Il principale Cloud viene conservato."} ${settings.importPolicy === "existing_only" ? "Solo schede esistenti." : "Il worker confronta ogni immobile e poi crea o aggiorna; i casi ambigui vanno in quarantena."} ${activityText} ${recoveries.length ? `${recoveries.length} immobili hanno scritture da verificare: conservano dati e opzioni originali, indicati nel riepilogo della coda.` : ""} ${operational ? "" : "Sono ammessi solo gli immobili nella lista di prova. "}Una lavorazione con attività termina solo dopo aver verificato l'attività inserita o quella già presente che la copre. I lavori senza attività restano distinti. Gli esiti sono conservati subito; gli immobili non conclusi restano in coda.`,
          buttons: ["Torna al piano", operational ? "Applica agli immobili selezionati" : "Applica alle schede di prova"], defaultId: 0, cancelId: 0,
        });
        if (result.response !== 1) return null;
      }
      if (v.flashOwner && options.live) await options.openBrowser?.();
      if(options.onlineCredentials && options.live){
        if(application.hasActiveRun)throw new Error("C’è già una lavorazione attiva su questo PC.");
        if(operationLease?.held)await finishSharedSession();
        operationLease??=sync!.operationLease();
        await operationLease.acquire(message=>{releasePending=false;memoryError=message;application.pause();publish();});
        releasePending=false;
        try{await ensureSynchronized();}catch(error){try{await finishSharedSession();}catch{/* Keep reservation until this device reconciles. */}throw error;}
      }
      options.beforeStart?.();
      try {
        const run = v.flashOwner ? await application.startFlash(v.query, v.selected[0]!, v.flashOwner)
          : v.queue ? await application.startQueue(v.selected, v.settings, v.resumeId)
          : v.query ? await application.startQuery(v.query, v.operation as "compare" | "apply", v.selected, v.settings)
          : await application.start(v.streetId!, v.operation, v.selected, v.resumeId, v.settings);
        void application.waitForIdle().finally(async () => {
          options.afterIdle?.();notify();
          try{await finishSharedSession();}catch(error){memoryError=error instanceof Error?error.message:"Sessione da sincronizzare";publish();}
        });
        return run;
      } catch (error) { options.afterIdle?.();try{await finishSharedSession();}catch{/* Preserve pending local work. */}throw error; }
    });
    handle("pause", () => application.pause());

    return {
      application,
      consumeDailyMemory: async () => { await startupMemory; await consumeDailyMemory(); },
      hasAcquisitionVersion: (jobId: string, version: string | undefined) => {
        const record = store.readSelected(state => state.history?.find(record => record.id === jobId));
        return Boolean(record && version && record.at === version);
      },
      get syncing() { return syncing; },
      async close() {
        closing = true;
        application.pause(); await application.waitForIdle();
        await startupMemory;
        await syncLoop.close();
        if(operationLease?.held){try{await finishSharedSession();}catch{/* Reservation retained for recovery. */}operationLease.stop();}
        unsubscribeCommits?.();
        channels.forEach(channel => ipcMain.removeHandler(channel));
        releaseProfile?.(); releaseProfile = undefined;
      },
    };
  } catch (error) {
    (operationLease as TerritoryOperationLease|null)?.stop();syncLoop.stop(); unsubscribeCommits?.(); channels.forEach(channel => ipcMain.removeHandler(channel)); releaseProfile?.(); throw error;
  }
}
