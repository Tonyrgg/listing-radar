import type { CrmPropertySnapshot, ImportV2Checkpoint, SourceProperty } from "../import-v2/model.js";
import { importProgress, propertyWorkIndex } from "./progress.js";
import type { RunSettings } from "./run-options.js";

export type Geometry = { type: "LineString" | "MultiLineString"; coordinates: number[][] | number[][][] };
export type Street = { outsideUrbanArea?:boolean; id: string; name: string; sisterName: string; locality: string; geometry: Geometry | null; geometryEvidence: string | null; needsReview: boolean; catalogKind?: "official" | "network"; osmWayIds?: number[]; linkedOfficialId?: string };
export type Decision = "unknown" | "create" | "update" | "unchanged" | "review" | "synced";
export type Assessment = { candidateIds?: string[]; kind: Decision; reason: string; candidateId: string | null; checkedAt: string; sourceId: string };
export type Observation = { portfoliosExpanded?: boolean; ownersComplete?: boolean; portfolio?: boolean; at: string; runId: string; source: SourceProperty; origin: "simulation" | "sister"; activityEligible?: boolean; historyPropertyId?: string; historyRevision?: string; streetId?: string; importedAt?: string | null; crmId?: string | null; importVerified?: boolean };
export type HistoryIssue = { activityEligible?: boolean; propertyId: string; address: string | null; reason: string; source?: SourceProperty; at?: string; verifiedAt?: string | null; crmId?: string | null; importVerified?: boolean };
export type HistoricalWork = { id: string; streetIds: string[]; street: string | null; status: string; at: string; completedAt: string | null; acquired: number; imported: number; associated: number; issues: HistoryIssue[]; acquiredAt?: string; acquisitionComplete?: boolean; inventoryByStreet?: Record<string, string[]>; inventoryComplete?: boolean };
export type UnitEvent = {
  ownershipReplacement?: ImportV2Checkpoint["ownershipReplacement"];
  id: string; kind: "queued" | "queue_removed" | "acquired" | "compared" | "corrected" | "import_started" | "stage_completed" | "retry_scheduled" | "import_paused" | "import_quarantined" | "import_completed" | "street_associated";
  at: string | null; recordedAt: string; runId: string; operationId?: string; origin: "simulation" | "live"; recovered?: boolean;
  sourceId?: string; streetId?: string; stage?: ImportV2Checkpoint["stage"]; message: string; crmId?: string | null;
  source?: SourceProperty; assessment?: Assessment; note?: string; failure?: Pick<import("../import-v2/model.js").ImportV2Failure, "kind" | "stage" | "message" | "retryable" | "global">;
  activity?: ImportV2Checkpoint["activityEvidence"]; resolution?: ImportV2Checkpoint["propertyResolution"];
  people?: { taxCode: string; crmIds: string[] }[]; syncedPeople?: ImportV2Checkpoint["syncedPeople"];
};
export type Unit = { key: string; streetIds: string[]; observations: Observation[]; sourceVersionId?: string; corrections: { address?: string; category?: string; owners?: SourceProperty["owners"] }; note: string; assessment: Assessment | null; importedAt: string | null; crmId: string | null; journal?: UnitEvent[] };
/** One frozen completion fact. Absent on historical imports: never inferred from a newer checkpoint. */
export type RunImport = { at: string; crmId: string; proof?: {
  version: 1; itemId: string; sourcePropertyId: string; crmId: string; at: string;
  activity: SourceProperty["activity"]; evidence: ImportV2Checkpoint["activityEvidence"];
} };
export type Run = { dailyCovered?: Record<string,{activityId:string; clientId:string; activityDay:string}>; updatedAt?: string; progressRevision?: number; followUps?:Record<string,{at:string;reason:string;address?:string}>; deviceId?: string; reusedKeys?: string[]; portfolioKeys?: string[]; waiting?: string | null; skipped?: Record<string, { at: string; reason: string; address?: string }>; unitSettings?: Record<string, RunSettings>; queueEntryIds?: Record<string, string>; unitStreetIds?: Record<string, string>; selectionScope?: string[]; query?: import("./query.js").UnitQuery; id: string; streetId: string; operation: "scan" | "compare" | "apply"; origin: "simulation" | "live"; state: "running" | "paused" | "failed" | "completed" | "stopped"; startedAt: string; endedAt: string | null; handled: number; total: number | null; error: string | null; itemKeys: string[]; checkpoint?: unknown; acquisitionRunId?: string | null; imports?: Record<string, RunImport>; settings?: RunSettings; applySources?: Record<string, SourceProperty> };
export type Event = { id: string; streetId: string; at: string; text: string; unitKey?: string };
export type StreetMemory = { sisterQueue?: import("./sister-bulk.js").SisterQueueEntry; note: string; attention: boolean; updatedAt: string; registeredAt?: string; sisterSearch?: import("./sister-street-settings.js").SisterStreetSettings };
export type SyncConflict = { id: string; path: string[]; values: unknown[]; detectedAt: string; resolvedAt: string | null };
export type QuarantineItem = { id: string; streetId: string; runId: string; at: string; reason: string; address: string; cadastral: SourceProperty["cadastral"] | null; source?: SourceProperty; checkpoint?: ImportV2Checkpoint; unitKey?: string; recordKey?: string; origin: "scan" | "apply"; resolvedAt: string | null };
export type TerritoryState = { syncConflicts?: Record<string, SyncConflict>; cloudMemory?: import("./cloud-memory.js").CloudMemory;  importQueue?: Record<string, import("./import-queue.js").ImportQueueEntry>; quarantine?: Record<string, QuarantineItem>; zones?: Record<string, import("./query.js").WorkerZone>; savedQueries?: Record<string, import("./query.js").SavedUnitQuery>; version: 1; streets: Street[]; memories: Record<string, StreetMemory>; units: Record<string, Unit>; runs: Run[]; events: Event[]; checkpoints: Record<string, ImportV2Checkpoint>; virtualCrm: Record<string, CrmPropertySnapshot>; virtualPeople: Record<string, import("../import-v2/model.js").CrmPersonSnapshot>; virtualActivities?: Record<string, { id: string; propertyId: string; activity: SourceProperty["activity"];clientId?:string;activityDate?:string;createdAt?:string }>; history?: HistoricalWork[]; historicalStreetMappings?: Record<string, string>; networkBindings?: Record<string, { officialId: string; confirmedAt: string; geometry?: Geometry; evidence?: string | null }> };
export type StreetStatus = "unseen" | "running" | "paused" | "review" | "acquired" | "completed";

export const STATUS_LABELS: Record<StreetStatus, string> = { unseen: "Mai acquisita", running: "In corso", paused: "Da riprendere", review: "Da verificare", acquired: "Acquisita", completed: "Allineata" };
export const DECISION_LABELS: Record<Decision, string> = { unknown: "Da confrontare", create: "Da creare", update: "Da aggiornare", unchanged: "Già coerente", review: "Da verificare", synced: "Allineato" };
export function latest(unit: Unit): Observation { const result = unit.observations.at(-1); if (!result) throw new Error("Immobile privo di acquisizione"); return result; }
export function effectiveSource(unit: Unit): SourceProperty {
  const source = structuredClone(latest(unit).source);
  source.sourcePropertyId = unit.sourceVersionId ?? source.sourcePropertyId;
  if (unit.corrections.address !== undefined) source.fullAddress = unit.corrections.address;
  if (unit.corrections.category !== undefined) source.category = unit.corrections.category;
  if (unit.corrections.owners !== undefined) source.owners = structuredClone(unit.corrections.owners);
  return source;
}
export function unitKey(source: SourceProperty): string {
  const values = [source.municipality, source.cadastral.urbanSection ?? "", source.cadastral.sheet, source.cadastral.parcel, source.cadastral.subaltern];
  if (![values[0], values[2], values[3]].every(x => x?.trim())) throw new Error("Identità catastale incompleta");
  return values.map(x => String(x).trim().toUpperCase()).join("|");
}
export function streetSummary(state: TerritoryState, street: Street, work = propertyWorkIndex(state), now = Date.now(),
  pendingKeys = new Set(Object.values(state.quarantine ?? {}).filter(q => !q.resolvedAt && q.unitKey).map(q => q.unitKey)),
  quarantineByStreet?: ReadonlyMap<string, number>) {
  const streetIds = relatedStreetIds(state, street.id);
  const quarantineCount = quarantineByStreet ? streetIds.reduce((total, id) => total + (quarantineByStreet.get(id) ?? 0), 0)
    : Object.values(state.quarantine ?? {}).filter(q => !q.resolvedAt && streetIds.includes(q.streetId)).length;
  const units = Object.values(state.units).filter(unit => unit.streetIds.some(id => streetIds.includes(id)) && !pendingKeys.has(unit.key));
  const runs = state.runs.filter(run => streetIds.includes(run.streetId));
  const lastScan = [...runs].reverse().find(run => run.operation === "scan");
  const completeScan = [...runs].reverse().find(run => run.operation === "scan" && run.state === "completed");
  const lastObservationAt = units.map(unit => latest(unit).at).sort().at(-1) ?? null;
  const lastRun = runs.at(-1);
  const memory = state.memories[street.id];
  const review = units.filter(unit => unit.assessment?.kind === "review").length;
  const unresolved = units.filter(unit => !["synced", "unchanged"].includes(unit.assessment?.kind ?? "unknown")).length;
  let status: StreetStatus = "unseen";
  if (units.length) status = "acquired";
  if (lastScan) status = lastScan.state === "completed" ? "acquired" : "paused";
  if (lastScan?.state === "completed" && !unresolved && !quarantineCount) status = "completed";
  const attention = streetIds.some(id => state.memories[id]?.attention);
  if (review || attention) status = "review";
  if (lastRun?.operation !== "apply" && (lastRun?.state === "paused" || lastRun?.state === "failed")) status = "paused";
  if (lastRun?.state === "running") status = "running";
  return { ...street, acquisitionState: lastScan?.state ?? null, quarantineCount, status, label: STATUS_LABELS[status], count: units.length, review, unresolved, lastScanAt: completeScan?.endedAt ?? null, lastObservationAt, registeredAt: memory?.registeredAt ?? null, attention, progress: importProgress(state, streetIds, now, work) };
}
export function relatedStreetIds(state: TerritoryState, id: string) { return [id, ...Object.entries(state.networkBindings ?? {}).filter(([, binding]) => binding.officialId === id).map(([networkId]) => networkId)]; }

/** Index membership once. Keep all runs and streets for inventory recognition
 * and cross-street import proofs, exactly as in the individual dossier. */
export function streetSummaries(state: TerritoryState) {
  const members = new Map<string, Record<string, Unit>>();
  const pendingKeys = new Set<string | undefined>();
  const quarantineByStreet = new Map<string, number>();
  for (const issue of Object.values(state.quarantine ?? {})) {
    if (issue.resolvedAt) continue;
    if (issue.unitKey) pendingKeys.add(issue.unitKey);
    quarantineByStreet.set(issue.streetId, (quarantineByStreet.get(issue.streetId) ?? 0) + 1);
  }
  for (const unit of Object.values(state.units)) for (const id of unit.streetIds) {
    const canonical = state.networkBindings?.[id]?.officialId ?? id;
    let group = members.get(canonical);
    if (!group) members.set(canonical, group = {});
    group[unit.key] = unit;
  }
  const now = Date.now(), work = propertyWorkIndex(state, now);
  return state.streets.filter(s => !s.linkedOfficialId&&!s.outsideUrbanArea).map(street => streetSummary({ ...state, units: members.get(street.id) ?? {} }, street, work, now, pendingKeys, quarantineByStreet));
}
