import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { readFile, writeFile, rename, stat } from "node:fs/promises";
import path from "node:path";
import type { TerritoryState } from "./model.js";
import type { TerritoryStore } from "./store.js";
import { validateCloudMemory } from "./cloud-memory.js";
import { diffRecords, mergeTerritory, recordsState, syncRecords, type SyncRecord } from "./sync-records.js";
import {TerritoryOperationLease} from "./operation-lease.js";
import {SharedActivityWriteGuard} from './activity-write-guard.js';

export type TerritorySyncConfig = { url: string; key: string; workspaceId: string; ownerId: string; profileKind: "live" | "simulation"; environment?: "online" };
export type SyncBinding = { revision: number; localHash: string; syncedAt: string | null; workspaceId?: string; ownerId?: string; profileKind?: string; url?: string; baseline?: TerritoryState };
type Remote = { id: string; owner_id: string; profile_kind: "live" | "simulation"; revision: number; state: TerritoryState };
export function localSyncConfig(config: TerritorySyncConfig): TerritorySyncConfig {
  const url = new URL(config.url);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || !url.port || url.pathname !== "/" || url.search || url.hash || url.username || url.password) throw new Error("La sincronizzazione del laboratorio ammette solo Supabase locale; i progetti remoti sono esclusi");
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(config.workspaceId) || !uuid.test(config.ownerId) || !config.key || !["simulation", "live"].includes(config.profileKind)) throw new Error("Configurazione della memoria condivisa non valida");
  return config;
}
/** Remote access is allowed only to the project already configured in the desktop main process. */
export function onlineSyncConfig(config: TerritorySyncConfig, approvedUrl: string): TerritorySyncConfig {
  const url = new URL(config.url);
  if (url.protocol !== "https:" || !/^[a-z0-9]+\.supabase\.co$/.test(url.hostname) || url.port || url.pathname !== "/" || url.search || url.hash || url.username || url.password || url.origin !== new URL(approvedUrl).origin || config.environment !== "online" || config.profileKind !== "live") throw new Error("La memoria online deve usare il progetto Supabase configurato nell'app e il profilo reale");
  // Reuse identity validation without allowing this URL through the local gate.
  localSyncConfig({ ...config, url: "http://127.0.0.1:54321" });
  return config;
}
export function territoryDigest(value: unknown): string {
  const raw = value as Partial<TerritoryState> | null;
  if (raw?.version === 1 && Array.isArray(raw.streets) && Array.isArray(raw.runs) && raw.units && raw.memories && raw.checkpoints) {
    const normalized = { ...raw };
    for (const key of ["virtualActivities", "historicalStreetMappings", "networkBindings", "zones", "savedQueries", "importQueue", "quarantine", "syncConflicts", "history"] as const) {
      if (normalized[key] && Object.keys(normalized[key]!).length === 0) delete normalized[key];
    }
    if (normalized.cloudMemory && !Object.keys(normalized.cloudMemory.people).length && !Object.keys(normalized.cloudMemory.properties).length) delete normalized.cloudMemory;
    value = normalized;
  }
  return digest(value);
}
function digest(value: unknown): string {
  const stable = (data: unknown): unknown => Array.isArray(data) ? data.map(stable) : data && typeof data === "object" ? Object.fromEntries(Object.entries(data).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => [k, stable(v)])) : data;
  return createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
}
function validateState(state: TerritoryState, kind: TerritorySyncConfig["profileKind"]) {
  validateCloudMemory(state.cloudMemory);
  if (state.version !== 1 || !Array.isArray(state.streets) || !Array.isArray(state.runs) || !state.memories || !state.units || !state.checkpoints || !state.virtualCrm || !state.virtualPeople || !Array.isArray(state.events)) throw new Error("Archivio remoto non riconosciuto");
  if (state.importQueue !== undefined && (!state.importQueue || Array.isArray(state.importQueue) || typeof state.importQueue !== "object" || Object.entries(state.importQueue).some(([key, entry]) => !entry || entry.key !== key || typeof entry.id !== "string" || !entry.id || typeof entry.streetId !== "string" || !entry.streetId || typeof entry.addedAt !== "string" || !Number.isFinite(Date.parse(entry.addedAt))))) throw new Error("Coda dell'archivio remoto non riconosciuta");
  for (const unit of Object.values(state.units)) {
    if (!Array.isArray(unit.observations) || !unit.observations.length || unit.observations.some(o => (o.origin === "simulation") !== (kind === "simulation") || o.source.municipality.trim().toUpperCase() !== "BITONTO")) throw new Error("Il workspace contiene dati di un altro profilo o Comune");
  }
}
export class TerritorySync {
  operationLease(){return new TerritoryOperationLease(this.client,this.config.workspaceId,this.config.ownerId,this.store.deviceId);}
  activityWriteGuard(){return new SharedActivityWriteGuard(this.client,this.config);}
  private readonly client: SupabaseClient;
  private digestCache: { revision: number; hash: string; conflicts: NonNullable<TerritoryState["syncConflicts"]>[string][] } | null = null;
  private bindingCache: { stamp: string; value: SyncBinding } | null = null;
  private reconciliation: Promise<unknown> = Promise.resolve();
  private cleanStoreRevision: number | null = null;
  constructor(private readonly store: TerritoryStore, private readonly directory: string, private readonly config: TerritorySyncConfig, client?: SupabaseClient, approvedUrl?: string) {
    if (config.environment === "online") onlineSyncConfig(config, approvedUrl ?? "http://localhost"); else localSyncConfig(config);
    this.client = client ?? createClient(config.url, config.key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(15000) }) } });
  }
  private get bindingFile() { return path.join(this.directory, this.config.environment === "online" ? "sync-state-online.json" : "sync-state.json"); }
  private async binding(): Promise<SyncBinding> {
    try {
      const info = await stat(this.bindingFile); const stamp = `${info.mtimeMs}:${info.size}`;
      if (this.bindingCache?.stamp === stamp) return this.bindingCache.value;
      const binding = JSON.parse(await readFile(this.bindingFile, "utf8")) as SyncBinding;
      if (!Number.isSafeInteger(binding.revision) || binding.revision < 0 || typeof binding.localHash !== "string" || !/^[a-f0-9]{64}$/.test(binding.localHash)) throw new Error("Registro di sincronizzazione non valido: conserva gli archivi prima del recupero");
      if (binding.workspaceId !== this.config.workspaceId || binding.ownerId !== this.config.ownerId || binding.profileKind !== this.config.profileKind) throw new Error("La configurazione è cambiata rispetto all'ultima sincronizzazione. Conserva e confronta gli archivi prima di cambiare workspace.");
      if ((this.config.environment === "online" || binding.url) && binding.url !== new URL(this.config.url).origin) throw new Error("Il progetto della memoria è cambiato. Nessun archivio viene sostituito.");
      if (binding.baseline && digest(binding.baseline) === binding.localHash) binding.localHash = territoryDigest(binding.baseline);
      this.bindingCache = { stamp, value: binding }; return binding;
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return { revision: 0, localHash: "", syncedAt: null }; }
  }
  private async remember(revision: number, state: TerritoryState, localHash = territoryDigest(state)) {
    const file = this.bindingFile;
    const binding = { revision, localHash, baseline: state, syncedAt: new Date().toISOString(), workspaceId: this.config.workspaceId, ownerId: this.config.ownerId, profileKind: this.config.profileKind, url: new URL(this.config.url).origin };
    await writeFile(`${file}.tmp`, JSON.stringify(binding), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
    const info = await stat(file);
    this.bindingCache = { stamp: `${info.mtimeMs}:${info.size}`, value: binding };
  }
  private async remote(): Promise<Remote | null> {
    const result = await this.client.from("territory_lab_workspaces").select("*").eq("id", this.config.workspaceId).eq("owner_id", this.config.ownerId).maybeSingle();
    if (result.error) throw new Error("Memoria condivisa non raggiungibile. L'archivio locale resta conservato.");
    const data = result.data as Remote | null;
    if (data) {
      if (data.id !== this.config.workspaceId || data.owner_id !== this.config.ownerId || !Number.isSafeInteger(data.revision) || data.revision < 1) throw new Error("Identità o revisione della memoria condivisa non valida");
      if (data.profile_kind !== this.config.profileKind) throw new Error("Workspace assegnato a un altro profilo");
      validateState(data.state, this.config.profileKind);
    }
    return data;
  }
  async status() {
    const binding = await this.binding();
    if (this.digestCache?.revision !== this.store.revision) {
      this.digestCache = this.store.readProjected(state => ({
        revision: this.store.revision,
        hash: territoryDigest(state),
        conflicts: Object.values(state.syncConflicts ?? {}).filter(c => !c.resolvedAt)
      }));
    }
    return { configured: true, environment: this.config.environment ?? "locale", revision: binding.revision, syncedAt: binding.syncedAt, pending: this.digestCache.hash !== binding.localHash, conflicts: this.digestCache.conflicts };
  }
  async reconcile() {
    if (this.config.environment === "online") {
      const task = this.reconciliation.then(() => this.reconcileChanges());
      this.reconciliation = task.catch(() => undefined);
      return task;
    }
    const [binding, remote] = await Promise.all([this.binding(), this.remote()]);
    if (remote && remote.revision > binding.revision) {
      const local = this.store.read();
      const hasWork = Object.keys(local.units).length || local.runs.length || local.events.length || Object.values(local.memories).some(m => m.note || m.attention) || local.history?.length || Object.keys(local.networkBindings ?? {}).length || Object.keys(local.zones ?? {}).length || Object.keys(local.savedQueries ?? {}).length || Object.keys(local.importQueue ?? {}).length;
      if (territoryDigest(local) === territoryDigest(remote.state) || (binding.localHash && territoryDigest(local) === binding.localHash) || (!binding.localHash && !hasWork)) return this.pull();
    }
    return this.push();
  }
  private async reconcileChanges() {
    for (let attempt = 0; attempt < 4; attempt++) {
      const binding = await this.binding();
      if (binding.baseline) validateState(binding.baseline, this.config.profileKind);
      const args = { p_workspace_id: this.config.workspaceId, p_owner_id: this.config.ownerId, p_profile_kind: this.config.profileKind };
      const incoming = await this.readChanges(args, binding.baseline ? binding.revision : 0);
      if (!incoming) continue; // Another writer committed between recovery pages.
      const { revision, changes } = incoming;
      if (!Number.isSafeInteger(revision) || revision < binding.revision || !Array.isArray(changes)) throw new Error("Revisione online non valida: archivio locale conservato");
      if (binding.baseline && revision === binding.revision && !changes.length && this.cleanStoreRevision === this.store.revision) return { revision, changed: false };
      const local = this.store.read();
      validateState(local, this.config.profileKind);
      const capturedRevision = this.store.revision;
      // With an acknowledged baseline and an unchanged server revision, the
      // only changes are local. CAS on upload still detects concurrent writers.
      let remote = binding.baseline;
      let merged = local;
      if (!remote || changes.length || revision !== binding.revision) {
        const records = remote ? syncRecords(remote) : new Map<string, SyncRecord>();
        for (const row of changes) {
          if (!row || typeof row.collection !== "string" || typeof row.key !== "string") throw new Error("Aggiornamento online non riconosciuto");
          const id = JSON.stringify([row.collection, row.key]);
          if (row.deleted) records.delete(id); else records.set(id, row);
        }
        remote = recordsState(records);
        if (revision) validateState(remote, this.config.profileKind);
        merged = revision ? mergeTerritory(binding.baseline, local, remote, 'server') : local;
        validateState(merged, this.config.profileKind);
        if (!binding.baseline && revision) await this.store.backupBeforeSharedRecovery();
      }
      const patch = revision ? diffRecords(remote, merged) : [];
      let nextRevision = revision;
      if (!revision || patch.length) {
        const save = await this.client.rpc(revision ? "save_territory_workspace_changes" : "save_territory_lab_workspace", {
          ...args, p_expected_revision: revision, ...(revision ? { p_changes: patch } : { p_state: merged }),
        });
        if (save.error?.code === "40001") continue;
        if (save.error) throw new Error(`Salvataggio online non confermato (${save.error.code || "rete"}): riprovo senza perdere i dati locali.`);
        nextRevision = Number(save.data);
        if (nextRevision !== revision + 1) throw new Error("Risposta online non confermata: archivio locale conservato");
      }
      const mergedHash = territoryDigest(merged);
      const receivedChanges = local !== merged && territoryDigest(local) !== mergedHash;
      if (receivedChanges) await this.store.change(current => {
        // Runs keep committing while the network is in flight. Rebase again inside
        // the same serial disk transaction so a new success can never be replaced.
        const next = mergeTerritory(local, current, merged, 'server');
        Object.assign(current, next);
      });
      // Exactly what was acknowledged, never a newer local checkpoint not sent yet.
      if (nextRevision !== binding.revision || mergedHash !== binding.localHash) await this.remember(nextRevision, merged, mergedHash);
      this.cleanStoreRevision = !receivedChanges && capturedRevision === this.store.revision ? capturedRevision : null;
      if (this.cleanStoreRevision !== null) {
        this.digestCache = {
          revision: this.cleanStoreRevision,
          hash: mergedHash,
          conflicts: Object.values(merged.syncConflicts ?? {}).filter(c => !c.resolvedAt)
        };
      }
      return { revision: nextRevision, changed: patch.length > 0 || receivedChanges || !revision };
    }
    throw new Error("Altra postazione in aggiornamento: riprovo automaticamente. Dati locali conservati.");
  }
  private async readChanges(args: Record<string, string>, since: number): Promise<{revision:number;changes:SyncRecord[]}|null> {
    const changes: SyncRecord[] = [];
    let cursor: {collection:string;key:string}|null = null;
    let revision: number|null = null;
    const cursors = new Set<string>();
    for (let page=0;page<1000;page++) {
      let result = await this.client.rpc("read_territory_workspace_changes", {...args,p_since:since,p_after:cursor,p_until:revision});
      // Compatibility while the server migration is being deployed.
      if (page===0 && result.error?.code==='PGRST202') result=await this.client.rpc("read_territory_workspace_changes", {...args,p_since:since});
      if (result.error?.code==='40001') return null;
      if (result.error) throw new Error(`Sincronizzazione online non raggiungibile o schema da aggiornare (${result.error.code || 'rete'}). I dati locali restano conservati.`);
      const data=result.data as {revision:number;changes:SyncRecord[];next?:{collection:string;key:string}|null};
      if (!data || !Number.isSafeInteger(data.revision) || data.revision<since || revision!==null && revision!==data.revision || !Array.isArray(data.changes)) throw new Error('Lettura online incompleta: archivio locale conservato');
      revision=data.revision;changes.push(...data.changes);
      if (!data.next) return {revision,changes};
      if (typeof data.next.collection!=='string' || typeof data.next.key!=='string' || !data.changes.length || cursors.has(JSON.stringify(data.next))) throw new Error('Cursore online non valido: archivio locale conservato');
      cursor=data.next;cursors.add(JSON.stringify(cursor));
    }
    throw new Error('Recupero online troppo esteso: archivio locale conservato');
  }
  async push() {
    const local = this.store.read(); validateState(local, this.config.profileKind);
    if (local.runs.some(run => run.state === "running")) throw new Error("Metti in pausa prima di sincronizzare");
    const [binding, remote] = await Promise.all([this.binding(), this.remote()]);
    if (remote && territoryDigest(remote.state) === territoryDigest(local)) { await this.remember(remote.revision, local); return { revision: remote.revision, changed: false }; }
    if ((remote?.revision ?? 0) !== binding.revision) throw new Error("La memoria condivisa è cambiata. Confronta gli archivi prima di caricare: nessuna sovrascrittura automatica.");
    const result = await this.client.rpc("save_territory_lab_workspace", { p_workspace_id: this.config.workspaceId, p_owner_id: this.config.ownerId, p_profile_kind: this.config.profileKind, p_expected_revision: binding.revision, p_state: local });
    if (result.error) throw new Error(result.error.code === "40001" ? "Un'altra sessione ha aggiornato la memoria. L'archivio locale resta conservato." : "Caricamento non confermato. Rileggi la memoria condivisa prima di riprovare.");
    const revision = Number(result.data);
    if (!Number.isSafeInteger(revision) || revision !== binding.revision + 1) throw new Error("Risposta della memoria condivisa non confermata; archivio locale conservato");
    await this.remember(revision, local);
    return { revision, changed: true };
  }
  async pull() {
    const local = this.store.read(); const [binding, remote] = await Promise.all([this.binding(), this.remote()]);
    if (!remote) throw new Error("Nessun archivio presente nella memoria condivisa");
    if (remote.revision < binding.revision) throw new Error("La memoria condivisa ha una revisione più vecchia. L'archivio locale resta conservato.");
    if (territoryDigest(local) === territoryDigest(remote.state)) { await this.remember(remote.revision, local); return { revision: remote.revision, changed: false }; }
    const hasWork = Object.keys(local.units).length || local.runs.length || local.events.length || Object.values(local.memories).some(m => m.note || m.attention) || local.history?.length || Object.keys(local.networkBindings ?? {}).length || Object.keys(local.zones ?? {}).length || Object.keys(local.savedQueries ?? {}).length || Object.keys(local.importQueue ?? {}).length;
    if ((binding.localHash && territoryDigest(local) !== binding.localHash) || (!binding.localHash && hasWork)) throw new Error("Ci sono dati o modifiche locali da conservare. Nessun archivio viene sostituito automaticamente.");
    const incoming = structuredClone(remote.state);
    for (const run of incoming.runs) if (run.state === "running") { run.state = "paused"; run.error = "Operazione recuperata dalla memoria condivisa: verifica la sessione e riprendi dal punto conservato."; }
    const before = territoryDigest(local);
    await this.store.replace(incoming, current => territoryDigest(current) === before);
    await this.remember(remote.revision, this.store.read());
    return { revision: remote.revision, changed: true };
  }
}
