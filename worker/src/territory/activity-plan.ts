import type { ImportV2Checkpoint } from "../import-v2/model.js";
import type { Run, TerritoryState } from "./model.js";
import { unitKey } from "./model.js";
import { sameCrmRecordId } from "../core/crm-record-id.js";
import { isDeepStrictEqual } from "node:util";
import {activityPrimaryOwner,romeDay,validActivityCoverage,verifiedActivityFacts} from '../import-v2/activity-policy.js';
import { canonicalEmail, canonicalPhone, canonicalTaxCode } from "../import-v2/identity.js";

export function confirmedActivityWork(checkpoint:ImportV2Checkpoint):boolean{
 const e=checkpoint.activityEvidence,source=checkpoint.plan?.source;
 return Boolean(source?.activity.enabled&&checkpoint.crmPropertyId&&e?.operationId===checkpoint.itemId&&verifiedActivityFacts([checkpoint]).length
  &&(e.outcome==='covered'?validActivityCoverage(e,checkpoint.crmPropertyId):e.expectedStatus===source.activity.status&&sameCrmRecordId(e.propertyId,checkpoint.crmPropertyId)));
}

/** Only a verified CRM Task linked to the same exact tax code can settle another queue entry. */
export function dailyClientProof(state: Readonly<TerritoryState>, source: NonNullable<ImportV2Checkpoint["plan"]>["source"], at: Date) {
  if (!source.activity.enabled || !source.owners.length) return null;
  const owner = activityPrimaryOwner(source.owners);
  const taxCode = canonicalTaxCode(owner.taxCode);
  if (!/^[A-Z0-9]{16}$/.test(taxCode)) return null;
  const day = romeDay(at);
  for (const cp of Object.values(state.checkpoints)) {
    const person = cp.syncedPeople.find(p => p.taxCode === taxCode);
    if (!person || !confirmedActivityWork(cp)) continue;
    const recorded = cp.plan?.source.owners.find(candidate => canonicalTaxCode(candidate.taxCode) === taxCode);
    if (!recorded) continue;
    const knownPhones = new Set(recorded.contacts.phones.map(canonicalPhone));
    const knownEmails = new Set(recorded.contacts.emails.map(canonicalEmail));
    const newContact = owner.contacts.phones.map(canonicalPhone).filter(Boolean).some(value => !knownPhones.has(value))
      || owner.contacts.emails.map(canonicalEmail).filter(Boolean).some(value => !knownEmails.has(value));
    const newPersonalData = (["fullName", "birthDate", "birthPlace", "birthProvince"] as const)
      .some(field => owner[field]?.trim() && owner[field]?.trim().toUpperCase() !== recorded[field]?.trim().toUpperCase());
    if (newContact || newPersonalData) continue;
    const fact = verifiedActivityFacts([cp])[0];
    if (fact?.createdAt === day && sameCrmRecordId(fact.clientId, person.crmPersonId))
      return { activityId: fact.id, clientId: person.crmPersonId, activityDay: day };
  }
  return null;
}

/** Called inside the completion transaction, before any journal/queue success. */
export function freezeRunImport(run: Run, checkpoint: ImportV2Checkpoint,activityOnly=false) {
  const source = checkpoint.plan?.source;
  if (!source || (activityOnly?!confirmedActivityWork(checkpoint):checkpoint.stage !== "completed" || Boolean(checkpoint.lastError)) || !checkpoint.crmPropertyId
    || !checkpoint.itemId || checkpoint.propertyId !== source.sourcePropertyId
    || !Number.isFinite(Date.parse(checkpoint.updatedAt))) throw new Error("Prova di completamento V2 incoerente");
  const key = unitKey(source), frozen = run.applySources?.[key];
  if (!frozen || frozen.sourcePropertyId !== source.sourcePropertyId
    || !isDeepStrictEqual(frozen.activity, source.activity)
    || (checkpoint.propertyResolution?.propertyId && !sameCrmRecordId(checkpoint.propertyResolution.propertyId, checkpoint.crmPropertyId))) {
    throw new Error("Prova di import non coerente con il piano della run");
  }
  // A historical import is deliberately not upgraded, even during replay.
  (run.imports ??= {})[key] ??= structuredClone({ at: checkpoint.updatedAt, crmId: checkpoint.crmPropertyId,
    proof: { version: 1 as const, itemId: checkpoint.itemId, sourcePropertyId: checkpoint.propertyId,
      crmId: checkpoint.crmPropertyId, at: checkpoint.updatedAt, activity: source.activity, evidence: checkpoint.activityEvidence ?? null } });
}

/** Choosing an activity can upgrade a formerly disabled plan without changing
 * a single person/property write. An uncertain submitted activity stays frozen. */
export function canEnableQueuedActivity(checkpoint: ImportV2Checkpoint): boolean {
  return checkpoint.stage !== "completed" && checkpoint.plan?.source.activity.enabled === false
    && !checkpoint.activityWrite?.submittedAt
    && (!checkpoint.activityEvidence || checkpoint.activityEvidence.outcome === "disabled");
}

export function runActivitySummary(_state: TerritoryState, run: Run) {
  const summary = { created: 0, recovered: 0, coveredProperty:0,coveredClient:Object.keys(run.dailyCovered ?? {}).length,disabled: 0, unconfirmed: 0 };
  for (const [key, imported] of Object.entries(run.imports ?? {})) {
    const source = run.applySources?.[key];
    const proof = imported.proof, evidence = proof?.evidence;
    if (!source || !proof || proof.version !== 1 || !proof.itemId || proof.sourcePropertyId !== source.sourcePropertyId
      || !sameCrmRecordId(proof.crmId, imported.crmId) || proof.at !== imported.at || !Number.isFinite(Date.parse(proof.at))
      || !isDeepStrictEqual(proof.activity, source.activity)) { summary.unconfirmed++; continue; }
    if (!proof.activity.enabled && evidence?.outcome === "disabled") { summary.disabled++; continue; }
    if(proof.activity.enabled&&evidence?.outcome==='covered'){
      if(evidence.operationId!==proof.itemId||!validActivityCoverage(evidence,imported.crmId))summary.unconfirmed++;
      else if(evidence.coverage!.kind==='property_month')summary.coveredProperty++;
      else summary.coveredClient++;
      continue;
    }
    if (!proof.activity.enabled || !evidence || !["created", "existing"].includes(evidence.outcome)
      || !evidence.activityId || evidence.operationId !== proof.itemId
      || evidence.descriptionVerified !== true || evidence.statusVerified !== true
      || evidence.expectedStatus !== proof.activity.status) summary.unconfirmed++;
    else if (evidence.outcome === "created") summary.created++;
    else summary.recovered++;
  }
  return summary;
}

/** A save receipt is not a failed import and not yet a verified activity.
 * Keep it distinct without upgrading old runs to an unproven success. */
export function pendingRunActivities(state:TerritoryState,run:Run){
 return Object.entries(run.applySources??{}).flatMap(([key,source])=>{
  if(run.imports?.[key]||!source.activity.enabled)return [];
  const cp=state.checkpoints[source.sourcePropertyId],write=cp?.activityWrite;
  if(!cp?.plan||!write?.submittedAt||!isDeepStrictEqual(cp.plan.source.activity,source.activity))return [];
  const time=Date.parse(write.submittedAt),start=Date.parse(run.startedAt),end=run.endedAt?Date.parse(run.endedAt):Infinity;
  if(!Number.isFinite(time)||time<start||time>end)return [];
  return [{key,address:source.fullAddress,acknowledged:Boolean(write.saveAcknowledgedAt&&write.savedActivityId),savedActivityId:write.savedActivityId??null}];
 });
}
