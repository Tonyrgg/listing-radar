import { openSisterAddressSearch } from "./sister-navigation.js";
import type { Locator, Page } from "playwright";

import { PlaywrightSisterAdapter } from "../adapters/sister/index.js";
import { sisterSelectors } from "../adapters/sister/selectors.js";
import { WorkerError } from "../core/errors.js";
import {
  decideStreetProperty,
  isStrategicNetworkCategory,
  normalizeStreetPropertyFilters,
  type StreetPropertyFilters,
} from "../core/network-exploration.js";
import { buildCadastralKey, selectSisterAddressForStreet } from "../core/normalize.js";
import type { CadastralOwner, CadastralProperty } from "../types.js";
import type { RetryTelemetry } from "../core/retry-telemetry.js";
import {
  exactStreetVariants,
  matchingStreetVariants,
  sisterStreetKeywords,
  normalizeSisterStreet,
  shouldStopStreetRun,
  splitSisterStreetInput,
  updateVerifiedEmptyCounters,
  type SisterStreetVariant,
} from "../core/street-scan.js";

export type StreetQueryOutcome = "empty" | "found" | "failed" | "paused";

export type SisterStreetQueryResult = {
  /** Complete property table, before operational filters and owner expansion. */
  inventoryProperties?: Array<Pick<CadastralProperty, "municipality" | "sheet" | "parcel" | "subaltern" | "address" | "category">>;
  civicNumber: number | null;
  variantKey: string;
  variantSourceId: string;
  outcome: StreetQueryOutcome;
  rawRecords: number;
  acceptedProperties: number;
  propertyKeys: string[];
  /** Immobili trovati aprendo il portafoglio dei proprietari della via. */
  expandedPropertyKeys?: string[];
  expandedOwnerKeys?: string[];
  filteredPropertyKeys?: string[];
  filterSkips?: Partial<Record<"non_strategic_category" | "floor_out_of_range" | "civic_out_of_range", number>>;
  ownersRead: number;
  skippedPropertyRows: number;
  warnings: string[];
  elapsedMs: number;
  /**
   * Registro atomico delle righe mostrate da SISTER. Viene scritto dopo ogni
   * riga, non soltanto quando termina l'intera variante: e' la fonte certa
   * per contatori, pausa e ripresa.
   */
  recordLedger?: SisterAcquisitionRecord[];
  cursor?: SisterAcquisitionCursor | null;
};

export type SisterAcquisitionRecord = {
  index: number;
  key: string;
  label: string;
  ownerNames: string[];
  status: "completed" | "completed_with_anomalies" | "skipped";
  anomaly: string | null;
  completedAt: string;
};

export type SisterAcquisitionCursor = {
  position: number;
  total: number;
  key: string;
  label: string;
  ownerNames: string[];
};

export type SisterStreetRunProgress = {
  phase: "preparing" | "loading-results" | "parsing-properties" | "reading-owners" | "returning";
  variantIndex: number;
  variantTotal: number;
  variantSourceId: string | null;
  current: number;
  total: number;
  address: string | null;
};

type StreetSearch = { searchText: string; resultName: string };

export type SisterStreetRunCheckpoint = {
  version: 3 | 4;
  strategy: "bulk_exact_variants" | "civic_fallback";
  mode: "dry_run" | "live";
  importJobId: string | null;
  requestedStreet: string;
  municipality: "BITONTO";
  filters?: StreetPropertyFilters;
  /** Scelte immutabili della singola acquisizione. Assente nei checkpoint storici. */
  runSettings?: {
    engine: "lavorazione" | "rifinitura" | "portoni";
    lockedAt: string;
    expandAllOwners: boolean;
    /** Se attivo insieme allo sviluppo, apre il portafoglio di ogni comproprietario della riga. */
    expandCoOwners?: boolean;
    acquireOwners: boolean;
    /** Se true la raccolta si ferma nel registro prima dell'import Cloud. */
    keepAcquisition?: boolean;
    /** Nome facoltativo della via da scrivere nel Cloud per le lavorazioni ordinarie. */
    importStreet?: string | null;
    filters: StreetPropertyFilters;
    /** Dizione usata esclusivamente nel filtro Indirizzo del Cloud. */
    refinementCloudStreet?: string | null;
    /** @deprecated Dizione Cloud dei checkpoint precedenti alla 0.33.43. */
    refinementSecondaryStreet?: string | null;
    sisterSearchText?: string | null;
    sisterResultName?: string | null;
    sisterAdditionalSearches?: StreetSearch[];
  };
  status: "running" | "paused" | "completed" | "failed";
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  nextCivicNumber: number;
  currentVariantIndex: number;
  emptyWindow: number;
  consecutiveEmptyByVariant: Record<string, number>;
  variants: SisterStreetVariant[];
  results: SisterStreetQueryResult[];
  totalRawRecords: number;
  totalAcceptedOccurrences: number;
  totalAcceptedProperties: number;
  uniquePropertyKeys: string[];
  totalOwnersRead: number;
  totalSkippedPropertyRows: number;
  lastError: string | null;
  inferredLastUsefulCivic: number | null;
};

/** Recover counters erased by older failed-query payloads, using saved row evidence. */
export function restoreStreetAcquisitionEvidence(checkpoint: SisterStreetRunCheckpoint): SisterStreetRunCheckpoint {
  const results = checkpoint.results.map(result => {
    if (result.rawRecords || !result.recordLedger?.length) return result;
    const records = result.recordLedger;
    const propertyKeys = [...new Set([...result.propertyKeys, ...records.filter(record => record.status === "completed").map(record => record.key)])];
    return {
      ...result,
      rawRecords: Math.max(result.cursor?.total ?? 0, ...records.map(record => record.index)),
      propertyKeys,
      acceptedProperties: new Set([...propertyKeys, ...(result.expandedPropertyKeys ?? [])]).size,
      ownersRead: Math.max(result.ownersRead, records.reduce((sum, record) => sum + record.ownerNames.length, 0)),
      skippedPropertyRows: Math.max(result.skippedPropertyRows, records.filter(record => record.status !== "completed").length),
    };
  });
  const uniquePropertyKeys = [...new Set(results.flatMap(result => [...result.propertyKeys, ...(result.expandedPropertyKeys ?? [])]))];
  return { ...checkpoint, results, uniquePropertyKeys, totalRawRecords: results.reduce((sum, result) => sum + result.rawRecords, 0), totalAcceptedOccurrences: results.reduce((sum, result) => sum + result.acceptedProperties, 0), totalAcceptedProperties: uniquePropertyKeys.length, totalOwnersRead: results.reduce((sum, result) => sum + result.ownersRead, 0), totalSkippedPropertyRows: results.reduce((sum, result) => sum + result.skippedPropertyRows, 0) };
}

export function hasRetryableAcquisitionRecords(checkpoint: SisterStreetRunCheckpoint | null | undefined): boolean {
  return Array.isArray(checkpoint?.results) && checkpoint.results.some((result) =>
    Array.isArray(result?.recordLedger) && result.recordLedger.some((record) => record.status === "completed_with_anomalies"),
  );
}

/** The portal traversal finished; individual row anomalies remain reviewable. */
export function hasFinishedStreetTraversal(checkpoint: SisterStreetRunCheckpoint | null | undefined): boolean {
  return checkpoint?.status === "completed"
    && !checkpoint.lastError
    && Array.isArray(checkpoint.results) && checkpoint.results.length > 0
    && checkpoint.results.every(result => result && ["found", "empty"].includes(result.outcome));
}

export function streetAcquisitionAnomalyCount(checkpoint: SisterStreetRunCheckpoint | null | undefined): number {
  return checkpoint?.results?.reduce((count,result) => count + (result.recordLedger?.filter(row => row.status === "completed_with_anomalies").length ?? 0),0) ?? 0;
}

/** Strict evidence remains available for callers requiring every owner row. */
export function isCompleteStreetAcquisition(checkpoint: SisterStreetRunCheckpoint): boolean {
  return hasFinishedStreetTraversal(checkpoint) && !hasRetryableAcquisitionRecords(checkpoint);
}

/**
 * Preferisce il checkpoint con il diario atomico piu' completo.
 *
 * Il Cloud puo' aver ricevuto l'ultimo aggiornamento prima della scrittura
 * locale (per esempio durante un'interruzione di rete). Il file locale e il
 * record Cloud descrivono la stessa run tramite importJobId: non dobbiamo
 * mostrare una sola riga quando sul computer ne sono gia' state conservate 34.
 */
export function selectRicherStreetCheckpoint(
  cloud: SisterStreetRunCheckpoint | null | undefined,
  local: SisterStreetRunCheckpoint | null | undefined,
): SisterStreetRunCheckpoint | undefined {
  if (!cloud) return local ?? undefined;
  if (!local) return cloud;
  if (!cloud.importJobId || cloud.importJobId !== local.importJobId) return cloud;
  const score = (checkpoint: SisterStreetRunCheckpoint) => {
    const records = checkpoint.results.reduce((sum, result) => sum + (result.recordLedger?.length ?? 0), 0);
    const cursors = checkpoint.results.filter((result) => result.cursor).length;
    return records * 1_000_000
      + checkpoint.totalRawRecords * 10_000
      + checkpoint.totalAcceptedProperties * 100
      + checkpoint.totalOwnersRead
      + cursors;
  };
  if (score(local) !== score(cloud)) return score(local) > score(cloud) ? local : cloud;
  return Date.parse(local.updatedAt) > Date.parse(cloud.updatedAt) ? local : cloud;
}

/**
 * Riapre soltanto le righe anomale di un'acquisizione gia' percorsa.
 * I record validi e quelli esclusi intenzionalmente dai filtri restano
 * terminali; in questo modo la ripresa e' idempotente e non riparte da zero.
 */
export function prepareStreetAcquisitionRetry(
  checkpoint: SisterStreetRunCheckpoint,
): SisterStreetRunCheckpoint {
  const firstRetryVariant = checkpoint.results.findIndex((result) =>
    result.recordLedger?.some((record) => record.status === "completed_with_anomalies"),
  );
  if (firstRetryVariant < 0) return checkpoint;

  const results = checkpoint.results.map((result) => {
    const records = result.recordLedger ?? [];
    const retryable = records.filter((record) => record.status === "completed_with_anomalies");
    if (!retryable.length) return result;
    const retained = records.filter((record) => record.status !== "completed_with_anomalies");
    const first = [...retryable].sort((left, right) => left.index - right.index)[0]!;
    return {
      ...result,
      outcome: "paused" as const,
      ownersRead: retained
        .filter((record) => record.status === "completed")
        .reduce((sum, record) => sum + record.ownerNames.length, 0),
      skippedPropertyRows: retained.filter((record) => record.status === "skipped").length,
      warnings: result.warnings.filter((warning) => !/^Riga\s+.*\signorata:/i.test(warning)),
      recordLedger: retained,
      cursor: {
        position: first.index,
        total: result.rawRecords,
        key: first.key,
        label: first.label,
        ownerNames: first.ownerNames,
      },
    };
  });
  const now = new Date().toISOString();
  const ownersRead = results.reduce((sum, result) => sum + result.ownersRead, 0);
  const skippedRows = results.reduce((sum, result) => sum + result.skippedPropertyRows, 0);
  return {
    ...checkpoint,
    status: "paused",
    completedAt: null,
    updatedAt: now,
    currentVariantIndex: firstRetryVariant,
    results,
    totalOwnersRead: ownersRead,
    totalSkippedPropertyRows: skippedRows,
    lastError: "Riprovo soltanto le righe SISTER concluse con anomalie; righe valide ed esclusioni restano conservate.",
  };
}

/**
 * Trasforma una singola anomalia SISTER in una esclusione esplicita.
 * Il record resta nel diario, con la causa originale, ma non impedisce piu'
 * l'import degli immobili completi gia' conservati.
 */
export function skipStreetAcquisitionRecord(
  checkpoint: SisterStreetRunCheckpoint,
  recordKey: string,
): SisterStreetRunCheckpoint {
  let changed = false;
  const results = checkpoint.results.map((result) => {
    const recordLedger = result.recordLedger?.map((record) => {
      if (record.key !== recordKey || record.status !== "completed_with_anomalies") return record;
      changed = true;
      return {
        ...record,
        status: "skipped" as const,
        anomaly: `Esclusa manualmente: ${record.anomaly ?? "anomalia SISTER non risolta"}`,
        completedAt: new Date().toISOString(),
      };
    });
    return recordLedger ? {
      ...result,
      recordLedger,
      skippedPropertyRows: recordLedger.filter((record) => record.status === "skipped").length,
    } : result;
  });
  if (!changed) throw new Error("La riga SISTER non e' piu' disponibile tra le anomalie da saltare");
  const now = new Date().toISOString();
  return {
    ...checkpoint,
    results,
    updatedAt: now,
    totalSkippedPropertyRows: results.reduce((sum, result) => sum + result.skippedPropertyRows, 0),
    lastError: hasRetryableAcquisitionRecords({ ...checkpoint, results })
      ? "Restano anomalie SISTER da correggere o escludere. Gli immobili completi possono comunque essere importati."
      : null,
  };
}

type StreetRunOptions = {
  emptyWindow?: number;
  startCivic?: number;
  maximumCivic?: number;
  maxQueryAttempts?: number;
  acquireOwners?: boolean;
  includeAllOwners?: boolean;
  expandAllOwners?: boolean;
  expandCoOwners?: boolean;
  prepareSearchAutomatically?: boolean;
  sisterSearchText?: string | null;
  sisterResultName?: string | null;
  sisterAdditionalSearches?: StreetSearch[];
  strategy?: "bulk_exact_variants" | "civic_fallback";
  mode?: "dry_run" | "live";
  importJobId?: string | null;
  filters?: Partial<StreetPropertyFilters>;
  engine?: "lavorazione" | "rifinitura" | "portoni";
  importStreet?: string | null;
  refinementCloudStreet?: string | null;
  keepAcquisition?: boolean;
  /** @deprecated Compatibilita con i checkpoint storici. */
  refinementSecondaryStreet?: string | null;
  onPropertyAcquired?: (
    variant: SisterStreetVariant,
    property: CadastralProperty,
    owners: CadastralOwner[],
  ) => void | Promise<void>;
  onOwnerPropertiesAcquired?: (
    variant: SisterStreetVariant,
    sourceProperty: CadastralProperty,
    owner: CadastralOwner,
    properties: CadastralProperty[],
  ) => void | Promise<void>;
  /** V2 reads every owner on a portfolio property, without recursive expansion. */
  onExpandedPropertyAcquired?: (property: CadastralProperty, owners: CadastralOwner[], error?: string) => void | Promise<void>;
  reuseProperty?: (property: CadastralProperty, portfolio: boolean) => boolean | Promise<boolean>;
  onProgress?: (progress: SisterStreetRunProgress) => void | Promise<void>;
  isCancelled?: () => boolean;
  onCheckpoint?: (checkpoint: SisterStreetRunCheckpoint) => void | Promise<void>;
  onRetryTelemetry?: (telemetry: RetryTelemetry) => void | Promise<void>;
};

type PartialResultPublisher = (result: SisterStreetQueryResult) => void | Promise<void>;

const SEARCH_FORM = 'form[name="ricercaIndForm"]';
const ADDRESS_FORM = 'form[name="SceltaIndirizzoForm"]';
const ADDRESS_SELECT = `${ADDRESS_FORM} select[name="indirizzoSel"]`;
const RESULTS_ROWS = 'form[name="SceltaVisuraImmSoggForm"] input[name="visImmSel"]';
const NO_MATCH_PATTERN = /nessuna corrispondenza trovata/i;

async function clickAndWait(page: Page, locator: Locator, description: string) {
  if (await locator.count() !== 1) {
    throw new WorkerError(`Comando SISTER non univoco durante ${description}`, "portal_error", {
      portal: "SISTER", action: "street-run-navigation", description, count: await locator.count(),
    }, true);
  }
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => null),
    locator.click(),
  ]);
}

async function readOptions(select: Locator): Promise<Array<{ text: string; value: string }>> {
  return select.locator("option").evaluateAll((options) => options.map((option) => ({
    text: (option.textContent ?? "").replace(/\s+/g, " ").trim(),
    value: (option as HTMLOptionElement).value,
  })));
}

export class SisterStreetRun {
  private readonly adapter: PlaywrightSisterAdapter;
  private readonly emptyWindow: number;
  private readonly startCivic: number;
  private readonly maximumCivic: number;
  private readonly maxQueryAttempts: number;
  private readonly acquireOwners: boolean;
  private readonly expandAllOwners: boolean;
  private readonly expandCoOwners: boolean;
  private readonly expandedOwnerKeys = new Set<string>();
  private readonly prepareSearchAutomatically: boolean;
  private readonly strategy: "bulk_exact_variants" | "civic_fallback";
  private readonly mode: "dry_run" | "live";
  private readonly filters: StreetPropertyFilters;
  private readonly engine: "lavorazione" | "rifinitura" | "portoni";
  private sisterSearchText = "";
  private sisterResultName = "";
  private lockedAddressLabel: string | undefined;

  constructor(private readonly page: Page, private readonly options: StreetRunOptions = {}) {
    this.adapter = new PlaywrightSisterAdapter(page, sisterSelectors, {
      ignoreOwnerNoMatch: true,
      includeAllOwners: options.includeAllOwners === true,
      isCancelled: options.isCancelled,
    });
    this.emptyWindow = options.emptyWindow ?? 50;
    this.startCivic = options.startCivic ?? 1;
    this.maximumCivic = options.maximumCivic ?? 5_000;
    this.maxQueryAttempts = options.maxQueryAttempts ?? 3;
    this.acquireOwners = options.acquireOwners !== false;
    this.expandAllOwners = options.expandAllOwners === true;
    this.expandCoOwners = options.expandCoOwners === true;
    this.prepareSearchAutomatically = options.prepareSearchAutomatically === true;
    this.strategy = options.strategy ?? "bulk_exact_variants";
    this.mode = options.mode ?? "dry_run";
    this.filters = normalizeStreetPropertyFilters(options.filters);
    this.engine = options.engine ?? "lavorazione";
  }

  async run(requestedStreet: string, resume?: SisterStreetRunCheckpoint): Promise<SisterStreetRunCheckpoint> {
    if (resume) resume = restoreStreetAcquisitionEvidence(resume);
    // Resume with the original search, even if the dossier was edited later.
    this.sisterSearchText = (resume ? resume.runSettings?.sisterSearchText : this.options.sisterSearchText)?.trim() ?? "";
    this.sisterResultName = (resume ? resume.runSettings?.sisterResultName : this.options.sisterResultName)?.trim() ?? "";
    if (resume && normalizeSisterStreet(resume.requestedStreet) !== normalizeSisterStreet(requestedStreet)) throw new Error("Il checkpoint appartiene a una via diversa");
    const additionalSearches = (resume ? resume.runSettings?.sisterAdditionalSearches : this.options.sisterAdditionalSearches) ?? [];
    this.lockedAddressLabel = resume?.variants?.[0]?.text;
    await this.options.onProgress?.({
      phase: "preparing", variantIndex: 0, variantTotal: 0, variantSourceId: null,
      current: 0, total: 0, address: null,
    });
    const variants = this.prepareSearchAutomatically
      ? additionalSearches.length
        ? resume?.variants?.length ? resume.variants : await this.prepareMultipleStreets(requestedStreet, additionalSearches)
        : await this.prepareStreetOrReuseOpenList(requestedStreet)
      : await this.readPreparedAddressList(requestedStreet, Boolean(resume));
    this.lockedAddressLabel = variants[0]?.text;
    const normalizedRequestedStreet = normalizeSisterStreet(requestedStreet);
    if (resume && normalizeSisterStreet(resume.requestedStreet) !== normalizedRequestedStreet) {
      throw new Error("Il checkpoint appartiene a una via diversa");
    }
    const now = new Date().toISOString();
    const compatibleResume = resume && [3, 4].includes(resume.version) && resume.strategy === this.strategy && resume.mode === this.mode ? resume : undefined;
    this.expandedOwnerKeys.clear();
    for (const key of compatibleResume?.results.flatMap((result) => result.expandedOwnerKeys ?? []) ?? []) {
      this.expandedOwnerKeys.add(key);
    }
    let checkpoint: SisterStreetRunCheckpoint = compatibleResume
      ? {
          ...compatibleResume,
          status: "running",
          updatedAt: now,
          completedAt: null,
          variants,
          filters: this.filters,
          runSettings: compatibleResume.runSettings ?? {
            engine: this.engine,
            lockedAt: compatibleResume.startedAt,
            expandAllOwners: this.expandAllOwners,
            expandCoOwners: this.expandCoOwners,
            acquireOwners: this.acquireOwners,
            keepAcquisition: this.options.keepAcquisition === true,
            filters: this.filters,
            sisterSearchText: this.sisterSearchText || null,
            sisterResultName: this.sisterResultName || null,
            ...(additionalSearches.length ? { sisterAdditionalSearches: additionalSearches } : {}),
          },
          consecutiveEmptyByVariant: Object.fromEntries(variants.map((variant) => [
            variant.key,
            compatibleResume.consecutiveEmptyByVariant[variant.key] ?? 0,
          ])),
          lastError: null,
        }
      : {
          version: 4,
          strategy: this.strategy,
          mode: this.mode,
          importJobId: this.options.importJobId ?? null,
          requestedStreet: normalizedRequestedStreet,
          municipality: "BITONTO",
          filters: this.filters,
          runSettings: {
            engine: this.engine,
            lockedAt: now,
            expandAllOwners: this.expandAllOwners,
            expandCoOwners: this.expandCoOwners,
            acquireOwners: this.acquireOwners,
            keepAcquisition: this.options.keepAcquisition === true,
            filters: this.filters,
            sisterSearchText: this.sisterSearchText || null,
            sisterResultName: this.sisterResultName || null,
            ...(additionalSearches.length ? { sisterAdditionalSearches: additionalSearches } : {}),
            importStreet: this.options.importStreet?.replace(/\s+/g, " ").trim() || null,
            refinementCloudStreet: this.options.refinementCloudStreet?.replace(/\s+/g, " ").trim()
              || this.options.refinementSecondaryStreet?.replace(/\s+/g, " ").trim()
              || null,
          },
          status: "running",
          startedAt: now,
          updatedAt: now,
          completedAt: null,
          nextCivicNumber: this.startCivic,
          currentVariantIndex: 0,
          emptyWindow: this.emptyWindow,
          consecutiveEmptyByVariant: Object.fromEntries(variants.map((variant) => [variant.key, 0])),
          variants,
          results: [],
          totalRawRecords: 0,
          totalAcceptedOccurrences: 0,
          totalAcceptedProperties: 0,
          uniquePropertyKeys: [],
          totalOwnersRead: 0,
          totalSkippedPropertyRows: 0,
          lastError: null,
          inferredLastUsefulCivic: null,
        };
    await this.publish(checkpoint);

    try {
      if (checkpoint.strategy === "bulk_exact_variants") {
        while (checkpoint.currentVariantIndex < variants.length) {
          if (this.options.isCancelled?.()) {
            checkpoint = { ...checkpoint, status: "paused", updatedAt: new Date().toISOString() };
            await this.publish(checkpoint);
            return checkpoint;
          }
          const variant = variants[checkpoint.currentVariantIndex];
          if (!variant) break;
          const previousPartial = checkpoint.results.find((entry) =>
            entry.variantKey === variant.key && entry.civicNumber == null && ["paused", "failed"].includes(entry.outcome));
          const publishPartial: PartialResultPublisher = async (partial) => {
            checkpoint = this.withQueryResult(checkpoint, partial, false);
            await this.publish(checkpoint);
          };
          const result = await this.queryWithParachute(
            variant,
            null,
            normalizedRequestedStreet,
            checkpoint.currentVariantIndex,
            variants.length,
            previousPartial,
            publishPartial,
          );
          checkpoint = this.withQueryResult(checkpoint, result, !["failed", "paused"].includes(result.outcome));
          await this.publish(checkpoint);
          if (result.outcome === "paused") {
            checkpoint = { ...checkpoint, status: "paused", updatedAt: new Date().toISOString() };
            await this.publish(checkpoint);
            return checkpoint;
          }
          if (result.outcome === "failed") {
            checkpoint = { ...checkpoint, status: "paused", updatedAt: new Date().toISOString() };
            await this.publish(checkpoint);
            return checkpoint;
          }
        }
        const completedAt = new Date().toISOString();
        checkpoint = {
          ...checkpoint,
          status: "completed",
          updatedAt: completedAt,
          completedAt,
          inferredLastUsefulCivic: null,
          lastError: checkpoint.results.some((result) => result.outcome === "failed")
            ? "Una o più varianti esatte non sono state verificate dopo i tentativi automatici."
            : null,
        };
        await this.publish(checkpoint);
        return checkpoint;
      }

      while (!shouldStopStreetRun(
        variants,
        checkpoint.consecutiveEmptyByVariant,
        checkpoint.emptyWindow,
        checkpoint.currentVariantIndex,
      )) {
        if (this.options.isCancelled?.()) {
          checkpoint = { ...checkpoint, status: "paused", updatedAt: new Date().toISOString() };
          await this.publish(checkpoint);
          return checkpoint;
        }
        if (checkpoint.nextCivicNumber > this.maximumCivic) {
          throw new WorkerError(
            `Limite di sicurezza di ${this.maximumCivic} civici raggiunto senza dimostrare la fine della via`,
            "needs_review",
            { portal: "SISTER", action: "street-run-safety-cap", civicNumber: checkpoint.nextCivicNumber },
            true,
          );
        }

        const variantIndex = checkpoint.currentVariantIndex;
        const variant = variants[variantIndex];
        if (!variant) throw new Error("Cursore variante non valido");
        const previousPartial = checkpoint.results.find((entry) =>
          entry.variantKey === variant.key
          && entry.civicNumber === checkpoint.nextCivicNumber
          && ["paused", "failed"].includes(entry.outcome));
        const publishPartial: PartialResultPublisher = async (partial) => {
          checkpoint = this.withQueryResult(checkpoint, partial, false);
          await this.publish(checkpoint);
        };
        const result = await this.queryWithParachute(
          variant,
          checkpoint.nextCivicNumber,
          normalizedRequestedStreet,
          variantIndex,
          variants.length,
          previousPartial,
          publishPartial,
        );
        if (result.outcome === "paused") {
          checkpoint = {
            ...this.withQueryResult(checkpoint, result, false),
            status: "paused",
            updatedAt: new Date().toISOString(),
          };
          await this.publish(checkpoint);
          return checkpoint;
        }
        const counters = updateVerifiedEmptyCounters(
          checkpoint.consecutiveEmptyByVariant,
          variant.key,
          result.outcome,
        );
        const nextVariantIndex = variantIndex + 1;
        const completedCivic = nextVariantIndex >= variants.length;
        const merged = this.withQueryResult(checkpoint, result, false);
        checkpoint = {
          ...merged,
          updatedAt: new Date().toISOString(),
          nextCivicNumber: completedCivic ? checkpoint.nextCivicNumber + 1 : checkpoint.nextCivicNumber,
          currentVariantIndex: completedCivic ? 0 : nextVariantIndex,
          consecutiveEmptyByVariant: counters,
          lastError: result.outcome === "failed" ? result.warnings.join("; ") : null,
        };
        await this.publish(checkpoint);
      }

      const completedAt = new Date().toISOString();
      checkpoint = {
        ...checkpoint,
        status: "completed",
        updatedAt: completedAt,
        completedAt,
        inferredLastUsefulCivic: Math.max(this.startCivic - 1, checkpoint.nextCivicNumber - 1 - checkpoint.emptyWindow),
        lastError: null,
      };
      await this.publish(checkpoint);
      return checkpoint;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      checkpoint = {
        ...checkpoint,
        status: error instanceof WorkerError && ["session_expired", "needs_review"].includes(error.status)
          ? "paused"
          : "failed",
        updatedAt: new Date().toISOString(),
        lastError: message,
      };
      await this.publish(checkpoint);
      throw error;
    }
  }

  private withQueryResult(
    checkpoint: SisterStreetRunCheckpoint,
    incoming: SisterStreetQueryResult,
    advanceVariant: boolean,
  ): SisterStreetRunCheckpoint {
    const prior = checkpoint.results.find((entry) => (
      entry.variantKey === incoming.variantKey && entry.civicNumber === incoming.civicNumber
    ));
    const result: SisterStreetQueryResult = {
      ...(incoming.outcome === "failed" && prior ? prior : {}),
      ...incoming,
      // A failed request has no new acquisition evidence. Keep everything
      // already read, rather than replacing persisted counters with zero.
      ...(incoming.outcome === "failed" && prior ? {
        rawRecords: prior.rawRecords || prior.cursor?.total || 0,
        acceptedProperties: prior.acceptedProperties,
        propertyKeys: prior.propertyKeys,
        expandedPropertyKeys: prior.expandedPropertyKeys,
        expandedOwnerKeys: prior.expandedOwnerKeys,
        filteredPropertyKeys: prior.filteredPropertyKeys,
        filterSkips: prior.filterSkips,
        ownersRead: prior.ownersRead,
        skippedPropertyRows: prior.skippedPropertyRows,
      } : {}),
      recordLedger: incoming.recordLedger ?? prior?.recordLedger,
      inventoryProperties: incoming.inventoryProperties ?? prior?.inventoryProperties,
      cursor: incoming.cursor === undefined ? prior?.cursor : incoming.cursor,
    };
    const results = [
      ...checkpoint.results.filter((entry) => !(
        entry.variantKey === result.variantKey && entry.civicNumber === result.civicNumber
      )),
      result,
    ];
    const uniquePropertyKeys = [...new Set(results.flatMap((entry) => [
      ...entry.propertyKeys,
      ...(entry.expandedPropertyKeys ?? []),
    ]))];
    return {
      ...checkpoint,
      version: 4,
      updatedAt: new Date().toISOString(),
      currentVariantIndex: advanceVariant ? checkpoint.currentVariantIndex + 1 : checkpoint.currentVariantIndex,
      results,
      totalRawRecords: results.reduce((sum, entry) => sum + entry.rawRecords, 0),
      totalAcceptedOccurrences: results.reduce((sum, entry) => sum + entry.acceptedProperties, 0),
      totalAcceptedProperties: uniquePropertyKeys.length,
      uniquePropertyKeys,
      totalOwnersRead: results.reduce((sum, entry) => sum + entry.ownersRead, 0),
      totalSkippedPropertyRows: results.reduce((sum, entry) => sum + entry.skippedPropertyRows, 0),
      lastError: result.outcome === "failed" ? result.warnings.join("; ") : null,
    };
  }

  private async publish(checkpoint: SisterStreetRunCheckpoint) {
    await this.options.onCheckpoint?.(structuredClone(checkpoint));
  }

  private async assertSession() {
    const url = this.page.url();
    const title = await this.page.title().catch(() => "");
    const password = await this.page.locator('input[type="password"]').count().catch(() => 0);
    if (/\/lock\.html(?:[?#]|$)/i.test(url)) {
      throw new WorkerError(
        "SISTER ha bloccato una seconda scheda concorrente. Lascia aperta una sola scheda SISTER e premi Riprendi.",
        "needs_review",
        { portal: "SISTER", action: "concurrent-session-lock" },
        true,
      );
    }
    if (/sessione[_-]?scaduta|login|accesso/i.test(url) || /sessione\s+scaduta/i.test(title) || password) {
      throw new WorkerError(
        "La sessione SISTER non è più attiva. Il cursore della via è stato salvato: accedi di nuovo e riprendi.",
        "session_expired",
        { portal: "SISTER", action: "street-run-session" },
        true,
      );
    }
  }

  /**
   * L'Elenco indirizzi già aperto sulla via giusta vale quanto una ricerca.
   *
   * Chi prepara SISTER a mano non deve vedersi rifare tutto da capo: se la
   * pagina aperta contiene già la via esatta richiesta, si riparte da lì. In
   * ogni altro caso — pagina qualunque, via diversa, elenco perso per strada —
   * la ricerca la imposta il worker.
   */
  private async prepareStreetOrReuseOpenList(requestedStreet: string): Promise<SisterStreetVariant[]> {
    await this.assertSession();
    const select = this.page.locator(ADDRESS_SELECT);
    if (await select.count() === 1) {
      const aperte = this.matchAutomaticAddress(requestedStreet, await readOptions(select));
      if (aperte.length) return aperte;
    }
    return this.prepareStreet(requestedStreet);
  }

  private matchAutomaticAddress(requestedStreet: string, options: Array<{ text: string; value: string }>) {
    return this.lockedAddressLabel
      ? exactStreetVariants(this.lockedAddressLabel, options)
      : matchingStreetVariants(this.sisterResultName || requestedStreet, options);
  }

  private async prepareMultipleStreets(requestedStreet: string, additional: StreetSearch[]) {
    const variants = new Map<string, SisterStreetVariant>();
    const searches = [{ searchText: this.sisterSearchText, resultName: this.sisterResultName || requestedStreet }, ...additional];
    const names = new Set<string>();
    for (const search of searches) {
      const name = normalizeSisterStreet(search.resultName);
      if (names.has(name)) continue;
      names.add(name);
      for (const variant of await this.prepareStreet(requestedStreet, search)) {
        if (!variants.has(variant.value)) {
          variants.set(variant.value, { ...variant, key: JSON.stringify([variant.text, variant.value]), searchText: search.searchText });
        }
      }
    }
    return [...variants.values()];
  }

  private async prepareStreet(requestedStreet: string, requested?: StreetSearch): Promise<SisterStreetVariant[]> {
    await this.ensureSearchForm();
    const form = this.page.locator(SEARCH_FORM);
    const target = requested?.resultName || this.lockedAddressLabel || this.sisterResultName || requestedStreet;
    const searchText = requested?.searchText ?? this.sisterSearchText;
    const toponyms = await readOptions(form.locator('select[name="toponimo"]'));
    const parsed = splitSisterStreetInput(target, toponyms);
    const all = toponyms.find(option => normalizeSisterStreet(option.text) === "TUTTI");
    const preferred = searchText || parsed.addressText;
    const searches = [
      { text: preferred, toponym: parsed.toponymValue, mode: searchText ? "0" : "1" },
      ...sisterStreetKeywords(parsed.addressText).slice(0, 2).map(text => ({
        text, toponym: parsed.toponymValue, mode: "0",
      })),
      ...(all ? sisterStreetKeywords(parsed.addressText).slice(0, 1).map(text => ({
        text, toponym: all.value, mode: "0",
      })) : []),
    ];
    const attempted = new Set<string>();
    for (const search of searches) {
      const key = JSON.stringify([normalizeSisterStreet(search.text), search.toponym, search.mode]);
      if (attempted.has(key)) continue;
      if (attempted.size && this.options.isCancelled?.()) throw new WorkerError("Acquisizione in pausa", "paused", { portal: "SISTER" }, true);
      attempted.add(key);
      await this.ensureSearchForm();
      const municipality = form.locator('select[name="comuneCat"]');
      const bitonto = (await readOptions(municipality)).find(option => normalizeSisterStreet(option.text) === "BITONTO");
      if (!bitonto) throw new WorkerError("Comune di Bitonto non disponibile nella ricerca SISTER", "portal_error", { portal: "SISTER" }, true);
      await municipality.selectOption(bitonto.value);
      await form.locator('select[name="toponimo"]').selectOption(search.toponym);
      await form.locator('input[name="indirizzo"]').fill(search.text);
      const exactMode = form.locator(`input[name="parIntera"][value="${search.mode}"]`);
      if (await exactMode.count() !== 1) throw new WorkerError("Modalità di ricerca SISTER non riconosciuta", "portal_error", { portal: "SISTER" }, true);
      await exactMode.check();
      await clickAndWait(this.page, form.locator('input[name="ricerca"]'), "la ricerca della via");
      await this.assertSession();

      const select = this.page.locator(ADDRESS_SELECT);
      if (await select.count() === 1) {
        const options = await readOptions(select);
        const variants = requested ? matchingStreetVariants(target, options) : this.matchAutomaticAddress(requestedStreet, options);
        if (variants.length) return variants;
      } else if (await form.locator('input[name="indirizzo"]').count() !== 1) {
        // A search with no matches can display an intermediate error page.
        await this.page.goBack({ waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => undefined);
      }
    }
    throw new WorkerError(
      `Via da verificare: SISTER non ha restituito una voce univoca per “${normalizeSisterStreet(target)}”`,
      "data_incomplete", { portal: "SISTER", action: "street-run-exact-match" }, true,
    );
  }

  private async readPreparedAddressList(
    requestedStreet: string,
    allowHistoryRecovery = false,
  ): Promise<SisterStreetVariant[]> {
    await this.assertSession();
    const select = this.page.locator(ADDRESS_SELECT);
    if (allowHistoryRecovery && await select.count() !== 1) {
      await this.recoverToAddressList(requestedStreet).catch(() => undefined);
    }
    if (await select.count() !== 1) {
      throw new WorkerError(
        "Prepara manualmente SISTER fino alla pagina Elenco indirizzi, poi avvia o riprendi la scansione.",
        "needs_review",
        { portal: "SISTER", action: "street-run-manual-address-list", url: this.page.url() },
        true,
      );
    }
    const normalizedRequestedStreet = normalizeSisterStreet(this.sisterResultName || requestedStreet);
    const variants = exactStreetVariants(normalizedRequestedStreet, await readOptions(select));
    if (!variants.length) {
      throw new WorkerError(
        `Nell'Elenco indirizzi aperto non esiste la via esatta "${normalizedRequestedStreet}". Le vie simili non vengono usate.`,
        "needs_review",
        { portal: "SISTER", action: "street-run-exact-match" },
        true,
      );
    }
    return variants;
  }

  private async ensureSearchForm() {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await this.assertSession();
      if (await this.page.locator(`${SEARCH_FORM} input[name="indirizzo"]`).count() === 1) return;
      if (await this.page.locator(ADDRESS_SELECT).count() === 1) {
        await clickAndWait(this.page, this.page.locator(`${SEARCH_FORM} input[type="submit"]`), "il ritorno al form via");
        continue;
      }
      if (await this.page.locator(RESULTS_ROWS).count() > 0 || await this.page.getByText(NO_MATCH_PATTERN).count() > 0) {
        await this.returnToAddressList();
        continue;
      }
      await this.adapter.ensureResultsPage().catch(() => undefined);
      if (await this.page.locator(RESULTS_ROWS).count() > 0) continue;
      await openSisterAddressSearch(this.page);
    }
    throw new WorkerError(
      "Impossibile tornare al form di ricerca per indirizzo SISTER",
      "portal_error",
      { portal: "SISTER", action: "street-run-search-form", url: this.page.url() },
      true,
    );
  }

  private async ensureAddressList(requestedStreet: string, variant: SisterStreetVariant) {
    const select = this.page.locator(ADDRESS_SELECT);
    if (await select.count() === 1 && (variant.searchText === undefined ||
      (await readOptions(select)).some(option => option.value === variant.value))) return;
    if (this.prepareSearchAutomatically) {
      await this.prepareStreet(requestedStreet, variant.searchText === undefined ? undefined : {
        searchText: variant.searchText, resultName: variant.text,
      });
      return;
    }
    throw new WorkerError(
      "Elenco indirizzi SISTER non disponibile. Il checkpoint e' salvo: ripristina manualmente la pagina e riprendi.",
      "needs_review",
      { portal: "SISTER", action: "street-run-manual-address-list", url: this.page.url() },
      true,
    );
  }

  private async queryWithParachute(
    variant: SisterStreetVariant,
    civicNumber: number | null,
    requestedStreet: string,
    variantIndex: number,
    variantTotal: number,
    previousPartial?: SisterStreetQueryResult,
    publishPartial?: PartialResultPublisher,
  ): Promise<SisterStreetQueryResult> {
    let lastError: unknown = null;
    let lastRecoveryError: unknown = null;
    let retainedPartial = previousPartial;
    const retainPartial: PartialResultPublisher = async partial => {
      retainedPartial = structuredClone(partial);
      await publishPartial?.(partial);
    };
    for (let attempt = 1; attempt <= this.maxQueryAttempts; attempt += 1) {
      const startedAt = Date.now();
      await this.options.onRetryTelemetry?.({
        operation: "Interrogazione SISTER della via", attempt, maximumAttempts: this.maxQueryAttempts,
        status: "running", nextRetryAt: null,
      });
      try {
        await this.ensureAddressList(requestedStreet, variant);
        const liveOptions = exactStreetVariants(variant.text, await readOptions(this.page.locator(ADDRESS_SELECT)));
        /* Il testo visibile puo' comparire piu' volte e, dopo un ritorno o una
         * ripreparazione, SISTER puo' anche riordinare le option. Il value
         * completo e' l'identita' piu' forte della voce scelta: usarlo prima
         * di key/sourceId evita di riaprire la prima omonimia al posto della
         * seconda quando entrambe hanno la stessa etichetta. */
        const liveVariant = liveOptions.find((candidate) => candidate.value === variant.value)
          ?? liveOptions.find((candidate) => candidate.key === variant.key)
          ?? liveOptions.find((candidate) => candidate.sourceId === variant.sourceId);
        if (!liveVariant) throw new Error(`Variante SISTER ${variant.sourceId} non più disponibile`);
        const resolvedVariant = {
          ...variant,
          value: liveVariant.value,
          text: liveVariant.text,
        };
        const result = await this.queryOnce(
          resolvedVariant,
          civicNumber,
          startedAt,
          variantIndex,
          variantTotal,
          retainedPartial,
          retainPartial,
        );
        await this.options.onRetryTelemetry?.({
          operation: "Interrogazione SISTER della via", attempt, maximumAttempts: this.maxQueryAttempts,
          status: "succeeded", nextRetryAt: null,
        });
        return result;
      } catch (error) {
        lastError = error;
        if (error instanceof WorkerError && error.status === "session_expired") {
          await this.options.onRetryTelemetry?.({
            operation: "Interrogazione SISTER della via", attempt, maximumAttempts: this.maxQueryAttempts,
            status: "exhausted", nextRetryAt: null,
          });
          throw error;
        }
        try {
          if (variant.searchText === undefined) await this.recoverToAddressList(requestedStreet);
          lastRecoveryError = null;
        } catch (recoveryError) {
          lastRecoveryError = recoveryError;
          if (recoveryError instanceof WorkerError
            && ["session_expired", "needs_review"].includes(recoveryError.status)) {
            throw recoveryError;
          }
        }
        if (attempt < this.maxQueryAttempts) {
          const nextRetryAt = new Date(Date.now() + 3_000).toISOString();
          await this.options.onRetryTelemetry?.({
            operation: "Interrogazione SISTER della via", attempt: attempt + 1, maximumAttempts: this.maxQueryAttempts,
            status: "waiting", nextRetryAt,
          });
          await new Promise((resolve) => setTimeout(resolve, 3_000));
        }
      }
    }
    await this.options.onRetryTelemetry?.({
      operation: "Interrogazione SISTER della via", attempt: this.maxQueryAttempts, maximumAttempts: this.maxQueryAttempts,
      status: "exhausted", nextRetryAt: null,
    });
    const finalError = lastRecoveryError ?? lastError;
    const message = finalError instanceof Error ? finalError.message : String(finalError);
    return {
      civicNumber,
      variantKey: variant.key,
      variantSourceId: variant.sourceId,
      outcome: "failed",
      rawRecords: retainedPartial?.rawRecords || retainedPartial?.cursor?.total || 0,
      acceptedProperties: retainedPartial?.acceptedProperties ?? 0,
      propertyKeys: retainedPartial?.propertyKeys ?? [],
      expandedPropertyKeys: retainedPartial?.expandedPropertyKeys,
      expandedOwnerKeys: retainedPartial?.expandedOwnerKeys,
      filteredPropertyKeys: retainedPartial?.filteredPropertyKeys,
      filterSkips: retainedPartial?.filterSkips,
      ownersRead: retainedPartial?.ownersRead ?? 0,
      skippedPropertyRows: retainedPartial?.skippedPropertyRows ?? 0,
      recordLedger: retainedPartial?.recordLedger,
      inventoryProperties: retainedPartial?.inventoryProperties,
      cursor: retainedPartial?.cursor,
      warnings: [`${civicNumber == null ? `Variante ${variant.sourceId}` : `Civico ${civicNumber}`} non verificat${civicNumber == null ? "a" : "o"} dopo ${this.maxQueryAttempts} tentativi: ${message}`],
      elapsedMs: 0,
    };
  }

  private async queryOnce(
    variant: SisterStreetVariant,
    civicNumber: number | null,
    startedAt: number,
    variantIndex: number,
    variantTotal: number,
    previousPartial?: SisterStreetQueryResult,
    publishPartial?: PartialResultPublisher,
  ): Promise<SisterStreetQueryResult> {
    const form = this.page.locator(ADDRESS_FORM);
    await form.locator('select[name="indirizzoSel"]').selectOption(variant.value);
    const civicFrom = civicNumber == null ? this.filters.minCivicNumber : civicNumber;
    const civicUntil = civicNumber == null ? this.filters.maxCivicNumber : null;
    await form.locator('input[name="numCivicoDal"]').fill(civicFrom == null ? "" : String(civicFrom));
    const civicTo = form.locator('input[name="numCivicoAl"]');
    if (await civicTo.count() === 1) await civicTo.fill(civicUntil == null ? "" : String(civicUntil));
    await this.options.onProgress?.({
      phase: "loading-results", variantIndex, variantTotal, variantSourceId: variant.sourceId,
      current: 0, total: 0, address: null,
    });
    await clickAndWait(this.page, form.locator('input[name="ricerca"]'), civicNumber == null ? `l'intera variante ${variant.sourceId}` : `il civico ${civicNumber}`);
    await this.assertSession();

    const rawRecords = await this.page.locator(RESULTS_ROWS).count();
    const explicitEmpty = await this.page.getByText(NO_MATCH_PATTERN).count() > 0;
    if (!rawRecords && !explicitEmpty) {
      throw new WorkerError(
        `Risposta SISTER non riconosciuta per ${civicNumber == null ? `la variante ${variant.sourceId} senza civico` : `il civico ${civicNumber}`}`,
        "portal_error",
        { portal: "SISTER", action: "street-run-result-structure", civicNumber, variant: variant.sourceId },
        true,
      );
    }
    if (explicitEmpty) {
      if (previousPartial?.rawRecords || previousPartial?.recordLedger?.length) {
        throw new WorkerError("SISTER ora mostra una ricerca vuota per una variante già acquisita: conservo le righe note e attendo un riscontro", "needs_review", { portal: "SISTER", action: "street-run-source-changed" }, true);
      }
      await this.returnToAddressList();
      return {
        civicNumber,
        variantKey: variant.key,
        variantSourceId: variant.sourceId,
        outcome: "empty",
        rawRecords: 0,
        acceptedProperties: 0,
        propertyKeys: [],
        ownersRead: 0,
        skippedPropertyRows: 0,
        warnings: [],
        elapsedMs: Date.now() - startedAt,
      };
    }

    await this.options.onProgress?.({
      phase: "parsing-properties", variantIndex, variantTotal, variantSourceId: variant.sourceId,
      current: 0, total: rawRecords, address: null,
    });
    const properties = (await this.adapter.extractProperties()).map((property) => {
      const address = selectSisterAddressForStreet(property.address, variant.text);
      if (address === property.address) return property;
      return {
        ...property,
        address,
        rawPayload: {
          ...property.rawPayload,
          long_run_address_selection: { originalAddress: property.address, selectedAddress: address, street: variant.text },
        },
      };
    });
    let ownersRead = previousPartial?.ownersRead ?? 0;
    let skippedPropertyRows = previousPartial?.skippedPropertyRows ?? 0;
    const acquiredPropertyKeys: string[] = [...(previousPartial?.propertyKeys ?? [])];
    const acquiredPropertyKeySet = new Set(acquiredPropertyKeys);
    const expandedPropertyKeys: string[] = [...(previousPartial?.expandedPropertyKeys ?? [])];
    const expandedPropertyKeySet = new Set(expandedPropertyKeys);
    const expandedOwnerKeys: string[] = [...(previousPartial?.expandedOwnerKeys ?? [])];
    const filteredPropertyKeys: string[] = [...(previousPartial?.filteredPropertyKeys ?? [])];
    const filteredPropertyKeySet = new Set(filteredPropertyKeys);
    const filterSkips = { ...(previousPartial?.filterSkips ?? {}) };
    const recordLedger: SisterAcquisitionRecord[] = [...(previousPartial?.recordLedger ?? [])];
    const recordByKey = new Map(recordLedger.map((record) => [record.key, record]));
    let publishedNextCursor: { position: number; key: string } | null = null;
    const warnings: string[] = (previousPartial?.warnings ?? [])
      .filter((warning) => !warning.startsWith("Pausa richiesta"));
    const recordLabel = (property: CadastralProperty) => {
      const cadastral = `F. ${property.sheet} · P. ${property.parcel} · S. ${property.subaltern}`;
      return property.address ? `${property.address} · ${cadastral}` : cadastral;
    };
    const snapshot = (
      outcome: StreetQueryOutcome,
      cursor: SisterAcquisitionCursor | null,
      snapshotWarnings: string[] = warnings,
    ): SisterStreetQueryResult => ({
      civicNumber,
      inventoryProperties: properties.map(({ municipality, sheet, parcel, subaltern, address, category }) => ({ municipality, sheet, parcel, subaltern, address, category })),
      variantKey: variant.key,
      variantSourceId: variant.sourceId,
      outcome,
      rawRecords,
      acceptedProperties: new Set([...acquiredPropertyKeys, ...expandedPropertyKeys]).size,
      propertyKeys: [...acquiredPropertyKeys],
      expandedPropertyKeys: [...expandedPropertyKeys],
      expandedOwnerKeys: [...expandedOwnerKeys],
      filteredPropertyKeys: [...filteredPropertyKeys],
      filterSkips: { ...filterSkips },
      ownersRead,
      skippedPropertyRows,
      warnings: [...snapshotWarnings],
      elapsedMs: Date.now() - startedAt,
      recordLedger: [...recordLedger].sort((left, right) => left.index - right.index),
      cursor,
    });
    await publishPartial?.(snapshot("paused", null));
    if (this.acquireOwners) {
      await this.options.onProgress?.({
        phase: "reading-owners", variantIndex, variantTotal, variantSourceId: variant.sourceId,
        current: 0, total: properties.length, address: null,
      });
      for (const [propertyIndex, property] of properties.entries()) {
        const propertyKey = buildCadastralKey(property);
        if (acquiredPropertyKeySet.has(propertyKey) || filteredPropertyKeySet.has(propertyKey) || recordByKey.has(propertyKey)) {
          await this.options.onProgress?.({
            phase: "reading-owners", variantIndex, variantTotal, variantSourceId: variant.sourceId,
            current: propertyIndex + 1, total: properties.length, address: property.address,
          });
          continue;
        }
        const cursor: SisterAcquisitionCursor = {
          position: propertyIndex + 1,
          total: properties.length,
          key: propertyKey,
          label: recordLabel(property),
          ownerNames: [],
        };
        // The previous row already committed this cursor together with its
        // completed ledger entry. Do not rewrite the same full checkpoint.
        if (publishedNextCursor?.position !== cursor.position || publishedNextCursor.key !== cursor.key) {
          await publishPartial?.(snapshot("paused", cursor));
        }
        const filterDecision = decideStreetProperty(property, this.filters);
        if (!filterDecision.eligible) {
          filteredPropertyKeys.push(propertyKey);
          filteredPropertyKeySet.add(propertyKey);
          filterSkips[filterDecision.reason] = (filterSkips[filterDecision.reason] ?? 0) + 1;
          skippedPropertyRows += 1;
          recordByKey.set(propertyKey, {
            index: propertyIndex + 1,
            key: propertyKey,
            label: recordLabel(property),
            ownerNames: [],
            status: "skipped",
            anomaly: filterDecision.reason,
            completedAt: new Date().toISOString(),
          });
          recordLedger.splice(0, recordLedger.length, ...recordByKey.values());
          const next = properties[propertyIndex + 1];
          await publishPartial?.(snapshot("paused", next ? {
            position: propertyIndex + 2,
            total: properties.length,
            key: buildCadastralKey(next),
            label: recordLabel(next),
            ownerNames: [],
          } : null));
          publishedNextCursor = next ? { position: propertyIndex + 2, key: buildCadastralKey(next) } : null;
          await this.options.onProgress?.({
            phase: "reading-owners", variantIndex, variantTotal, variantSourceId: variant.sourceId,
            current: propertyIndex + 1, total: properties.length, address: property.address,
          });
          continue;
        }
        if (this.options.isCancelled?.()) {
          await this.adapter.ensureResultsPage().catch(() => undefined);
          await this.returnToAddressList();
          return {
            civicNumber,
            variantKey: variant.key,
            variantSourceId: variant.sourceId,
            outcome: "paused",
            rawRecords,
            acceptedProperties: new Set([...acquiredPropertyKeys, ...expandedPropertyKeys]).size,
            propertyKeys: acquiredPropertyKeys,
            expandedPropertyKeys,
            expandedOwnerKeys,
            filteredPropertyKeys,
            filterSkips,
            ownersRead,
            skippedPropertyRows,
            warnings: ["Pausa richiesta durante la lettura dei proprietari; la variante verrà ripresa in modo idempotente."],
            elapsedMs: Date.now() - startedAt,
          };
        }
        let acquired = false;
        let acquiredOwners: CadastralOwner[] = [];
        let propertyError: unknown = null;
        let skippedReason: string | null = null;
        let intentionalSkip = false;
        for (let attempt = 1; attempt <= this.maxQueryAttempts; attempt += 1) {
          await this.options.onRetryTelemetry?.({
            operation: "Lettura proprietari SISTER", attempt, maximumAttempts: this.maxQueryAttempts,
            status: "running", nextRetryAt: null,
          });
          try {
            if (await this.options.reuseProperty?.(property, false)) { acquired = true; break; }
            acquiredOwners = await this.adapter.extractOwners(property, this.expandAllOwners ? {
              // Con i comproprietari attivi sviluppiamo ogni intestatario
              // della riga; altrimenti ne apriamo uno solo. In entrambi i
              // casi la chiave globale evita di rileggere lo stesso portafoglio
              // ai civici successivi.
              maxOwners: this.expandCoOwners ? undefined : 1,
              shouldExpand: (owner) => !this.expandedOwnerKeys.has(this.ownerExpansionKey(owner)),
              onProperties: async (owner, expandedProperties) => {
                const ownerKey = this.ownerExpansionKey(owner);
                // Il filtro della via viene applicato prima di aprire gli intestatari,
                // mentre questi immobili arrivano da una seconda tabella (il
                // portafoglio del proprietario). Applicare qui lo stesso criterio
                // A/C evita che "Solo abitazioni" faccia comunque entrare locali
                // C nella raccolta, nei contatori e nella successiva coda Cloud.
                // Piano e range civici restano invece vincoli della via sorgente:
                // non vanno estesi agli immobili del portafoglio fuori via.
                const eligibleExpandedProperties = expandedProperties.filter((expandedProperty) =>
                  isStrategicNetworkCategory(expandedProperty.category, this.filters.residentialOnly)
                  && (!this.options.onExpandedPropertyAcquired || expandedProperty.municipality.trim().toUpperCase() === "BITONTO"));
                await publishPartial?.(snapshot("paused", {
                  ...cursor,
                  ownerNames: [owner.fullName],
                }));
                await this.options.onOwnerPropertiesAcquired?.(variant, property, owner, eligibleExpandedProperties);
                if (this.options.onExpandedPropertyAcquired) {
                  for (const expanded of eligibleExpandedProperties) {
                    if (this.options.isCancelled?.()) throw new WorkerError("Pausa richiesta", "paused", {}, true);
                    if (await this.options.reuseProperty?.(expanded, true)) continue;
                    let expandedOwners: CadastralOwner[] = [], expandedError: string | undefined;
                    for (let retry = 1; retry <= this.maxQueryAttempts; retry++) {
                      try { expandedOwners = await this.adapter.extractOwners(expanded); expandedError = undefined; break; }
                      catch (error) {
                        if (error instanceof WorkerError && ["session_expired", "paused"].includes(error.status)) throw error;
                        expandedError = error instanceof Error ? error.message : String(error);
                        await this.adapter.ensureResultsPage();
                      }
                    }
                    await this.options.onExpandedPropertyAcquired(expanded, expandedOwners, expandedError);
                  }
                }
                this.expandedOwnerKeys.add(ownerKey);
                if (!expandedOwnerKeys.includes(ownerKey)) expandedOwnerKeys.push(ownerKey);
                for (const expandedProperty of eligibleExpandedProperties) {
                  const expandedKey = buildCadastralKey(expandedProperty);
                  if (expandedPropertyKeySet.has(expandedKey)) continue;
                  expandedPropertyKeySet.add(expandedKey);
                  expandedPropertyKeys.push(expandedKey);
                }
              },
            } : undefined);
            ownersRead += acquiredOwners.length;
            if (!acquiredOwners.length) {
              const sourceRowIndex = Number(property.sourceRef ?? property.rawPayload.rowIndex);
              intentionalSkip = Number.isInteger(sourceRowIndex)
                && this.adapter.hasIgnoredBusinessOnRow(sourceRowIndex);
              skippedReason = intentionalSkip
                ? "intestatario non persona fisica (ente o codice fiscale assimilabile a partita IVA)"
                : "nessun proprietario interpretabile o nessuna corrispondenza trovata";
              break;
            }
            await publishPartial?.(snapshot("paused", {
              ...cursor,
              ownerNames: acquiredOwners.map((owner) => owner.fullName),
            }));
            await this.options.onPropertyAcquired?.(variant, property, acquiredOwners);
            acquired = true;
            await this.options.onRetryTelemetry?.({
              operation: "Lettura proprietari SISTER", attempt, maximumAttempts: this.maxQueryAttempts,
              status: "succeeded", nextRetryAt: null,
            });
            break;
          } catch (error) {
            propertyError = error;
            if (error instanceof WorkerError && ["session_expired", "paused"].includes(error.status)) {
              await this.options.onRetryTelemetry?.({
                operation: "Lettura proprietari SISTER", attempt, maximumAttempts: this.maxQueryAttempts,
                status: "exhausted", nextRetryAt: null,
              });
              throw error;
            }
            await this.adapter.ensureResultsPage().catch(() => undefined);
            if (attempt < this.maxQueryAttempts) {
              const nextRetryAt = new Date(Date.now() + 3_000).toISOString();
              await this.options.onRetryTelemetry?.({
                operation: "Lettura proprietari SISTER", attempt: attempt + 1, maximumAttempts: this.maxQueryAttempts,
                status: "waiting", nextRetryAt,
              });
              await new Promise((resolve) => setTimeout(resolve, 3_000));
            }
          }
        }
        if (!acquired && propertyError) {
          await this.options.onRetryTelemetry?.({
            operation: "Lettura proprietari SISTER", attempt: this.maxQueryAttempts, maximumAttempts: this.maxQueryAttempts,
            status: "exhausted", nextRetryAt: null,
          });
        }
        if (!acquired) {
          skippedPropertyRows += 1;
          const anomaly = skippedReason ?? (propertyError instanceof Error ? propertyError.message : String(propertyError));
          warnings.push(`Riga ${property.sourceRef ?? "?"} ignorata: ${anomaly}`);
          recordByKey.set(propertyKey, {
            index: propertyIndex + 1,
            key: propertyKey,
            label: recordLabel(property),
            ownerNames: acquiredOwners.map((owner) => owner.fullName),
            status: intentionalSkip ? "skipped" : "completed_with_anomalies",
            anomaly,
            completedAt: new Date().toISOString(),
          });
        } else {
          acquiredPropertyKeys.push(propertyKey);
          acquiredPropertyKeySet.add(propertyKey);
          recordByKey.set(propertyKey, {
            index: propertyIndex + 1,
            key: propertyKey,
            label: recordLabel(property),
            ownerNames: acquiredOwners.map((owner) => owner.fullName),
            status: "completed",
            anomaly: null,
            completedAt: new Date().toISOString(),
          });
        }
        recordLedger.splice(0, recordLedger.length, ...recordByKey.values());
        const next = properties[propertyIndex + 1];
        await publishPartial?.(snapshot("paused", next ? {
          position: propertyIndex + 2,
          total: properties.length,
          key: buildCadastralKey(next),
          label: recordLabel(next),
          ownerNames: [],
        } : null));
        publishedNextCursor = next ? { position: propertyIndex + 2, key: buildCadastralKey(next) } : null;
        await this.options.onProgress?.({
          phase: "reading-owners", variantIndex, variantTotal, variantSourceId: variant.sourceId,
          current: propertyIndex + 1, total: properties.length, address: property.address,
        });
      }
    }
    await this.options.onProgress?.({
      phase: "returning", variantIndex, variantTotal, variantSourceId: variant.sourceId,
      current: properties.length, total: properties.length, address: null,
    });
    const completedResult: SisterStreetQueryResult = {
      inventoryProperties: properties.map(({ municipality, sheet, parcel, subaltern, address, category }) => ({ municipality, sheet, parcel, subaltern, address, category })),
      civicNumber,
      variantKey: variant.key,
      variantSourceId: variant.sourceId,
      outcome: "found",
      rawRecords,
      acceptedProperties: new Set([...acquiredPropertyKeys, ...expandedPropertyKeys]).size,
      propertyKeys: acquiredPropertyKeys,
      expandedPropertyKeys,
      expandedOwnerKeys,
      filteredPropertyKeys,
      filterSkips,
      ownersRead,
      skippedPropertyRows,
      warnings,
      elapsedMs: Date.now() - startedAt,
      recordLedger: [...recordLedger].sort((left, right) => left.index - right.index),
      cursor: null,
    };
    // Returning to the search form is navigation, not part of the acquired
    // evidence. Commit the finished variant before attempting that navigation.
    await publishPartial?.(completedResult);
    try { await this.adapter.ensureResultsPage(); await this.returnToAddressList(); }
    catch (error) {
      completedResult.warnings.push(`Lettura conclusa; ritorno alla ricerca da ripristinare: ${error instanceof Error ? error.message : String(error)}`);
    }
    return completedResult;
  }

  private ownerExpansionKey(owner: CadastralOwner) {
    return owner.taxCode?.trim().toUpperCase()
      || [owner.fullName, owner.birthDate ?? ""].map((value) => value.trim().toUpperCase()).join("|");
  }

  private async returnToAddressList() {
    if (await this.page.locator(ADDRESS_SELECT).count() === 1) return;
    await this.adapter.ensureResultsPage().catch(() => undefined);
    const back = this.page.locator(`${ADDRESS_FORM} input[type="submit"]`);
    await clickAndWait(this.page, back, "il ritorno all'elenco indirizzi");
    if (await this.page.locator(ADDRESS_SELECT).count() !== 1) {
      throw new WorkerError(
        "Elenco indirizzi SISTER non ripristinato",
        "portal_error",
        { portal: "SISTER", action: "street-run-return-address-list", url: this.page.url() },
        true,
      );
    }
  }

  private async recoverToAddressList(requestedStreet: string) {
    await this.assertSession();
    if (await this.page.locator(ADDRESS_SELECT).count() === 1) return;
    if (await this.page.locator(RESULTS_ROWS).count() > 0 || await this.page.getByText(NO_MATCH_PATTERN).count() > 0) {
      await this.returnToAddressList();
      return;
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await this.page.goBack({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => undefined);
      await this.assertSession();
      if (await this.page.locator(ADDRESS_SELECT).count() === 1) return;
      if (await this.page.locator(RESULTS_ROWS).count() > 0 || await this.page.getByText(NO_MATCH_PATTERN).count() > 0) {
        await this.returnToAddressList();
        return;
      }
    }
    if (this.prepareSearchAutomatically) {
      await this.prepareStreet(requestedStreet);
      return;
    }
    throw new WorkerError(
      "SISTER non e' piu' sulla pagina Elenco indirizzi. Il checkpoint e' salvo: ripristina manualmente la pagina e riprendi.",
      "needs_review",
      { portal: "SISTER", action: "street-run-manual-address-list", url: this.page.url() },
      true,
    );
  }
}
