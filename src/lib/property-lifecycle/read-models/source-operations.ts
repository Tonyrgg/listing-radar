export type SourceOperation = {
  id: string;
  name: string;
  state: string;
  checkedAt: string | null;
  successAt: string | null;
  created: number | null;
  updated: number | null;
  reason: string | null;
  retryAt: string | null;
};

export type SourceCapacity = {
  bytes: number;
  pauseBytes: number;
  warningBytes: number;
  state: "ok" | "warning" | "paused";
};

const object = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

function sourceReason(value: unknown, state: string, health?: unknown) {
  const reasons = Array.isArray(value) ? value.filter((r): r is string => typeof r === "string") : [];
  if (state === "UNKNOWN" || state === "RUNNING") return null;
  if (state === "SUCCEEDED" || state === "OBSERVED" || state === "HEALTHY") return null;
  if (reasons.some(reason => /(?:^|\D)(403|401)(?:\D|$)|challenge|access.denied|blocked/i.test(reason))) return "Accesso limitato dalla fonte";
  if (reasons.some(reason => /(?:^|\D)429(?:\D|$)|rate.limit/i.test(reason))) return "Troppe richieste alla fonte";
  if (reasons.some(reason => /timeout|timed.out/i.test(reason))) return "Tempo di risposta superato";
  if (health === "STRUCTURE_CHANGED") return "Struttura della fonte cambiata";
  return state === "FAILED" ? "Lettura non riuscita" : "Lettura parziale. Alcuni dati restano da verificare";
}

export function sourceOperations(input: unknown) {
  const raw = object(input), bytes = count(raw.bytes), pauseBytes = count(raw.pauseBytes), warningBytes = count(raw.warningBytes);
  const capacity: SourceCapacity | null = bytes != null && pauseBytes != null && warningBytes != null && warningBytes < pauseBytes
    ? { bytes, pauseBytes, warningBytes, state: bytes >= pauseBytes ? "paused" : bytes >= warningBytes ? "warning" : "ok" }
    : null;
  const rows = (items: unknown): SourceOperation[] => Array.isArray(items) ? items.flatMap(item => {
    const row = object(item);
    if (typeof row.id !== "string" || typeof row.name !== "string" || typeof row.state !== "string") return [];
    const retryAt = date(row.retryAt);
    const paused = capacity?.state === "paused" && Boolean(retryAt);
    return [{
      id: row.id, name: row.name, state: paused ? "CAPACITY_PAUSED" : row.state,
      checkedAt: date(row.checkedAt), successAt: date(row.successAt), created: count(row.created), updated: count(row.updated),
      reason: paused ? "Raccolta rinviata per spazio su Supabase" : sourceReason(row.reasons, row.state, row.health),
      retryAt: paused ? retryAt : null,
    }];
  }) : [];
  return { capacity, agencies: rows(raw.agencies), external: rows(raw.external) };
}

export function privateSourceOperation(input: unknown) {
  const row = object(input), diagnostics = object(row.diagnostics), checkedAt = date(row.checked_at);
  const state = typeof row.state === "string" ? row.state : "UNKNOWN";
  return {
    source: row.source, state, checked_at: checkedAt,
    discovered_count: count(row.discovered_count), failed_count: count(row.failed_count),
    successAt: state === "OBSERVED" ? checkedAt : date(diagnostics.successAt),
    created: count(diagnostics.newPublications), updated: count(diagnostics.updatedPublications),
    reason: sourceReason(diagnostics.reasons ?? row.diagnostics, state),
  };
}
