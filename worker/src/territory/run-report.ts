import { pendingRunActivities, runActivitySummary } from "./activity-plan.js";
import { pendingUnitImport, queueStreet } from "./import-queue.js";
import { effectiveSource, type Run, type TerritoryState } from "./model.js";
import { sourceProblem } from "./quarantine.js";

export function recoverableRunKeys(state: TerritoryState, run: Run, canWrite: (key: string, source: NonNullable<Run["applySources"]>[string]) => boolean) {
  if (run.state === "running") return [];
  const index = state.runs.findIndex(candidate => candidate.id === run.id);
  const superseded = new Set(state.runs.slice(index + 1).filter(candidate => candidate.operation === "apply").flatMap(candidate => candidate.itemKeys));
  return run.itemKeys.filter(key => {
    const source = run.applySources?.[key], unit = state.units[key];
    if (!source || !unit || superseded.has(key) || run.imports?.[key] || run.dailyCovered?.[key]) return false;
    const checkpoint = state.checkpoints[source.sourcePropertyId];
    if (!checkpoint?.plan || checkpoint.stage === "completed") return false;
    const resumeAt = Date.parse(checkpoint.updatedAt);
    if (!Number.isFinite(resumeAt) || resumeAt < Date.parse(run.startedAt) || (run.endedAt && resumeAt > Date.parse(run.endedAt))) return false;
    const failure = checkpoint.lastError;
    if (failure && (!failure.retryable || failure.details.protectedRecord || ![
      "operator_pause", "transient_portal", "global_portal", "global_session", "cloud_unavailable", "verification_failed",
    ].includes(failure.kind))) return false;
    if (!failure && run.skipped?.[key]) return false;
    try {
      const recovery = pendingUnitImport(state, key);
      return recovery?.origin === run.origin && recovery.checkpoint.itemId === checkpoint.itemId
        && !sourceProblem(recovery.source) && canWrite(key, recovery.source)
        && Boolean(queueStreet(state, unit, recovery.streetId));
    } catch { return false; }
  });
}

export function runReportRows(state: TerritoryState, run: Run, recoverable: Set<string>) {
  const pending = new Map(pendingRunActivities(state, run).map(item => [item.key, item]));
  return run.itemKeys.map((key, index) => {
    const source = run.applySources?.[key];
    const address = source?.fullAddress ?? run.skipped?.[key]?.address ?? run.followUps?.[key]?.address
      ?? (state.units[key] ? effectiveSource(state.units[key]).fullAddress : key);
    const imported = run.imports?.[key];
    const issue = run.followUps?.[key] ?? run.skipped?.[key];
    const retry = recoverable.has(key);
    const next = retry ? "Riprendi dal passaggio conservato" : issue ? "Controlla l’esito prima di riprovare" : null;
    const needsVerification = pending.get(key);
    let status = "Da esaminare", reason: string | null = issue?.reason ?? null;
    if (imported) {
      const result = runActivitySummary(state, { ...run, imports: { [key]: imported }, dailyCovered: {} });
      status = result.created ? "Attività inserita e verificata" : result.recovered ? "Salvataggio recuperato e verificato"
        : result.coveredProperty ? "Attività già presente questo mese" : result.coveredClient ? "Cliente già coperto oggi"
          : result.disabled ? "Scheda verificata senza attività" : "Scheda conservata, prova attività assente";
    } else if (needsVerification) {
      status = "Salvataggio da verificare";
      reason ??= needsVerification.acknowledged ? "Il CRM ha confermato il salvataggio. Manca la rilettura." : "Invio registrato. Manca la conferma del CRM.";
    } else if (run.dailyCovered?.[key]) status = "Cliente già coperto oggi";
    else if (issue) status = "Accantonato";
    else if (retry) status = "Interrotto con checkpoint";
    else if (index < run.handled) status = "Esaminato, esito non conservato";
    return { key, sourceId: source?.sourcePropertyId ?? null, address, status, reason, next };
  });
}
