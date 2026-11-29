import type { TerritoryState } from "./model.js";
import { normalizeSisterStreet } from "../core/street-scan.js";
import { parsePropertyAddress, stripSisterMunicipalityPrefix } from "../core/normalize.js";
import { addressIdentity } from "../import-v2/identity.js";
import type { Run } from "./model.js";
import type { SisterStreetRunCheckpoint } from "../services/sister-street-run.js";
import { activityDay, romeDay, validActivityCoverage } from "../import-v2/activity-policy.js";
import { sameCrmRecordId } from "../core/crm-record-id.js";

const valid = (at: string | null | undefined): at is string => Boolean(at && Number.isFinite(Date.parse(at)));
export type ImportDistribution = {
  total: number | null; imported: number; percent: number | null;
  observed?: number;
  recent: number; aging: number; older: number; stale: number; acquired: number; unacquired: number; never: number; undated: number;
  lastImportedAt: string | null; ageDays: number | null; tone: ReturnType<typeof importAge>["tone"]; confirmedTone?: ReturnType<typeof importAge>["tone"];
};

export function propertyWorkIndex(state: TerritoryState, now = Date.now()) {
  const activity = new Map<string, string>();
  const imports = new Map<string, string | null>();
  const activityRuns = new Set<string>();
  const applyByAcquisition = new Map<string,Run[]>();
  const today = romeDay(new Date(now));
  for (const run of state.runs) if (run.operation === "apply") {
    if(run.acquisitionRunId){
      const group=applyByAcquisition.get(run.acquisitionRunId)??[];
      group.push(run);
      applyByAcquisition.set(run.acquisitionRunId,group);
    }
    for (const [key, record] of Object.entries(run.imports ?? {})) {
      if (!record.crmId) continue;
      const proof = record.proof, evidence = proof?.evidence;
      if (proof?.activity.enabled) activityRuns.add(`${run.id}:${key}`);
      if (!proof?.activity.enabled && (!imports.has(key) || valid(record.at) && record.at > (imports.get(key) ?? ""))) imports.set(key, record.at);
      if (!proof?.activity.enabled || !evidence?.activityId || evidence.operationId !== proof.itemId || !sameCrmRecordId(proof.crmId, record.crmId)) continue;
      const day = evidence.outcome === "covered" && evidence.coverage?.kind === "property_month" && validActivityCoverage(evidence, record.crmId)
        ? evidence.coverage.activityDay
        : (evidence.outcome === "created" || evidence.outcome === "existing") && evidence.descriptionVerified && evidence.statusVerified
          && evidence.expectedStatus === proof.activity.status && sameCrmRecordId(evidence.propertyId, record.crmId)
          ? activityDay({ createdAt: evidence.activityDay ?? null, activityDate: null }) : null;
      if (day && day <= today && day > (activity.get(key) ?? "")) activity.set(key, day);
    }
  }
  const streetsById = new Map(state.streets.map(street => [street.id, street]));
  let knownStreetNames: Set<string> | undefined;
  const namesFor = (id: string) => {
    const street = streetsById.get(id);
    return street ? [street.name, street.sisterName, state.memories[id]?.sisterSearch?.resultName ?? ""] : [];
  };
  const isKnownStreet = (name: string) => {
    knownStreetNames ??= new Set(state.streets.flatMap(street => namesFor(street.id).map(normalizeSisterStreet)));
    return knownStreetNames.has(name);
  };
  return { activity, imports, activityRuns, applyByAcquisition, namesFor, isKnownStreet };
}

/** Last verified import per cadastral unit, across acquisitions, within the newest inventory. */
function importDistribution(state: TerritoryState, keys: string[], total: number | null, now: number, work: ReturnType<typeof propertyWorkIndex>, activitiesOnly = false): ImportDistribution {
  const inventory = new Set(keys), proofs = new Map<string, string | null>();
  const add = (key: string, at: string | null | undefined) => {
    if (!inventory.has(key)) return;
    const date = valid(at) && Date.parse(at) <= now ? at : null;
    if (!proofs.has(key) || (date && (!proofs.get(key) || Date.parse(date) > Date.parse(proofs.get(key)!)))) proofs.set(key, date);
  };
  if (!activitiesOnly) for (const key of inventory) {
    for (const observation of state.units[key]?.observations ?? []) if (observation.importVerified && observation.crmId) add(key, observation.importedAt);
    for (const event of state.units[key]?.journal ?? []) if (event.kind === "import_completed" && event.crmId && !work.activityRuns.has(`${event.runId}:${key}`)) add(key, event.at);
    if (work.imports.has(key)) add(key, work.imports.get(key));
  }
  let latestActivity: string | null = null;
  for (const key of inventory) {
    const day = work.activity.get(key);
    if (day) {
      proofs.set(key, day);
      if (!latestActivity || day > latestActivity) latestActivity = day;
    }
  }
  const lastImportedAt = [...proofs.values()].filter(valid).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  // Availability and quarantine do not erase a preserved SISTER acquisition.
  // Inventory-only rows, however, do not prove that their full data was read.
  const acquired = [...inventory].filter(key => !proofs.has(key) && state.units[key]?.observations.some(o => o.origin === "sister" || o.origin === "simulation")).length;
  const never = inventory.size - proofs.size;
  const distribution: ImportDistribution = { total, observed: inventory.size, imported: proofs.size, percent: total ? Math.round(proofs.size / total * 100) : null, recent: 0, aging: 0, older: 0, stale: 0, acquired, unacquired: never - acquired, never, undated: 0, lastImportedAt, ...importAge(lastImportedAt, now), confirmedTone: importAge(latestActivity, now).tone };
  for (const at of proofs.values()) {
    const tone = importAge(at, now).tone;
    if (tone === "never") distribution.undated++;
    else distribution[tone]++;
  }
  return distribution;
}
export function importAge(at: string | null, now = Date.now()) {
  const days = valid(at) ? (Date.parse(romeDay(new Date(now))) - Date.parse(at.length === 10 ? at : romeDay(new Date(at)))) / 86400000 : null;
  if (days === null || days < 0) return { ageDays: null, tone: "never" as const };
  return { ageDays: days, tone: days <= 30 ? "recent" as const : days <= 60 ? "aging" as const : days <= 90 ? "older" as const : "stale" as const };
}

/** Coverage belongs to the latest acquisition cohort, never the selected apply subset. */
export function importProgress(state: TerritoryState, streetIds: string[], now = Date.now(), work = propertyWorkIndex(state, now)) {
  const units = Object.values(state.units).filter(u => u.streetIds.some(id => streetIds.includes(id)));
  const observations = (runId: string) => units.flatMap(u => u.observations.filter(o => o.runId === runId && (!o.streetId || streetIds.includes(o.streetId))).map(o => ({ unit: u, observation: o })));
  const names = new Set(streetIds.flatMap(id => work.namesFor(id)).filter(Boolean).map(normalizeSisterStreet));
  const scanInventory = (run: Run) => {
    const checkpoint = run.checkpoint as SisterStreetRunCheckpoint | undefined;
    const runNames = new Set([...names, ...checkpoint?.variants?.map(v => normalizeSisterStreet(v.text)) ?? []]);
    if (!checkpoint?.results?.some(result => result.inventoryProperties)) return { keys: [...new Set(run.itemKeys)], complete: run.state === "completed" };
    const keys = new Set<string>();
    const identityKey = (sheet: string, parcel: string, sub: string | null | undefined) => JSON.stringify([sheet, parcel, sub === undefined ? false : sub]);
    const unitsByIdentity = new Map<string, Set<string>>();
    for (const unit of units) for (const observation of unit.observations) {
      const { sheet, parcel, subaltern } = observation.source.cadastral;
      const key = identityKey(sheet, parcel, subaltern);
      const matches = unitsByIdentity.get(key) ?? new Set<string>();
      matches.add(unit.key);
      unitsByIdentity.set(key, matches);
    }
    let complete = run.state === "completed";
    for (const result of checkpoint.results) {
      if (!result.inventoryProperties) { if (result.outcome !== "empty") complete = false; continue; }
      for (const property of result.inventoryProperties) {
        const address = property.address && stripSisterMunicipalityPrefix(property.address, "BITONTO");
        const identity = address && addressIdentity(address);
        // A floor without a civic is still an exact street name, not a different road.
        const name = address && normalizeSisterStreet(identity ? identity.street : parsePropertyAddress(address).address);
        if (!name) { complete = false; continue; }
        if (!runNames.has(name)) {
          // An unrecognised address cannot prove that this row belongs elsewhere.
          if (!work.isKnownStreet(name)) complete = false;
          continue;
        }
        if (property.municipality.toUpperCase() !== "BITONTO" || !property.sheet || !property.parcel) { complete = false; continue; }
        const matches = unitsByIdentity.get(identityKey(property.sheet, property.parcel, property.subaltern));
        if (matches && matches.size > 1) { complete = false; continue; }
        keys.add(matches?.values().next().value ?? ["BITONTO", "", property.sheet, property.parcel, property.subaltern].map(value => value.trim().toUpperCase()).join("|"));
      }
    }
    return { keys: [...keys], complete };
  };
  const latestScan = state.runs.filter(r => r.operation === "scan" && streetIds.includes(r.streetId) && valid(r.startedAt))
    .reverse().sort((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt))[0];
  const candidates = [
    ...(latestScan ? [{id:latestScan.id,at:latestScan.startedAt,...scanInventory(latestScan)}] : []),
    ...(state.history ?? []).filter(h => h.streetIds.some(id => streetIds.includes(id))).map(h => {
      const rows = observations(`history:${h.id}`);
      if (h.inventoryByStreet) {
        const keys = streetIds.flatMap(id => h.inventoryByStreet?.[id] ?? []);
        // Expanded owner portfolios on other streets are useful observations,
        // but do not become complete street inventories by association.
        return { id: `history:${h.id}`, at: h.acquiredAt ?? h.at, complete: Boolean(h.inventoryComplete) && keys.length > 0, keys: [...new Set(keys.length ? keys : rows.map(r => r.unit.key))] };
      }
      const unresolved = h.issues.some(issue => {
        const address = issue.source?.fullAddress ?? issue.address;
        const identity = address && addressIdentity(stripSisterMunicipalityPrefix(address, "BITONTO"));
        // An issue on another identifiable street cannot change this street's denominator.
        return !identity || names.has(normalizeSisterStreet(identity.street));
      });
      return { id: `history:${h.id}`, at: h.acquiredAt ?? rows.map(r => r.observation.at).filter(valid).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? h.at, complete: Boolean(h.acquisitionComplete) && !unresolved, keys: [...new Set(rows.map(r => r.unit.key))] };
    })
  ].filter(r => valid(r.at)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const cohort = candidates[0];
  const cohortKeys = new Set(cohort?.keys);
  const imported = new Map<string, string | null>();
  const add = (key: string, at: string | null | undefined) => {
    if (!cohort || !cohortKeys.has(key)) return;
    const date = valid(at) && Date.parse(at) <= now && Date.parse(at) >= Date.parse(cohort.at) ? at : null;
    if (!imported.has(key) || (date && (!imported.get(key) || Date.parse(date) > Date.parse(imported.get(key)!)))) imported.set(key, date);
  };
  if (cohort) {
    const currentObservations = new Map(observations(cohort.id).map(row => [row.unit.key, row]));
    for (const { unit, observation } of currentObservations.values()) if (observation.crmId && observation.importVerified) add(unit.key, observation.importedAt);
    for (const run of work.applyByAcquisition.get(cohort.id)??[]) for (const [key, proof] of Object.entries(run.imports ?? {})) if (proof.crmId) add(key, proof.at);
  }
  const lastImportedAt = [...imported.values()].filter(valid).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  const observed = cohort?.keys.length ?? 0, total = cohort?.complete ? observed : null;
  const inventory = [...new Set([...(cohort?.keys ?? []), ...(!cohort?.complete ? units.map(unit => unit.key) : [])])];
  const sister = units.filter(unit => unit.observations.some(observation => observation.origin === "sister"));
  const sisterAcquiredAt = sister.flatMap(unit => unit.observations.filter(observation => observation.origin === "sister").map(observation => observation.at)).filter(valid).sort().at(-1) ?? null;
  return { acquisitionRunId: cohort?.id ?? null, acquiredAt: cohort?.at ?? null, complete: Boolean(cohort?.complete), observed, total, imported: imported.size, percent: total ? Math.round(imported.size / total * 100) : null, lastImportedAt, ...importAge(lastImportedAt, now), distribution: importDistribution(state, inventory, total, now, work), activities: importDistribution(state, inventory, total, now, work, true), sister: { acquired: sister.length, lastAcquiredAt: sisterAcquiredAt } };
}
