import { mergeCadastralOwnerNotes } from "./cadastral-owner-notes.js";
import {crmRecordKind,assertOrdinaryProperty} from "./record-protection.js";
import type { Locator, Page, Request, Response } from "playwright";
import { cloudActivityEvidence } from "./activity-evidence.js";
import {readCrmActivityHistory} from './activity-history-reader.js';
import {activityTaskFragments,mergeTaskFragment,savedActivityIds,taskSnapshot,type TaskFragment} from './activity-records.js';
import {activityDay} from './activity-policy.js';
import type {ActivityEvidence,CadastralOwnerNoteBlock,CrmActivitySnapshot} from './model.js';
import {readActivityDetailDom} from './activity-detail-reader.js';
import {activityResponseText} from './activity-response.js';

import { ImportV2Error } from "./errors.js";
import { logger } from "../logger.js";
import { additionalPhonesFromNotes, mergePrivateNotes, notesWithAdditionalPhones, assignPhonesToAvailableFields, PHONE_FIELD_LABELS, type PhoneFieldLabel } from "./contacts.js";
import { normalizePhone } from "../core/normalize.js";
import { canonicalTaxCode, formatStreetName, sameAddress, sameCadastralIdentity, sameCrmPropertyAddress, splitSourcePersonName } from "./identity.js";
import { isManagedCrmOwnership, isPrivateFiscalCode, normalizedOwnershipRight } from "./ownership-policy.js";
import type {
  CadastralIdentity,
  CrmOwnershipSnapshot,
  CrmPersonSnapshot,
  CrmPropertySnapshot,
  CrmPropertySummary,
  ImportV2Checkpoint,
  ImportV2Plan,
  PersonWriteModel,
} from "./public-types.js";
import type { ActivityWriteRequest, CrmOwnershipSnapshotResult, MergeRequest, OwnershipSyncOptions, OwnershipWrite, TecnocloudV2Port } from "./ports.js";

const CRM_ROOT = "/CRMImmobiliareLightning/s";
const ACCOUNT_LIST = `${CRM_ROOT}/account/Account`;
const PROPERTY_LIST = `${CRM_ROOT}/immobile/Immobile__c`;
const PROPERTY_SEARCH = `${CRM_ROOT}/immobile/Immobile__c/Default?queryId=a0Q3Y00000cBbmoUAC`;

function normalized(value: unknown): string {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toUpperCase();
}

export function propertyAddressFilterTerms(street: string): string[] {
  const full = street.replace(/\s+/g, " ").trim();
  if (!full) return [];
  const withoutType = full.replace(/^(?:VIA|VIALE|VICO|VICOLO|PIAZZA|PIAZZALE|LARGO|CORSO|STRADA|CONTRADA)\s+/i, "").trim();
  return [...new Set([full, withoutType].filter((value) => value.length >= 3))];
}

function recordIdFromUrl(rawUrl: string, entity: "account" | "immobile"): string | null {
  const match = new URL(rawUrl).pathname.match(new RegExp(`/s/${entity}/([^/?#]+)`, "i"));
  const value = match?.[1] ?? "";
  return value && normalized(value) !== normalized(entity === "account" ? "Account" : "Immobile__c") ? value : null;
}

/** Salesforce alterna lo stesso record fra ID case-sensitive da 15 caratteri
 * e ID da 18 con checksum. Il prefisso da 15 e' l'identita' comune. */
export { sameCrmRecordId } from "../core/crm-record-id.js";
import { sameCrmRecordId } from "../core/crm-record-id.js";

function crmRecordKey(value: string): string {
  return value.slice(0, 15);
}

function uiDate(value: string): string {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
}

function isoDate(value: string): string | null {
  const match = value.trim().match(/^(\d{2})\/(\d{2})\/(\d{2}|\d{4})$/);
  if (!match) return value.trim() || null;
  let year = Number(match[3]);
  if (match[3]!.length === 2) {
    const currentYear = new Date().getFullYear();
    year += year <= currentYear % 100 ? 2_000 : 1_900;
  }
  return `${year}-${match[2]}-${match[1]}`;
}

function decimalValue(value: string): number | null {
  const cleaned = value.replace(/[^0-9,.-]/g, "").trim();
  if (!cleaned) return null;
  const parsed = Number(cleaned.includes(",") ? cleaned.replace(/\./g, "").replace(",", ".") : cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatDecimal(value: number | null): string {
  if (value == null) return "";
  return new Intl.NumberFormat("it-IT", { useGrouping: false, maximumFractionDigits: 2 }).format(value);
}

export function propertySubtype(categoryValue: string, consistencyValue: string | null): string {
  const category = categoryValue.toUpperCase().replace(/\s+/g, "").replace(/^([AC])(\d)/, "$1/$2");
  if (!category.startsWith("A/")) return category === "C/6" ? "Posto auto" : "Box";
  const rooms = Number(consistencyValue?.replace(",", ".").match(/\d+(?:\.\d+)?/)?.[0] ?? 0);
  const localCount = Math.max(2, Math.ceil(rooms - 2));
  if (rooms <= 3) return "Monolocale";
  return localCount > 6 ? "Multilocale" : `${localCount} locali`;
}

export type LookupCommitEvidence = {
  value: string;
  expected: string;
  visibleOptionCount: number;
  optionMarkedSelected: boolean;
  readonly: boolean;
  hasSelectionClass: boolean;
  dependentFieldsVisible: boolean;
};

/**
 * Text and a closed result list are not proof: Lightning leaves both behind
 * after a lookup search.  A committed lookup observed in Tecnocloud has two
 * independent signals: the input becomes readonly and its container gets
 * `slds-has-selection`.
 */
export function lookupCommitConfirmed(evidence: LookupCommitEvidence): boolean {
  const place = (s:string) => normalized(s).replace(/[’']/g, "");
  return place(evidence.value).includes(place(evidence.expected))
    && evidence.dependentFieldsVisible
    && evidence.readonly
    && evidence.hasSelectionClass;
}

export type LookupRecordCandidate = {
  index: number;
  recordId: string;
  text: string;
};

function phonesInLookupText(value: string): string[] {
  return (value.match(/(?:\+|00)?\d[\d\s()./-]{6,}\d/g) ?? []).map(normalizePhone).filter(Boolean);
}

/**
 * Some Lightning account lookups omit the Salesforce id from the option DOM.
 * The synthetic first row only repeats the query; a later unique row whose
 * visible name matches is sufficient to click, while the post-save ownership
 * reread remains the authoritative identity check.
 */
export function choosePersonLookupCandidate(
  candidates: LookupRecordCandidate[],
  expectedRecordId: string,
  searchValue: string,
  expectedPhones: string[] = [],
  cloudRecordSeen = false,
): LookupRecordCandidate | null {
  const exact = candidates.filter((candidate) => sameCrmRecordId(candidate.recordId, expectedRecordId));
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return null;

  const search = normalized(searchValue);
  const nameTokens = [...new Set(search.split(" ").filter((token) => token.length > 1))];
  const records = candidates.filter((candidate) => {
    if (candidate.recordId) return false;
    const text = normalized(candidate.text);
    if (!text || /^(?:CERCA|MOSTRA TUTTI|CREA|NUOVO)(?:\s|$)/.test(text)) return false;
    // The first row is often only the typed search echoed by Lightning. A
    // later, unique row with the same visible name is instead the real record
    // (the live Cliente lookup can hide its Salesforce id from the DOM).
    if (candidate.index === 0 && candidates.length > 1 && text === search) return false;
    return nameTokens.length > 0 && nameTokens.every((token) => text.includes(token));
  });
  if (records.length === 1) return records[0]!;

  const phones = new Set(expectedPhones.map(normalizePhone).filter(Boolean));
  if (!phones.size) return null;
  const byPhone = records.filter((candidate) => phonesInLookupText(candidate.text).some((phone) => phones.has(phone)));
  return byPhone.length === 1 && (cloudRecordSeen || byPhone[0]!.index > 0) ? byPhone[0]! : null;
}

/**
 * Lightning mette subito nel menu una riga che ripete il testo cercato. Non è
 * un record e cliccarla lascia il lookup in stato testuale. Le sole opzioni
 * valide hanno invece un vero identificativo Salesforce; città e provincia
 * devono poi individuare un solo record.
 */
export function chooseLookupRecordCandidate(
  candidates: LookupRecordCandidate[],
  expected: string,
  province: string | null = null,
): LookupRecordCandidate | null {
  const place = normalized(expected);
  const provinceToken = normalized(province);
  const eligible = candidates.flatMap((candidate) => {
    if (!candidate.recordId) return [];
    let candidateText = normalized(candidate.text);
    if (provinceToken) {
      const provincePattern = provinceToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = candidateText.match(new RegExp(`(?:^|[^A-Z0-9])${provincePattern}$`));
      if (!match) return [];
      candidateText = candidateText.slice(0, match.index).trim();
    } else {
      // Property plans can omit the province while the CRM option still
      // appends it. Strip only a distinct final two-letter province token.
      const displayedProvince = candidateText.match(/(?:^|[^A-Z0-9])[A-Z]{2}$/);
      if (displayedProvince) candidateText = candidateText.slice(0, displayedProvince.index).trim();
    }
    return [{ candidate, candidateText }];
  });
  const compactPlace = place.replace(/[^A-Z0-9]/g, "");
  const exact = eligible.filter(({ candidateText }) => {
    const compactCandidate = candidateText.replace(/[^A-Z0-9]/g, "");
    /*
     * Lightning often repeats the name in the option's two visual levels
     * (`TORINOTORINO - TO` or `TORINO TORINO - TO`). Match only the exact
     * place, optionally repeated, never a substring such as CAMAGNA DI TORINO.
     */
    return compactCandidate === compactPlace
      || compactCandidate === `${compactPlace}${compactPlace}`;
  });
  if (exact.length === 1) return exact[0]!.candidate;
  if (exact.length > 1 || !provinceToken) return null;

  /* Alcuni atti riportano la frazione storica (es. CARBONARA), mentre il
   * lookup espone il comune amministrativo (CARBONARA DI BARI). Se manca
   * l'esatto, la provincia della fonte puo' risolvere soltanto un risultato
   * che inizi con lo stesso toponimo e sia unico nella provincia. */
  const provincialFallback = eligible.filter(({ candidateText }) =>
    candidateText === place
    || candidateText.startsWith(`${place} `),
  );
  return provincialFallback.length === 1 ? provincialFallback[0]!.candidate : null;
}

/** A submitted relationship is not real until the property card exposes it. */
export function ownershipSyncConfirmed(actual: CrmOwnershipSnapshot[], desired: OwnershipWrite[], keepUnlisted = false): boolean {
  const managed = actual.filter(isManagedCrmOwnership);
  if (!keepUnlisted && managed.length !== desired.length) return false;
  return desired.every((expected) => {
    const matches = managed.filter((candidate) => sameCrmRecordId(candidate.personId, expected.personId));
    if (matches.length !== 1) return false;
    const found = matches[0];
    if (!found || normalized(found.role) !== normalized(expected.role)) return false;
    return found.sharePercentage == null || expected.sharePercentage == null
      ? found.sharePercentage == null && expected.sharePercentage == null
      : Math.abs(found.sharePercentage - expected.sharePercentage) < 0.01;
  });
}

export function protectedUnknownOwnerships(actual: CrmOwnershipSnapshot[], desired: OwnershipWrite[]): CrmOwnershipSnapshot[] {
  return actual.filter((owner) => isPrivateFiscalCode(owner.taxCode)
    && !isManagedCrmOwnership(owner)
    && !/^usufrutt/.test(normalizedOwnershipRight(owner.rightType))
    && !desired.some((candidate) => sameCrmRecordId(candidate.personId, owner.personId)));
}

/** Banner informativi globali non sono errori del modulo nominativo. */
export function actionablePersonValidationMessages(messages: string[]): string[] {
  return [...new Set(messages.map((message) => message.replace(/\s+/g, " ").trim()).filter((message) => {
    if (!message) return false;
    const text = normalized(message);
    if (text === "ATTENZIONE") return false;
    return !/NECESSARIO CARICARE L.INFORMATIVA CONSEGNATA AL CLIENTE/.test(text);
  }))];
}

export function editableLinkedOwnerships(actual: CrmOwnershipSnapshot[], desired: OwnershipWrite[]): CrmOwnershipSnapshot[] {
  return actual.filter((owner) => owner.role !== "Proprietario Principale"
    && (isManagedCrmOwnership(owner) || desired.some((candidate) => sameCrmRecordId(candidate.personId, owner.personId))));
}

function propertyDraft(plan: ImportV2Plan) {
  const raw = plan.source.fullAddress.replace(/,\s*\d{5}\s+.+?\s*\([A-Z]{2}\)\s*$/i, "").trim();
  const internal = raw.match(/\[\s*([^\]]+)\s*\]\s*$/)?.[1]
    ?? raw.match(/\bINTERNO\s+([A-Z0-9/-]+)/i)?.[1]
    ?? ".";
  const floorToken = raw.match(/\bPIANO\s+((?:T|S\d+|\d+)(?:\s*-\s*(?:T|S\d+|\d+))*)/i)?.[1]?.replace(/\s+/g, "").toUpperCase() ?? "";
  const base = raw.replace(/\s+(?:EDIFICIO|SCALA|INTERNO|PIANO)\b.*$/i, "").replace(/\[\s*[^\]]+\s*\]\s*$/, "").trim();
  const match = base.match(/^(.*?)\s+(?:N(?:\.|°|º)?\s*)?(\d+(?:\s*-\s*\d+)*)(?:\s*\/?\s*([A-Z]))?$/i);
  const street = match?.[1]?.trim() ?? base.replace(/\s+(?:N[.°º]?\s*)?(?:SNC|NC|S\.?N\.?C\.?)$/i, "").trim();
  const civic = match?.[2]?.replace(/\s+/g, "") ?? ".";
  const letter = match?.[3]?.toUpperCase() ?? "";
  const category = plan.source.category.toUpperCase().replace(/\s+/g, "").replace(/^([AC])(\d)/, "$1/$2");
  const type = category.startsWith("A/") ? "Appartamenti" : "Box / posti auto";
  const subtype = propertySubtype(category, plan.source.consistency);
  let floor = "";
  let floorNumber = "";
  if (floorToken.includes("-")) floor = "Su più livelli";
  else if (floorToken === "T") floor = "Terra";
  else if (/^S\d+$/.test(floorToken)) { floor = "Seminterrato"; floorNumber = `-${Number(floorToken.slice(1))}`; }
  else if (/^\d+$/.test(floorToken)) {
    floorNumber = floorToken;
    floor = Number(floorToken) <= 2 ? "Basso" : Number(floorToken) <= 4 ? "Medio" : "Alto";
  }
  return { street, civic, letter, internal, floor, floorNumber, type, subtype };
}

/**
 * SISTER consegna gli intestatari come "Cognome Nome", mentre la ricerca del
 * gestionale propone i record per "Nome Cognome". Il codice fiscale separa i
 * due pezzi in modo verificabile: si prova subito l'ordine del gestionale e si
 * conserva quello SISTER soltanto come recupero.
 */
export function personLookupTerms(fullName: string, taxCode: string): string[] {
  const sourceOrder = fullName.replace(/\s+/g, " ").trim();
  const terms: string[] = [];
  try {
    const { firstName, lastName } = splitSourcePersonName(sourceOrder, taxCode);
    terms.push(`${firstName} ${lastName}`.replace(/\s+/g, " ").trim());
  } catch {
    /* Nome non separabile: resta utilizzabile soltanto l'ordine della fonte. */
  }
  terms.push(sourceOrder);
  return [...new Set(terms.filter(Boolean))];
}

export class TecnocloudUiV2Port implements TecnocloudV2Port {
  /** Etichetta del filtro immobili -> posizione nel pannello, letta una volta. */
  private filterIndexes: Map<string, number> | null = null;
  /**
   * Codice fiscale gia' letto dalle schede nominativo, per id CRM. Serve a
   * riconoscere gli intestatari di un immobile: la stessa scheda veniva
   * riaperta a ogni rilettura dei collegamenti, e i collegamenti si rileggono
   * piu' volte per ogni immobile. Ogni scrittura su un nominativo passa da
   * `readCurrentPerson`, che rinfresca la voce.
   */
  private readonly personTaxCodes = new Map<string, string>();
  /** Snapshot completo appena riletto dalla scheda. Ha vita breve: evita che
   * la verifica pre-collegamento riapra subito la stessa pagina, senza
   * trasformare una lettura vecchia in evidenza permanente. */
  private readonly verifiedPersonSnapshots = new Map<string, { snapshot: CrmPersonSnapshot; expiresAt: number }>();
  private readonly submittedActivities: Set<string>;
  private readonly virtualPeople = new Map<string, CrmPersonSnapshot>();
  private readonly virtualProperties = new Map<string, CrmPropertySnapshot>();
  /* La risoluzione e la sincronizzazione sono due checkpoint distinti e, in
   * assenza di questa cache, cercavano immediatamente due volte lo stesso CF.
   * È volutamente solo in memoria: dopo un riavvio non sopravvive e quindi non
   * può trasformare una vecchia lettura in un'istruzione di scrittura. */
  private readonly personSearchCache = new Map<string, CrmPersonSnapshot[]>();

  constructor(
    private readonly page: Page,
    private readonly dryRun = false,
    private readonly options: {
      isInterruptionRequested?: () => boolean;
      cadastralLookupOnly?: boolean;
      recoverReadLoading?: boolean;
      maxReadRecoveries?:number;
      submittedActivities?: Set<string>;
    } = {},
  ) { this.submittedActivities = options.submittedActivities ?? new Set<string>(); }

  private throwIfInterruptionRequested(): void {
    if (this.options.isInterruptionRequested?.()) {
      throw new ImportV2Error("Import V2 messo in pausa dall'operatore", "operator_pause", {
        global: true,
        details: { pauseRequested: true },
      });
    }
  }

  private async pauseAwareWait(milliseconds: number, interruptible = true): Promise<void> {
    if (interruptible) this.throwIfInterruptionRequested();
    await this.page.waitForTimeout(milliseconds);
    if (interruptible) this.throwIfInterruptionRequested();
  }

  async assertSession(): Promise<void> {
    const url = this.page.url();
    const loginUrl = /(login|signin|accesso|autenticazione|logout-success|sessione[_-]?scaduta)/i.test(url);
    const password = await this.page.locator('input[type="password"]').filter({ visible: true }).count();
    if (loginUrl || password) {
      throw new ImportV2Error("Sessione Tecnocloud scaduta", "global_session", { global: true });
    }
    if (!/tecnocasa-group\.my\.site\.com/i.test(url)) {
      throw new ImportV2Error("Scheda Tecnocloud non riconosciuta", "global_portal", { global: true });
    }
  }

  private async action<T>(label: string, operation: () => Promise<T>): Promise<T> {
    try {
      this.throwIfInterruptionRequested();
      await this.assertSession();
      return await operation();
    } catch (error) {
      if (error instanceof ImportV2Error) throw error;
      await this.assertSession();
      throw new ImportV2Error(`${label}: ${error instanceof Error ? error.message : String(error)}`, "transient_portal", {
        retryable: true,
      });
    }
  }

  private url(pathname: string): string {
    return new URL(pathname, this.page.url()).toString();
  }
  /** Only read operations can reload and repeat automatically. Never replay a save. */
  private async readAction<T>(label: string, operation: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try { return await this.action(label, operation); }
      catch (error) {
        if (!this.options.recoverReadLoading || !(error instanceof ImportV2Error) || error.kind !== "transient_portal" || !error.options.retryable
          || !/timeout|caricament|non disponibile entro|non si è aperto|lookup non è tornato|non ha completato|ricerca immobili non confermata|ricerca CF.*ambigua|CF non è rimasto stabile/i.test(error.message)) throw error;
        if(attempt>=(this.options.maxReadRecoveries??3))throw new ImportV2Error(error.message,error.kind,{...error.options,details:{...error.options.details,readRecoveryExhausted:true}});
        this.throwIfInterruptionRequested();
        await this.assertSession();
        // A dialog may contain a pending/uncertain write. Keep its checkpoint
        // and let the engine recover, rather than throwing away a form.
        if (await this.page.locator('[role="dialog"]:visible').count()) throw error;
        logger.warn({ portal: "CRM", action: "read-loading-recovery", label, attempt: attempt + 1 }, "Caricamento CRM bloccato: aggiorno la pagina e ripeto la lettura");
        await this.page.reload({ waitUntil: "commit", timeout: 30_000 });
        this.throwIfInterruptionRequested();
        await this.assertSession();
      }
    }
  }

  private async navigate(pathname: string): Promise<void> {
    // Lightning can keep the document lifecycle open while its application
    // shell is already committed and usable. Waiting for domcontentloaded here
    // produced false 30s timeouts, especially after returning from a record
    // detail. The destination UI is verified by every caller, so navigation
    // only needs an acknowledged document commit.
    await this.page.goto(this.url(pathname), { waitUntil: "commit", timeout: 30_000 });
    await this.assertSession();
  }

  private async one(locator: Locator, label: string, timeout = 15_000): Promise<Locator> {
    const deadline = Date.now() + timeout;
    while (!(await locator.first().isVisible().catch(() => false))) {
      if (Date.now() >= deadline) {
        throw new ImportV2Error(`${label} non disponibile entro ${timeout} ms`, "transient_portal", { retryable: true });
      }
      await this.pauseAwareWait(160);
    }
    const count = await locator.count();
    if (count !== 1) {
      throw new ImportV2Error(`${label} non univoco (${count})`, "transient_portal", { retryable: true });
    }
    return locator.first();
  }

  private async waitForPersonRecord(): Promise<string> {
    await this.page.waitForURL((url) => Boolean(recordIdFromUrl(url.toString(), "account")), { timeout: 25_000 });
    const id = recordIdFromUrl(this.page.url(), "account");
    if (!id) throw new ImportV2Error("Identificativo nominativo non disponibile dopo il salvataggio", "verification_failed", { retryable: true });
    return id;
  }

  private personUrl(personId: string): string {
    return this.url(`${CRM_ROOT}/account/${encodeURIComponent(personId)}`);
  }

  private async openPerson(personId: string): Promise<void> {
    if (!sameCrmRecordId(recordIdFromUrl(this.page.url(), "account"), personId)) {
      await this.page.goto(this.personUrl(personId), { waitUntil: "commit", timeout: 30_000 });
    }
    await this.assertSession();
    await this.page.locator("body").waitFor({ state: "visible", timeout: 10_000 });
  }

  private async detailValue(label: string, preserveWhitespace = false): Promise<string> {
    const labels = this.page.locator("label").filter({ hasText: label }).filter({ visible: true });
    const exactIndexes: number[] = [];
    for (let index = 0; index < await labels.count(); index += 1) {
      if (normalized(await labels.nth(index).innerText().catch(() => "")) === normalized(label)) exactIndexes.push(index);
    }
    if (exactIndexes.length !== 1) return "";
    let row = labels.nth(exactIndexes[0]!).locator("xpath=..");
    for (let depth = 0; depth < 4; depth += 1) {
      const fieldLabels = await row.locator("label").filter({ visible: true }).allTextContents();
      if (fieldLabels.some(name => normalized(name) !== normalized(label))) return "";
      const value = row.locator(".slds-form-element__static .slds-grow, .slds-form-element__static, c-output-field");
      if (await value.count()) {
        if (!(await value.first().isVisible())) return "";
        const raw = preserveWhitespace ? await value.first().evaluate(element => {
          const original = element.textContent ?? "";
          return /\r?\n/.test(original) ? original : (element as HTMLElement).innerText;
        }).catch(() => "") : await value.first().innerText().catch(() => "");
        const text = (preserveWhitespace ? raw : raw.replace(/\s+/g, " ")).trim();
        // An empty field is still the field. Climbing past it can read a
        // neighbouring value (even the CF as the birthplace) from the page.
        return text;
      }
      row = row.locator("xpath=..");
    }
    return "";
  }

  private async reactivateCurrentPersonIfArchived(): Promise<boolean> {
    const reactivate = this.page.getByRole("button", { name: "Riattiva", exact: true }).filter({ visible: true });
    const archivedWarning = this.page.getByText(/cliente .* stato archiviato.*pulsante riattiva/i).filter({ visible: true });
    let buttonCount = await reactivate.count();
    if (buttonCount > 1) {
      throw new ImportV2Error("Pulsante Riattiva del nominativo non univoco", "transient_portal", { retryable: true });
    }
    if (buttonCount === 0 && await archivedWarning.count() > 0) {
      for (let wait = 0; wait < 25 && buttonCount === 0; wait += 1) {
        await this.pauseAwareWait(160);
        buttonCount = await reactivate.count();
      }
    }
    if (buttonCount === 0) return false;

    const requests = this.watchSearchRequests();
    try {
      await reactivate.click();
      let stable = 0;
      for (let check = 0; check < 100 && stable < 4; check += 1) {
        await this.assertSession();
        await this.assertSearchHealthy(requests.failed(), true);
        const reactivated = await reactivate.count() === 0
          && await archivedWarning.count() === 0
          && !requests.pending()
          && !requests.inspecting()
          && !(await this.searchIsBusy());
        stable = reactivated ? stable + 1 : 0;
        if (stable < 4) await this.pauseAwareWait(200, false);
      }
      if (stable < 4) {
        throw new ImportV2Error("Riattivazione nominativo non confermata da Tecnocloud", "global_portal", {
          global: true,
        });
      }
      return true;
    } finally {
      requests.stop();
    }
  }

  private async readCurrentPerson(personId: string, expectedTaxCode: string | null = null, desired?: PersonWriteModel): Promise<CrmPersonSnapshot> {
    await this.openPerson(personId);
    let core: [string, string, string, string, string, string, string, string] = ["", "", "", "", "", "", "", ""];
    let signature = "";
    let stable = 0;
    for (let check = 0; check < 75 && stable < 3; check += 1) {
      core = await Promise.all([
        this.detailValue("Codice Fiscale"),
        this.detailValue("Nome"),
        this.detailValue("Cognome"),
        this.detailValue("Nome completo"),
        this.detailValue("Nome cliente"),
        this.detailValue("Data Di Nascita"),
        this.detailValue("Luogo Di Nascita"),
        this.detailValue("Provincia Di Nascita"),
      ]) as typeof core;
      const [currentTaxCode, currentFirstName, currentLastName, currentFullName, currentClientName] = core;
      const ready = Boolean(currentTaxCode)
        && (!expectedTaxCode || canonicalTaxCode(currentTaxCode) === canonicalTaxCode(expectedTaxCode))
        && Boolean((currentFirstName && currentLastName) || currentFullName || currentClientName)
        && (!desired?.birthPlace || Boolean(core[6].trim()))
        && (!desired?.birthDate || Boolean(core[5].trim()))
        && !(await this.searchIsBusy());
      const currentSignature = JSON.stringify(core.map(normalized));
      stable = ready && currentSignature === signature ? stable + 1 : 0;
      signature = currentSignature;
      if (stable < 3) await this.pauseAwareWait(200);
    }
    const [taxCode, firstName, lastName, fullNameField, clientNameField, birthDate, birthPlaceRaw, birthProvinceRaw] = core;
    if (!expectedTaxCode || canonicalTaxCode(taxCode) === canonicalTaxCode(expectedTaxCode)) {
      await this.reactivateCurrentPersonIfArchived();
    }
    const phoneLabels = ["Cellulare", "Telefono fisso", "Telefono Ufficio", "Altro telefono"];
    const emailLabels = ["Email", "Email Secondaria"];
    const privateNotes = await this.detailValue("Note Private", true);
    const phones = [...new Set([...(await Promise.all(phoneLabels.map((label) => this.detailValue(label)))).filter(Boolean), ...additionalPhonesFromNotes(privateNotes)])];
    const emails = (await Promise.all(emailLabels.map((label) => this.detailValue(label)))).filter(Boolean);
    const provinceInPlace = birthPlaceRaw.match(/\(([A-Z]{2})\)\s*$/i)?.[1] ?? null;
    const birthPlace = birthPlaceRaw.replace(/\s*\([A-Z]{2}\)\s*$/i, "").trim() || null;
    /* Questa e' la lettura verificata: qualunque cosa dicesse la cache, ora
     * vale quello che c'e' scritto sulla scheda. */
    if (taxCode) this.personTaxCodes.set(crmRecordKey(personId), taxCode);
    else this.personTaxCodes.delete(crmRecordKey(personId));
    const snapshot: CrmPersonSnapshot = {
      id: personId,
      taxCode,
      firstName: firstName || null,
      lastName: lastName || null,
      fullName: firstName || lastName ? `${lastName} ${firstName}`.trim() : fullNameField || clientNameField,
      birthDate: isoDate(birthDate),
      birthPlace,
      birthProvince: birthProvinceRaw || provinceInPlace,
      phones,
      emails,
      privateNotes: privateNotes || null,
    };
    if (taxCode) this.verifiedPersonSnapshots.set(crmRecordKey(personId), {
      snapshot: structuredClone(snapshot),
      expiresAt: Date.now() + 120_000,
    });
    return snapshot;
  }

  /**
   * Dei collegamenti di un immobile serve solo il codice fiscale
   * dell'intestatario. Leggere l'intera scheda per un campo, e rileggerla a
   * ogni giro, era il costo che faceva girare l'import intorno alle stesse
   * pagine. La stabilita' richiesta e' la stessa della lettura completa.
   */
  private async readPersonTaxCode(personId: string): Promise<string> {
    const key = crmRecordKey(personId);
    const known = this.personTaxCodes.get(key);
    if (known) return known;
    await this.openPerson(personId);
    let value = "";
    let stable = 0;
    for (let check = 0; check < 50 && stable < 3; check += 1) {
      const current = await this.detailValue("Codice Fiscale");
      stable = current && current === value ? stable + 1 : 0;
      value = current;
      if (stable < 3) await this.pauseAwareWait(200);
    }
    if (value) this.personTaxCodes.set(key, value);
    return value;
  }

  async readPerson(personId: string, expectedTaxCode: string | null = null): Promise<CrmPersonSnapshot> {
    return this.readAction("Rilettura nominativo verificato", () => {
      const cached = this.verifiedPersonSnapshots.get(crmRecordKey(personId));
      if (cached && cached.expiresAt >= Date.now()
        && (!expectedTaxCode || canonicalTaxCode(cached.snapshot.taxCode) === canonicalTaxCode(expectedTaxCode))) {
        return Promise.resolve(structuredClone(cached.snapshot));
      }
      return this.readCurrentPerson(personId, expectedTaxCode);
    });
  }

  private async personSearchField(): Promise<Locator> {
    const route = new URL(this.page.url()).pathname;
    const listPage = [ACCOUNT_LIST, PROPERTY_LIST].some(pathname => route === pathname || route === `${pathname}/Default`);
    const recordPage = /^\/CRMImmobiliareLightning\/s\/(?:account|immobile)\/[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?(?:\/(?!(?:edit|new|clone|delete|merge)(?:\/|$))[^/]+)?\/?$/i.test(route);
    const search = this.page.locator('input[title="Search..."]').filter({ visible: true });
    // The global search is already mounted on a settled list/detail page.
    // Reusing it avoids rebuilding the entire Lightning shell per owner.
    // Never reuse a global-search result: an old zero must not confirm a new search.
    if ((listPage || recordPage) && await search.count() === 1
      && !await this.page.locator('[role="dialog"]:visible').count()
      && !await this.page.getByRole("button", { name: "Salva", exact: true }).filter({ visible: true }).count()
      && !await this.searchIsBusy()) return search;
    await this.navigate(ACCOUNT_LIST);
    return this.one(this.page.locator('input[title="Search..."]').filter({ visible: true }), "Barra di ricerca nominativi");
  }

  async searchPeopleByExactTaxCode(taxCode: string): Promise<CrmPersonSnapshot[]> {
    return this.readAction("Ricerca nominativo per codice fiscale", async () => {
      const expected = canonicalTaxCode(taxCode);
      const virtual = this.virtualPeople.get(expected);
      if (virtual) return [structuredClone(virtual)];
      const cached = this.personSearchCache.get(expected);
      if (cached) return structuredClone(cached);
      let requests: ReturnType<TecnocloudUiV2Port["watchSearchRequests"]> | null = null;
      try {
        const search = await this.personSearchField();
        await search.fill("");
        // The Lightning global-search component does not reliably update its
        // internal query from Playwright's atomic fill event. Real key events
        // are required, and its debounced lookup must settle before Enter.
        const typingRequests = this.watchSearchRequests();
        let typingStable = 0;
        try {
          // Keep real key events and the settling checks, without a fixed
          // 55ms pause after each character (880ms per 16-character CF).
          await search.pressSequentially(expected);
          for (let wait = 0; wait < 60 && typingStable < 3; wait += 1) {
            await this.assertSession();
            await this.assertSearchHealthy(typingRequests.failed());
            const ready = canonicalTaxCode(await search.inputValue()) === expected
              && !typingRequests.pending()
              && !(await this.searchIsBusy());
            typingStable = ready ? typingStable + 1 : 0;
            if (typingStable < 3) await this.pauseAwareWait(200);
          }
        } finally {
          typingRequests.stop();
        }
        if (typingStable < 3) {
          throw new ImportV2Error("Il CF non è rimasto stabile nella barra di ricerca", "transient_portal", {
            retryable: true,
            details: { action: "person-tax-code-input-unstable", expected },
          });
        }
        // Type-ahead requests have settled. Observe only requests started by
        // the submitted search so navigation does not turn an abort into an
        // apparent portal failure.
        requests = this.watchSearchRequests();
        await search.press("Enter");
        await this.page.waitForURL(/\/s\/global-search\//i, { timeout: 20_000 });
        const submittedTerm = decodeURIComponent(new URL(this.page.url()).pathname.match(/\/s\/global-search\/([^/?#]*)/i)?.[1] ?? "").trim();
        if (canonicalTaxCode(submittedTerm) !== expected) {
          throw new ImportV2Error("La ricerca CF è partita senza il codice fiscale confermato. Riprovo questo immobile senza fermare gli altri.", "transient_portal", { retryable: true });
        }
        // Lightning cambia periodicamente gli attributi interni dei risultati.
        // Il percorso del record e' l'unica prova stabile; il CF verra' comunque
        // riletto nella scheda prima di accettare il nominativo.
        // Lightning non espone sempre data-recordid sul link del risultato.
        // L'href Account e' sufficiente per raccogliere candidati: il record
        // viene comunque accettato soltanto dopo averne riletto il CF.
        const links = this.page.locator('a[href*="/s/account/"]').filter({ visible: true });
        let unique: Array<{ id: string; href: string }> = [];
        let signature = "";
        let stable = 0;
        let confirmedEmpty = false;
        let unconfirmedSettled = 0;
        for (let attempt = 0; attempt < 2 && stable < 3; attempt += 1) {
          for (let wait = 0; wait < 35 && stable < 3; wait += 1) {
            await this.assertSession();
            await this.assertSearchHealthy(requests.failed());
            const records = await links.evaluateAll((elements) => elements.flatMap((element) => {
              const href = element.getAttribute("href") ?? "";
              const id = element.getAttribute("data-recordid") ?? element.closest("[data-recordid]")?.getAttribute("data-recordid") ?? href.match(/\/s\/account\/([^/?#]+)/i)?.[1] ?? "";
              return id && !/^Account$/i.test(id) ? [{ id, href }] : [];
            }));
            unique = [...new Map(records.map((record) => [record.id, record])).values()];
            const emptyClients = this.page.getByText(/Clienti\s*[:(]?\s*0\s*\)?(?:\s*risultat[io])?\b/i).filter({ visible: true });
            const emptyMessages = this.page.getByText(/^(?:Nessun risultato|Non (?:sono stati trovati|è stato trovato|e stato trovato) risultat[io])/i).filter({ visible: true });
            const queryEmpty = (await emptyMessages.allTextContents()).some(message =>
              normalized(message).includes(expected) && !/\bIMMOBILI\b|\bRICHIESTE\b|\bATTIVITA\b/.test(normalized(message)));
            const ready = await this.page.getByText("Risultati di ricerca", { exact: false }).filter({ visible: true }).count() > 0;
            confirmedEmpty = (ready && await emptyClients.count() > 0) || queryEmpty;
            // Una richiesta Lightning di telemetria puo' restare aperta anche
            // quando il risultato e' gia' stabile. Conta solo lo spinner della
            // superficie, poi verifica ogni CF aprendo il record.
            // Uno zero non e' definitivo mentre la richiesta che puo' ancora
            // popolare i Clienti e' aperta. Un record visibile, invece, e'
            // prova sufficiente anche se Lightning tiene viva la telemetria.
            const busy = await this.searchIsBusy() || (!unique.length && requests.pending());
            // A rendered search page with no client proof, spinner, or pending
            // request is ambiguous. Retry this property promptly instead of
            // waiting through two full polling windows and timing out.
            unconfirmedSettled = ready && !busy && !unique.length && !confirmedEmpty
              ? unconfirmedSettled + 1 : 0;
            if (unconfirmedSettled >= 8) {
              throw new ImportV2Error(
                "La ricerca CF mostra una schermata ambigua senza risultati verificabili. Riprovo questo immobile.",
                "transient_portal", { retryable: true, details: { action: "person-tax-code-search-ambiguous" } },
              );
            }
            const currentSignature = busy ? "loading" : unique.length ? JSON.stringify(unique.map((record) => record.id).sort()) : confirmedEmpty ? "empty" : "loading";
            stable = currentSignature !== "loading" && currentSignature === signature ? stable + 1 : 0;
            signature = currentSignature;
            if (stable < 3) await this.pauseAwareWait(200);
          }
          if (stable >= 3) break;
          // Un solo recupero controllato: ricarica esattamente la stessa
          // ricerca CF, senza cambiare query e senza creare alcun nominativo.
          requests.stop();
          requests = this.watchSearchRequests();
          await this.page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
          signature = "";
          stable = 0;
        }
        if (stable < 3 || (!unique.length && !confirmedEmpty)) {
          throw new ImportV2Error(
            "La ricerca CF non ha ancora confermato né un nominativo né l'assenza di risultati. Riprovo questa ricerca senza fermare gli altri immobili.",
            "transient_portal",
            {
              retryable: true,
              details: {
                action: "person-tax-code-search-unconfirmed",
                visibleCandidates: unique.length,
                confirmedEmpty,
                requestPending: requests.pending(),
                searchBusy: await this.searchIsBusy(),
              },
            },
          );
        }
        const matches: CrmPersonSnapshot[] = [];
        for (const record of unique) {
          await this.page.goto(new URL(record.href, this.page.url()).toString(), { waitUntil: "domcontentloaded", timeout: 30_000 });
          const snapshot = await this.readCurrentPerson(record.id, expected);
          if (!canonicalTaxCode(snapshot.taxCode)) {
            throw new ImportV2Error("Il risultato della ricerca non espone un CF verificabile", "transient_portal", {
              retryable: true,
              details: { action: "person-result-tax-code-unverifiable", recordId: record.id, expected },
            });
          }
          if (canonicalTaxCode(snapshot.taxCode) === expected) matches.push(snapshot);
        }
        this.personSearchCache.set(expected, structuredClone(matches));
        return structuredClone(matches);
      } catch (error) {
        if (error instanceof ImportV2Error) throw error;
        await this.assertSession();
        throw new ImportV2Error("Ricerca CF non completata: riprovo questo immobile senza fermare gli altri.", "transient_portal", {
          retryable: true,
        });
      } finally { requests?.stop(); }
    });
  }

  private watchSearchRequests(expectedRecordId: string | null = null) {
    const pending = new Set<Request>();
    const inspections = new Set<Promise<void>>();
    const origin = new URL(this.page.url()).origin;
    let failed = false;
    let recordSeen = false;
    const started = (request: Request) => {
      if (["xhr", "fetch"].includes(request.resourceType()) && new URL(request.url()).origin === origin) pending.add(request);
    };
    const finished = (request: Request) => { pending.delete(request); };
    const failure = (request: Request) => {
      const reason = request.failure()?.errorText ?? "";
      // Lightning cancels superseded type-ahead calls and in-flight reads
      // during navigation. Those aborts are expected; a real network failure
      // remains fatal and the missing result is still caught by the stable
      // evidence checks below.
      if (pending.has(request) && !/ERR_ABORTED|NS_BINDING_ABORTED|ABORTED_BY_CLIENT/i.test(reason)) failed = true;
      finished(request);
    };
    const response = (response: import("playwright").Response) => {
      if (pending.has(response.request()) && response.status() >= 400) failed = true;
      if (!expectedRecordId || !pending.has(response.request()) || response.status() >= 400) return;
      const inspection = response.text()
        .then((body) => { if (body.includes(expectedRecordId.slice(0, 15))) recordSeen = true; })
        .catch(() => undefined)
        .then(() => undefined);
      inspections.add(inspection);
      void inspection.finally(() => inspections.delete(inspection));
    };
    this.page.on("request", started);
    this.page.on("requestfinished", finished);
    this.page.on("requestfailed", failure);
    this.page.on("response", response);
    return {
      pending: () => pending.size > 0,
      inspecting: () => inspections.size > 0,
      failed: () => failed,
      recordSeen: () => recordSeen,
      stop: () => {
        this.page.off("request", started);
        this.page.off("requestfinished", finished);
        this.page.off("requestfailed", failure);
        this.page.off("response", response);
      },
    };
  }

  private async searchIsBusy(): Promise<boolean> {
    return await this.page.locator('lightning-spinner:visible, .slds-spinner:visible, [role="progressbar"]:visible, [aria-busy="true"]:visible').count() > 0;
  }

  private filterButton(): Locator {
    return this.page.locator('button[title="Filters"], button[title="Filtri"], button[aria-label="Filters"], button[aria-label="Filtri"], button[title="Filtra"]')
      .or(this.page.getByRole("button", { name: /^(?:(?:Mostra|Apri|Nascondi)\s+)?(?:Filtri|Filters|Filtra)(?:\s+(?:immobili|di ricerca))?$/i }))
      .or(this.page.locator('button').filter({has:this.page.locator('svg[data-key="filterList"],lightning-icon[icon-name="utility:filterList"]')})).filter({ visible: true });
  }

  private async propertyFilterDrawerOpen(): Promise<boolean> {
    const trigger = this.filterButton();
    if (await trigger.count() === 1 && await trigger.getAttribute("aria-expanded") === "false") return false;
    const inputs = this.page.locator('lightning-input[c-queryviewerfilters_queryviewerfilters][data-index] input:visible');
    return inputs.evaluateAll(elements => elements.some(input => {
      const rect = input.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < window.innerWidth;
    }));
  }

  private async assertSearchHealthy(requestFailed: boolean, writeOutcomeUncertain = false): Promise<void> {
    const alerts = await this.page.locator('[role="alert"]:visible, .slds-notify_toast.slds-theme_error:visible').allTextContents();
    if (requestFailed || alerts.some(text => /errore|error|riprova|impossibile|non disponibile/i.test(text))) {
      if (writeOutcomeUncertain) {
        throw new ImportV2Error("Tecnocloud non ha confermato la scrittura: import in pausa senza ripetere il salvataggio.", "global_portal", { global: true });
      }
      throw new ImportV2Error("Tecnocloud non ha completato la ricerca: riprovo questo immobile senza fermare gli altri.", "transient_portal", { retryable: true });
    }
  }

  private async waitForCloudStable(
    requests: ReturnType<TecnocloudUiV2Port["watchSearchRequests"]>,
    label: string,
    maximumReads = 80,
  ): Promise<void> {
    let stable = 0;
    for (let read = 0; read < maximumReads && stable < 4; read += 1) {
      await this.assertSession();
      if (requests.failed()) {
        throw new ImportV2Error(`${label}: una richiesta Cloud non è stata completata`, "global_portal", { global: true });
      }
      const settled = !requests.pending() && !requests.inspecting() && !(await this.searchIsBusy());
      stable = settled ? stable + 1 : 0;
      if (stable < 4) await this.pauseAwareWait(250, false);
    }
    if (stable < 4) {
      throw new ImportV2Error(`${label}: Tecnocloud non ha concluso le richieste Cloud`, "global_portal", { global: true });
    }
  }

  private async waitForLookupEditable(component: Locator, input: Locator, label: string): Promise<void> {
    let stable = 0;
    for (let check = 0; check < 50 && stable < 2; check += 1) {
      const editable = await input.isEditable().catch(() => false)
        && await input.getAttribute("readonly") === null
        && await component.locator(".slds-combobox_container.slds-has-selection").count() === 0
        && !(await this.searchIsBusy());
      stable = editable ? stable + 1 : 0;
      if (stable < 2) await this.pauseAwareWait(160);
    }
    if (stable < 2) {
      throw new ImportV2Error(`${label}: il lookup non è tornato modificabile`, "transient_portal", { retryable: true });
    }
  }

  private invalidatePersonSearch(taxCode: string): void {
    this.personSearchCache.delete(canonicalTaxCode(taxCode));
  }

  private async fillPicklist(component: Locator, value: string, label: string): Promise<void> {
    const input = await this.one(component.locator('input[role="textbox"]').filter({ visible: true }), label);
    if (normalized(await input.inputValue()) === normalized(value)) return;
    await input.click();
    // Depending on LWC hydration, the listbox is sometimes portalled under
    // the page rather than remaining a DOM descendant of c-input-field.
    const options = this.page.locator('[role="option"]').filter({ visible: true });
    await options.first().waitFor({ state: "visible", timeout: 8_000 });
    const values = await options.allTextContents();
    const index = values.findIndex((candidate) => normalized(candidate) === normalized(value));
    if (index < 0) throw new ImportV2Error(`${label}: valore non disponibile`, "unsupported_case");
    await options.nth(index).click();
  }

  private async replaceInputValue(input: Locator, value: string, label: string): Promise<void> {
    await input.click();
    await input.press("Control+A");
    await input.press("Backspace");
    if (await input.inputValue()) await input.fill("");
    if (await input.inputValue()) {
      throw new ImportV2Error(`${label}: il valore precedente non e' stato eliminato`, "transient_portal", { retryable: true });
    }
    if (value) await input.fill(value);
    if (normalized(await input.inputValue()) !== normalized(value)) {
      throw new ImportV2Error(`${label}: il nuovo valore non e' rimasto nel campo`, "transient_portal", { retryable: true });
    }
  }

  private async clearPreferredPhone(): Promise<void> {
    const component = this.page.locator('c-picklist:has(label:text-is("Telefono Preferito"))').filter({ visible: true });
    if (await component.count() === 0) return;
    const exact = await this.one(component, "Telefono preferito");
    const input = exact.locator('input[role="textbox"]').filter({ visible: true });
    const button = exact.locator('button[role="combobox"]').filter({ visible: true });
    const trigger = await input.count() === 1 ? input : button;
    const current = await input.count() === 1
      ? await input.inputValue()
      : await button.first().innerText().catch(() => "");
    if (!current.trim() || /nessun|seleziona/i.test(current)) return;
    await (await this.one(trigger, "Telefono preferito")).click();
    const options = this.page.locator('[role="option"]').filter({ visible: true });
    await options.first().waitFor({ state: "visible", timeout: 8_000 });
    const labels = await options.allTextContents();
    const emptyIndex = labels.findIndex((candidate) => !normalized(candidate) || /NESSUN|SELEZIONA|VUOT/.test(normalized(candidate)));
    if (emptyIndex < 0) {
      throw new ImportV2Error("Telefono preferito: opzione vuota non disponibile", "unsupported_case");
    }
    await options.nth(emptyIndex).click();
    const retained = await input.count() === 1
      ? await input.inputValue()
      : await button.first().innerText().catch(() => "");
    if (retained.trim() && !/nessun|seleziona/i.test(retained)) {
      throw new ImportV2Error("Telefono preferito non azzerato", "transient_portal", { retryable: true });
    }
  }

  private async lookupRecordCandidates(options: Locator, expectedRecordId: string | null = null): Promise<LookupRecordCandidate[]> {
    return options.evaluateAll((elements, expectedId) => elements.map((element, index) => {
      const nodes = [element, ...Array.from(element.querySelectorAll("[data-item-id], [data-recordid], [data-id], a[href]"))];
      const knownValues = nodes.flatMap((node) => [
        node.getAttribute("data-item-id"),
        node.getAttribute("data-recordid"),
        node.getAttribute("data-id"),
        node.getAttribute("href")?.match(/\/s\/(?:account|comune|municipality)\/([^/?#]+)/i)?.[1] ?? null,
      ]).filter((value): value is string => Boolean(value));
      /* I lookup Cliente live usano anche attributi interni come data-value,
       * mentre quelli geografici usano data-item-id. Per una persona abbiamo
       * gia' l'id Salesforce verificato: cercarlo in qualunque attributo
       * dell'opzione e' piu' sicuro che scegliere fra omonimi per testo. */
      const allAttributeValues = [element, ...Array.from(element.querySelectorAll("*"))]
        .flatMap((node) => Array.from(node.attributes).map((attribute) => attribute.value));
      const idsInAttributes = [...knownValues, ...allAttributeValues]
        .flatMap((value) => value.match(/\b[A-Z0-9]{15}(?:[A-Z0-9]{3})?\b/gi) ?? []);
      /* Salesforce alterna liberamente la forma case-sensitive a 15 caratteri
       * e quella con checksum a 18. I primi 15 identificano lo stesso record. */
      const exactExpected = expectedId && idsInAttributes.find((value) =>
        value.slice(0, 15) === expectedId.slice(0, 15));
      const recordId = exactExpected ? expectedId! : knownValues.find((value) => /^[A-Z0-9]{15}(?:[A-Z0-9]{3})?$/i.test(value)) ?? "";
      /* c-unescaped-html e altri componenti LWC possono rendere il nome in
       * uno shadow root: textContent del role=option resta vuoto anche se la
       * riga e' perfettamente visibile. Acquisiamo anche testo composto e
       * label accessibili, senza dipendere dalla struttura interna corrente. */
      const directText = (element instanceof HTMLElement ? element.innerText : "").trim()
        || (element.textContent ?? "").trim();
      const shadowTextParts: string[] = [];
      const accessibleTextParts = [element.getAttribute("aria-label"), element.getAttribute("title")];
      for (const node of [element, ...Array.from(element.querySelectorAll("*"))]) {
        accessibleTextParts.push(node.getAttribute("aria-label"), node.getAttribute("title"));
        if (node.shadowRoot?.textContent) shadowTextParts.push(node.shadowRoot.textContent);
      }
      const fallbackParts = shadowTextParts.length ? shadowTextParts : accessibleTextParts;
      const text = (directText || [...new Set(fallbackParts
        .map((part) => (part ?? "").replace(/\s+/g, " ").trim())
        .filter(Boolean))].join(" ")).replace(/\s+/g, " ").trim();
      return { index, recordId, text };
    }), expectedRecordId);
  }

  private async clickPersonLookupCandidate(option: Locator, expectedRecordId: string): Promise<void> {
    /* Il gestore del lookup live e' normalmente agganciato alla riga visibile,
     * anche quando l'ID sta su un figlio. Cliccare direttamente quel figlio
     * saltava a intermittenza il gestore della riga. Proviamo prima l'opzione
     * reale e usiamo il nodo-ID solo come recupero se il menu resta aperto. */
    await option.click({ timeout: 2_500 }).catch(async () => option.click({ force: true }));
    await this.pauseAwareWait(240);
    if (!(await option.isVisible().catch(() => false))) return;

    const descendants = option.locator("*");
    const matchingIndexes = await descendants.evaluateAll((nodes, expected) => nodes.flatMap((node, index) => {
      const values = Array.from(node.attributes).map((attribute) => attribute.value);
      const matches = values.some((value) => (value.match(/\b[A-Z0-9]{15}(?:[A-Z0-9]{3})?\b/gi) ?? [])
        .some((recordId) => recordId.slice(0, 15) === String(expected).slice(0, 15)));
      return matches ? [index] : [];
    }), expectedRecordId);
    if (matchingIndexes.length === 1) {
      await descendants.nth(matchingIndexes[0]!).click({ timeout: 2_500 }).catch(async () =>
        descendants.nth(matchingIndexes[0]!).click({ force: true }));
    }
  }

  private async lookupIsBusy(component: Locator): Promise<boolean> {
    return await component.locator('lightning-spinner:visible, .slds-spinner:visible, [role="progressbar"]:visible, [aria-busy="true"]:visible').count() > 0;
  }

  private async fillLookupRecord(
    component: Locator,
    input: Locator,
    value: string,
    province: string | null,
    label: string,
    removeLabel: string,
  ): Promise<void> {
    const committed = async () => lookupCommitConfirmed({
      value: await input.inputValue(), expected: value,
      visibleOptionCount: 0, optionMarkedSelected: false,
      readonly: await input.getAttribute("readonly") !== null,
      hasSelectionClass: await component.locator(".slds-combobox_container.slds-has-selection").count() === 1,
      dependentFieldsVisible: true,
    });
    if (await committed()) return;
    if (await input.getAttribute("readonly") !== null) {
      const remove = await this.one(component.locator('button[title="Remove selected option"]').filter({ visible: true }), removeLabel);
      await remove.click();
      await this.waitForLookupEditable(component, input, label);
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const requests = this.watchSearchRequests();
      try {
        await input.fill("");
        await input.pressSequentially(value, { delay: 55 });
        const options = component.locator('[role="option"]').filter({ visible: true });
        let selected: LookupRecordCandidate | null = null;
        let previousSignature = "";
        let stableReads = 0;
        for (let wait = 0; wait < 50 && stableReads < 2; wait += 1) {
          await this.pauseAwareWait(200);
          const candidates = await this.lookupRecordCandidates(options);
          const candidate = chooseLookupRecordCandidate(candidates, value, province);
          const signature = JSON.stringify(candidates.map((item) => [item.recordId, normalized(item.text)]));
          const busy = await this.lookupIsBusy(component);
          if (candidate && !busy && signature === previousSignature) stableReads += 1;
          else stableReads = 0;
          previousSignature = signature;
          selected = candidate;
        }
        await this.assertSearchHealthy(requests.failed());
        if (!selected || stableReads < 2) continue;

        const freshCandidates = await this.lookupRecordCandidates(options);
        const fresh = chooseLookupRecordCandidate(freshCandidates, value, province);
        if (!fresh || fresh.recordId !== selected.recordId) continue;
        await options.nth(fresh.index).click();
        let stableCommitReads = 0;
        for (let check = 0; check < 50 && stableCommitReads < 2; check += 1) {
          const selectionCommitted = await committed();
          const busy = await this.lookupIsBusy(component);
          stableCommitReads = selectionCommitted && !busy ? stableCommitReads + 1 : 0;
          if (stableCommitReads < 2) await this.pauseAwareWait(160);
        }
        await this.assertSearchHealthy(requests.failed());
        if (stableCommitReads >= 2) return;
      } finally {
        requests.stop();
      }
    }
    throw new ImportV2Error(`${label} digitato ma il record del menu non è stato selezionato`, "transient_portal", {
      retryable: true,
      details: { expectedPlace: value, expectedProvince: province },
    });
  }

  private async fillPersonLookup(
    component: Locator,
    input: Locator,
    personId: string,
    searchTerms: string[],
    dependentFields: Locator,
    minimumDependentFields: number,
    label: string,
    expectedPhones: string[] = [],
  ): Promise<void> {
    const terms = searchTerms.filter(Boolean);
    if (!terms.length) throw new ImportV2Error(`${label}: nessun testo di ricerca utilizzabile`, "invalid_source");
    /* Il lookup live mostra al massimo 20 account ordinati per Name. Un
     * nominativo gia' verificato per CF puo' quindi esistere ma non comparire
     * mai nel menu (caso osservato su Via Domenico Urbano). c-lookup espone
     * `value` come API pubblica e usa proprio l'id Salesforce, come il lookup
     * Immobile gia' valorizzato nello stesso modulo. Preferiamo quindi l'id
     * deterministico; la rilettura completa delle quote dopo il salvataggio
     * resta la prova autorevole che il collegamento sia quello corretto. */
    const directRequests = this.watchSearchRequests(personId);
    try {
      await component.evaluate((element, id) => {
        const recordId = String(id);
        (element as HTMLElement & { value?: string }).value = recordId;
        /* Assegnare la public property aggiorna la pill del lookup; il form
         * padre abilita Ruolo/Quota soltanto dopo lo stesso evento `change`
         * emesso da una selezione utente reale. */
        element.dispatchEvent(new CustomEvent("change", {
          detail: { value: recordId, item: { Id: recordId } },
          bubbles: true,
          composed: true,
        }));
      }, personId);
      let stableDirectCommit = 0;
      for (let check = 0; check < 12 && stableDirectCommit < 2; check += 1) {
        const selectedId = await component.evaluate((element) =>
          String((element as HTMLElement & { value?: string }).value ?? ""));
        const committed = sameCrmRecordId(selectedId, personId)
          && await input.getAttribute("readonly") !== null
          && await component.locator(".slds-combobox_container.slds-has-selection").count() === 1
          && await dependentFields.count() >= minimumDependentFields
          && !(await this.lookupIsBusy(component));
        stableDirectCommit = committed ? stableDirectCommit + 1 : 0;
        if (stableDirectCommit < 2) await this.pauseAwareWait(160);
      }
      await this.assertSearchHealthy(directRequests.failed());
      if (stableDirectCommit >= 2) return;
    } finally {
      directRequests.stop();
    }
    let termIndex = 0;
    let everProposed = false;
    for (let attempt = 0; attempt < terms.length; attempt += 1) {
      const searchValue = terms[Math.min(termIndex, terms.length - 1)]!;
      const selected = await component.locator(".slds-combobox_container.slds-has-selection").count() > 0;
      const editable = await input.isEditable().catch(() => false);
      if (selected || !editable || await input.getAttribute("readonly") !== null) {
        const remove = await this.one(component.locator('button[title="Remove selected option"]').filter({ visible: true }), `Rimuovi ${label}`);
        await remove.click();
        await this.waitForLookupEditable(component, input, label);
      }

      const requests = this.watchSearchRequests(personId);
      try {
        await input.fill("");
        await input.pressSequentially(searchValue, { delay: 75 });
        const options = component.locator('[role="option"]').filter({ visible: true });
        let optionIndex: number | null = null;
        let signature = "";
        let stableOptions = 0;
        let stableEmpty = 0;
        for (let wait = 0; wait < 50 && stableOptions < 2 && stableEmpty < 3; wait += 1) {
          await this.pauseAwareWait(200);
          const candidates = await this.lookupRecordCandidates(options, personId);
          const selected = choosePersonLookupCandidate(candidates, personId, searchValue, expectedPhones, requests.recordSeen());
          const currentSignature = JSON.stringify(candidates.map((candidate) => [candidate.recordId, normalized(candidate.text)]));
          /* Un ID CRM esatto nel DOM e' gia' una risposta deterministica. Non
           * aspettare XHR Lightning estranei o persistenti; per il fallback
           * senza ID, invece, attendere che la risposta sia stata ispezionata
           * e che il menu non stia ancora ricevendo risultati. */
          const exactDomMatch = selected !== null && sameCrmRecordId(selected.recordId, personId);
          const cloudFallbackSettled = !requests.pending() && !requests.inspecting();
          const ready = selected !== null && (exactDomMatch || cloudFallbackSettled) && !(await this.lookupIsBusy(component));
          const confirmedEmpty = selected === null && candidates.length > 0 && cloudFallbackSettled && !(await this.lookupIsBusy(component));
          stableOptions = ready && currentSignature === signature ? stableOptions + 1 : 0;
          stableEmpty = confirmedEmpty && currentSignature === signature ? stableEmpty + 1 : 0;
          signature = currentSignature;
          optionIndex = selected?.index ?? null;
        }
        await this.assertSearchHealthy(requests.failed());
        if (optionIndex == null || stableOptions < 2) {
          /* Con questo ordine il gestionale non ha proposto il record: il
           * tentativo successivo prova l'ordine opposto invece di ripetere
           * la stessa ricerca. */
          if (termIndex < terms.length - 1) termIndex += 1;
          continue;
        }
        everProposed = true;

        const candidates = await this.lookupRecordCandidates(options, personId);
        const fresh = choosePersonLookupCandidate(candidates, personId, searchValue, expectedPhones, requests.recordSeen());
        if (!fresh || fresh.index !== optionIndex) continue;
        // Re-resolve the stable option, then click the exact nested ID node
        // when Lightning exposes one.
        await this.clickPersonLookupCandidate(options.nth(optionIndex), personId);

        let stableCommit = 0;
        for (let check = 0; check < 60 && stableCommit < 2; check += 1) {
          const committed = await input.getAttribute("readonly") !== null
            && await component.locator(".slds-combobox_container.slds-has-selection").count() === 1
            && await dependentFields.count() >= minimumDependentFields
            && !(await this.lookupIsBusy(component));
          stableCommit = committed ? stableCommit + 1 : 0;
          if (stableCommit < 2) await this.pauseAwareWait(160);
        }
        await this.assertSearchHealthy(requests.failed());
        if (stableCommit >= 2) return;
      } finally {
        requests.stop();
      }
    }
    throw new ImportV2Error(
      everProposed
        ? `${label}: il record CRM esatto è visibile ma la selezione non viene confermata`
        : `${label}: il record verificato non è ancora disponibile nell'indice del lookup`,
      "transient_portal",
      { retryable: everProposed, details: { searchTerms: terms, lookupIndexPending: !everProposed } },
    );
  }

  private async fillBirthPlace(value: string, province: string | null): Promise<void> {
    const component = await this.one(this.page.locator('c-lookup:has(label:text-is("Luogo Di Nascita"))').filter({ visible: true }), "Lookup luogo di nascita");
    const lookup = await this.one(component.locator('input[placeholder="Cerca"]').filter({ visible: true }), "Luogo di nascita");
    await this.fillLookupRecord(component, lookup, value, province, "Luogo di nascita", "Rimuovi luogo di nascita");
  }

  private async fillPersonFields(desired: PersonWriteModel, editing: boolean): Promise<boolean> {
    const values: Array<[string, Locator, string]> = [
      ["Nome", this.page.locator('.slds-form-element:has(label:text-is("Nome")) input').filter({ visible: true }), desired.firstName],
      ["Cognome", this.page.locator('.slds-form-element:has(label:has-text("Cognome")) input').filter({ visible: true }), desired.lastName],
      ["Codice Fiscale", this.page.getByLabel("Codice Fiscale", { exact: true }).filter({ visible: true }), desired.taxCode],
    ];
    for (const [label, locator, value] of values) {
      if (!value) continue;
      const input = await this.one(locator, label);
      if (await input.inputValue() !== value) await input.fill(value);
    }

    const gender = Number(desired.taxCode.slice(9, 11)) > 40 ? "F" : "M";
    const genderComponent = this.page.locator('c-picklist:has(label:text-is("Sesso"))').filter({ visible: true });
    if (await genderComponent.count() === 1) await this.fillPicklist(genderComponent, gender, "Sesso");
    if (desired.birthDate) {
      const date = this.page.locator('c-input-date-time:has(label:text-is("Data Di Nascita")) input').filter({ visible: true });
      const input = await this.one(date, "Data di nascita");
      await input.fill(uiDate(desired.birthDate));
    }
    if (desired.birthPlace) {
      await this.fillBirthPlace(desired.birthPlace, desired.birthProvince);
      const birthPlace = this.page.locator('c-lookup:has(label:text-is("Luogo Di Nascita")) input[placeholder="Cerca"]').filter({ visible: true });
      const retained = normalized(await birthPlace.inputValue()).replace(/[’']/g, "").startsWith(normalized(desired.birthPlace).replace(/[’']/g, ""));
      if (!retained) {
        throw new ImportV2Error("Luogo di nascita non confermato dal lookup", "transient_portal", { retryable: true });
      }
    }

    const phoneFields = new Map<PhoneFieldLabel, Locator>();
    for (const label of PHONE_FIELD_LABELS) {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const field = this.page.getByLabel(new RegExp(`^\\s*${escaped}\\s*$`, "i")).filter({ visible: true });
      if (await field.count() === 1) phoneFields.set(label, field.first());
    }
    const phoneAssignment = assignPhonesToAvailableFields(desired.phones, [...phoneFields.keys()]);
    for (const label of PHONE_FIELD_LABELS) {
      const field = phoneFields.get(label);
      const value = phoneAssignment.values[label];
      if (field) await this.replaceInputValue(field, value, label);
    }
    await this.clearPreferredPhone();
    const emailLabels = ["Email", "Email Secondaria"];
    for (const [index, label] of emailLabels.entries()) {
      const field = this.page.getByLabel(label, { exact: true }).filter({ visible: true });
      if (await field.count() === 1) await field.fill(desired.emails[index] ?? "");
      else if (desired.emails[index]) throw new ImportV2Error(`Campo ${label} non disponibile`, "transient_portal", { retryable: true });
    }
    const notes = this.page.getByLabel(/Note Private/i).filter({ visible: true });
    const hasNotes = await notes.count() === 1;
    if (phoneAssignment.overflow.length && !hasNotes && editing) throw new ImportV2Error("Recapiti aggiuntivi da conservare ma campo Note private non disponibile", "transient_portal", { retryable: true });
    if (hasNotes) {
      const before = await notes.inputValue();
      const merged = mergePrivateNotes(before, desired.privateNotes);
      const value = notesWithAdditionalPhones(merged, phoneAssignment.overflow) ?? "";
      if (value !== before) await notes.fill(value);
    } else if (desired.privateNotes && editing) throw new ImportV2Error("Campo Note private non disponibile", "unsupported_case");
    return !hasNotes && Boolean(desired.privateNotes || phoneAssignment.overflow.length);
  }

  private mergeDialog(): Locator {
    return this.page.locator('[role="dialog"]:visible').filter({ hasText: /Merge dei campi|Riconcilia/i }).last();
  }

  private async visibleMergeDialog(): Promise<Locator | null> {
    const named = this.mergeDialog();
    if (await named.count()) return named;
    // On Lightning the dialog wrapper may expose only "Nominativo" while
    // the merge fields live in separate component roots.
    const master = this.page.locator('input[type="radio"][value="master"]').filter({ visible: true });
    const slave = this.page.locator('input[type="radio"][value="slave"]').filter({ visible: true });
    const ready = this.page.getByText(/Tutti i campi sono stati riconciliati/i).filter({ visible: true });
    if ((!(await master.count()) || !(await slave.count())) && !(await ready.count())) return null;
    const dialogs = this.page.locator('[role="dialog"]:visible');
    if (await dialogs.count() === 1) return dialogs;
    const person = dialogs.filter({ hasText: /Nominativo/i });
    if (await person.count() === 1) return person;
    throw new ImportV2Error("Finestra di riconciliazione non univoca", "verification_failed");
  }

  private async resolveVisibleMerge(): Promise<string> {
    const dialog = await this.visibleMergeDialog();
    if (!dialog) throw new ImportV2Error("Finestra di riconciliazione non disponibile", "verification_failed");
    /* I campi del merge vivono in shadow root separati dal <section
     * role=dialog>; inoltre i radio nativi misurano 1x1 px e il vecchio
     * riconoscimento geometrico li scartava. `master` è il contratto semantico
     * della colonna sinistra osservato sul portale reale. */
    const leftOptions = this.page.locator('input[type="radio"][value="master"]').filter({ visible: true });
    const rightOptions = this.page.locator('input[type="radio"][value="slave"]').filter({ visible: true });
    const ready = this.page.getByText(/Tutti i campi sono stati riconciliati/i).filter({ visible: true });
    const blocked = this.page.getByText(/Non si può procedere|Non è possibile procedere/i).filter({ visible: true });
    for (let wait = 0; !(await leftOptions.count()); wait += 1) {
      // The green reconciliation can open with both accordions collapsed.
      // Hidden/nonexistent radio controls are not a prerequisite to saving
      // a reconciliation the CRM already confirms as complete.
      if (await ready.count() && !(await blocked.count())) return this.saveReadyMerge(dialog);
      if (wait === 75) throw new ImportV2Error("Campi o conferma della riconciliazione non disponibili", "verification_failed", { retryable: true });
      await this.pauseAwareWait(200);
    }
    let signature = "";
    let stable = 0;
    let names: string[] = [];
    for (let wait = 0; wait < 40 && stable < 3; wait += 1) {
      const current = await leftOptions.evaluateAll((elements) => elements.map((element) => element.getAttribute("name") ?? ""));
      const currentSignature = JSON.stringify(current);
      stable = current.length > 0 && currentSignature === signature ? stable + 1 : 0;
      signature = currentSignature;
      names = current;
      if (stable < 3) await this.pauseAwareWait(200);
    }
    const rightNames = await rightOptions.evaluateAll((elements) => elements.map((element) => element.getAttribute("name") ?? ""));
    if (stable < 3 || !names.length || names.some((name) => !name) || new Set(names).size !== names.length
      || rightNames.length !== names.length || rightNames.some((name) => !names.includes(name))) {
      throw new ImportV2Error("Campi sinistri del merge non stabilizzati o non univoci", "verification_failed", { retryable: true });
    }
    let confirmed = false;
    for (let pass = 0; pass < 3 && !confirmed; pass++) {
      for (const name of names) {
        // Resolve again after every Lightning rerender. The name remains
        // stable even when the grid changes its ordering.
        const radio = leftOptions.and(this.page.locator(`input[name=${JSON.stringify(name)}]`));
        if (await radio.count() !== 1) throw new ImportV2Error("Campo della riconciliazione non univoco", "verification_failed");
        // Also notify the portal for an initially selected master: its model
        // may not have reconciled that field yet.
        if (await radio.isChecked()) {
          if (pass === 0) await radio.click({ force: true });
        } else {
          // Keyboard activation targets the native radio even when its 1px
          // hit area is overlapped by the neighbouring Lightning label.
          await radio.press("Space");
        }
        for (let wait = 0; wait < 10 && !(await radio.isChecked()); wait++) await this.pauseAwareWait(100);
      }
      let stableSelection = 0;
      for (let wait = 0; wait < 15 && stableSelection < 3; wait++) {
        const selected = await leftOptions.evaluateAll(elements => elements.flatMap(element => {
          const input = element as HTMLInputElement;
          return input.checked ? [input.name] : [];
        }));
        stableSelection = selected.length === names.length && names.every(name => selected.includes(name)) ? stableSelection + 1 : 0;
        if (stableSelection < 3) await this.pauseAwareWait(200);
      }
      confirmed = stableSelection === 3;
    }
    if (!confirmed) {
      throw new ImportV2Error("Non tutte le opzioni sinistre del merge risultano selezionate", "verification_failed", { retryable: true });
    }
    return this.saveReadyMerge(dialog);
  }

  private async saveReadyMerge(dialog: Locator): Promise<string> {
    const blocked = this.page.getByText(/Non si può procedere|Non è possibile procedere/i).filter({ visible: true });
    const ready = this.page.getByText(/Tutti i campi sono stati riconciliati/i).filter({ visible: true });
    const scopedSave = dialog.getByRole("button", { name: "Salva", exact: true }).filter({ visible: true });
    const globalSave = this.page.getByRole("button", { name: "Salva", exact: true }).filter({ visible: true });
    let save: Locator | null = null;
    for (let wait = 0; wait < 75; wait += 1) {
      // Prefer the modal's button: the underlying edit form can still expose
      // its own visible Salva. Never choose one by document order.
      save = await scopedSave.count() === 1 ? scopedSave : await globalSave.count() === 1 ? globalSave : null;
      if (await ready.count() && !(await blocked.count()) && save && await save.isEnabled()) break;
      if (wait === 74) throw new ImportV2Error("Tecnocloud non ha autorizzato il salvataggio della riconciliazione", "verification_failed", { retryable: true });
      await this.pauseAwareWait(200);
    }
    if (!save) throw new ImportV2Error("Salva della riconciliazione non univoco", "verification_failed");
    const saveRequests = this.watchSearchRequests();
    try {
      await save.click();
      await dialog.waitFor({ state: "hidden", timeout: 20_000 });
      await this.waitForCloudStable(saveRequests, "Salvataggio riconciliazione nominativo");
      return this.waitForPersonRecord();
    } finally {
      saveRequests.stop();
    }
  }

  private async savePersonForm(): Promise<{ personId: string; merged: boolean }> {
    const save = await this.one(this.page.getByRole("button", { name: "Salva", exact: true }).filter({ visible: true }), "Salva nominativo");
    const taxCodeField = this.page.getByLabel("Codice Fiscale", { exact: true }).filter({ visible: true });
    const pendingRequests = new Set<Request>();
    const origin = new URL(this.page.url()).origin;
    const started = (request: Request) => {
      if (["xhr", "fetch"].includes(request.resourceType()) && new URL(request.url()).origin === origin) pendingRequests.add(request);
    };
    const finished = (request: Request) => { pendingRequests.delete(request); };
    this.page.on("request", started);
    this.page.on("requestfinished", finished);
    this.page.on("requestfailed", finished);
    let result: "merge" | "saved" | null = null;
    try {
      await save.click();
      let settledSince = 0;
      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline) {
        if (await this.visibleMergeDialog()) { result = "merge"; break; }
        const pending = pendingRequests.size > 0 || await taxCodeField.count() > 0
          || await this.page.locator('[role="dialog"]:visible, lightning-spinner:visible, [role="progressbar"]:visible').count() > 0;
        const onRecord = Boolean(recordIdFromUrl(this.page.url(), "account"));
        // The URL of an edited account is already a record before saving.
        // Wait for a stable detail view, giving the deferred merge time to mount.
        if (!pending && onRecord && await this.detailValue("Codice Fiscale")) {
          settledSince ||= Date.now();
          if (Date.now() - settledSince >= 1_500) { result = "saved"; break; }
        } else settledSince = 0;
        await this.pauseAwareWait(200, false);
      }
      if (!result) throw new ImportV2Error("Esito del salvataggio nominativo non confermato", "verification_failed", { retryable: true });
    } catch (error) {
      const messages = actionablePersonValidationMessages(
        await this.page.locator('.slds-form-element__help:visible, [role="alert"]:visible').allTextContents(),
      );
      const body = normalized(await this.page.locator("body").innerText().catch(() => ""));
      if (body.includes("CODICE FISCALE NON COERENTE")) {
        throw new ImportV2Error("Tecnocloud rifiuta il codice fiscale rispetto ai dati anagrafici", "invalid_source", {
          details: { validationMessages: messages },
        });
      }
      if (messages.length) {
        throw new ImportV2Error("Tecnocloud non ha accettato il modulo nominativo", "verification_failed", {
          retryable: true,
          details: { validationMessages: messages },
        });
      }
      throw error;
    } finally {
      this.page.off("request", started);
      this.page.off("requestfinished", finished);
      this.page.off("requestfailed", finished);
    }
    if (result === "merge") return { personId: await this.resolveVisibleMerge(), merged: true };
    return { personId: await this.waitForPersonRecord(), merged: false };
  }

  private async openPersonCreateForm(): Promise<void> {
    await this.navigate(ACCOUNT_LIST);
    const launcher = await this.one(this.page.locator("c-spotlight .icon_container").filter({ visible: true }), "Comando Nuovo");
    await launcher.click();
    const item = await this.one(this.page.locator('c-spotlight li.element:has-text("Nominativo")').filter({ visible: true }), "Voce Nominativo");
    await item.click();
    await this.page.getByLabel("Nome", { exact: true }).filter({ visible: true }).waitFor({ state: "visible", timeout: 15_000 });
  }

  private async openPersonEditForm(personId: string): Promise<void> {
    await this.openPerson(personId);
    await this.reactivateCurrentPersonIfArchived();
    const triggers = this.page.locator("button.inline-edit-trigger").filter({ visible: true });
    await triggers.first().waitFor({ state: "visible", timeout: 15_000 });
    if (!(await triggers.count())) throw new ImportV2Error("Modifica nominativo non disponibile", "transient_portal", { retryable: true });
    await triggers.first().click();
    await this.page.getByLabel("Codice Fiscale", { exact: true }).filter({ visible: true }).waitFor({ state: "visible", timeout: 10_000 });
  }

  async createPerson(desired: PersonWriteModel): Promise<CrmPersonSnapshot> {
    return this.action("Creazione nominativo", async () => {
      this.invalidatePersonSearch(desired.taxCode);
      if (this.dryRun) {
        const person: CrmPersonSnapshot = { id: `dry-person-${desired.taxCode}`, ...desired };
        this.virtualPeople.set(canonicalTaxCode(desired.taxCode), person);
        return structuredClone(person);
      }
      await this.openPersonCreateForm();
      const notesDeferred = await this.fillPersonFields(desired, false);
      const saved = await this.savePersonForm();
      if (notesDeferred) {
        await this.openPersonEditForm(saved.personId);
        await this.fillPersonFields(desired, true);
        await this.savePersonForm();
      }
      return this.readCurrentPerson(saved.personId, desired.taxCode, desired);
    });
  }

  async overwritePerson(personId: string, desired: PersonWriteModel): Promise<CrmPersonSnapshot> {
    return this.action("Aggiornamento nominativo", async () => {
      this.invalidatePersonSearch(desired.taxCode);
      this.verifiedPersonSnapshots.delete(crmRecordKey(personId));
      if (this.dryRun) {
        const person: CrmPersonSnapshot = { id: personId, ...desired };
        this.virtualPeople.set(canonicalTaxCode(desired.taxCode), person);
        return structuredClone(person);
      }
      await this.openPersonEditForm(personId);
      await this.fillPersonFields(desired, true);
      const saved = await this.savePersonForm();
      return this.readCurrentPerson(saved.personId, desired.taxCode, desired);
    });
  }

  async mergePeople(request: MergeRequest): Promise<CrmPersonSnapshot> {
    return this.action("Merge nominativi", async () => {
      if (request.fieldSelection !== "all_left") throw new ImportV2Error("Il merge V2 richiede tutte le opzioni sinistre", "invalid_source");
      this.invalidatePersonSearch(request.taxCode);
      /* Un merge fonde due identita': i codici fiscali gia' letti possono
       * riferirsi a una scheda che non esiste piu'. */
      this.personTaxCodes.clear();
      this.verifiedPersonSnapshots.clear();
      if (this.dryRun) {
        const person: CrmPersonSnapshot = { id: request.canonicalPersonId, ...request.desired };
        this.virtualPeople.set(canonicalTaxCode(request.taxCode), person);
        return structuredClone(person);
      }
      await this.openPersonEditForm(request.canonicalPersonId);
      await this.fillPersonFields(request.desired, true);
      const saved = await this.savePersonForm();
      if (!saved.merged) throw new ImportV2Error("Il salvataggio non ha aperto il merge atteso", "verification_failed", { retryable: true });
      return this.readCurrentPerson(saved.personId, request.taxCode, request.desired);
    });
  }

  private propertyUrl(propertyId: string): string {
    return this.url(`${CRM_ROOT}/immobile/${encodeURIComponent(propertyId)}`);
  }

  private async openProperty(propertyId: string): Promise<void> {
    if (!sameCrmRecordId(recordIdFromUrl(this.page.url(), "immobile"), propertyId)) {
      await this.page.goto(this.propertyUrl(propertyId), { waitUntil: "commit", timeout: 30_000 });
    }
    await this.assertSession();
    await this.page.getByText("Indirizzo Completo Immobile", { exact: false }).filter({ visible: true }).first().waitFor({ state: "visible", timeout: 20_000 });
  }

  private async waitForPropertyRecord(): Promise<string> {
    await this.page.waitForURL((url) => Boolean(recordIdFromUrl(url.toString(), "immobile")), { timeout: 25_000 });
    const id = recordIdFromUrl(this.page.url(), "immobile");
    if (!id) throw new ImportV2Error("Identificativo immobile non disponibile dopo il salvataggio", "verification_failed", { retryable: true });
    return id;
  }

  private async readCadastralIdentity(): Promise<CadastralIdentity> {
    const [urbanSection, sheet, parcel, parcelDenomination, subaltern, income] = await Promise.all([
      this.detailValue("Catasto Sezione Urbana"), this.detailValue("Catasto Foglio"),
      this.detailValue("Catasto Particella"), this.detailValue("Catasto Denom Particella"),
      this.detailValue("Catasto Subalterno"), this.detailValue("Catasto Rendita"),
    ]);
    return {
      urbanSection: urbanSection || null,
      sheet,
      parcel,
      parcelDenomination: parcelDenomination || null,
      subaltern,
      income: decimalValue(income),
    };
  }

  private async readPropertySummary(propertyId: string, displayName = ""): Promise<CrmPropertySummary> {
    // The search result may expose the actual IM/NT/IN code outside h1/h2.
    // Capture only links to this exact record, never related records on the page.
    const labels=await this.page.locator('a[href]').evaluateAll((nodes,id)=>nodes.filter(node=>(node.getAttribute('href')??'').includes(id)).map(node=>node.textContent??''),propertyId.slice(0,15));
    await this.openProperty(propertyId);
    // The header mounts before the cadastral detail block. Reading it at that
    // point used to turn a matching record into a snapshot with empty fields.
    await this.page.locator("label").filter({ hasText: /^\s*Catasto Foglio\s*$/i }).filter({ visible: true })
      .first().waitFor({ state: "visible", timeout: 15_000 });
    const addressField = this.page.locator('li.slds-page-header__detail-block:has(.slds-text-title:has-text("Indirizzo Completo Immobile")) c-output-field').filter({ visible: true });
    const [fullAddress, civicLetter] = await Promise.all([
      addressField.count().then((count) => count ? addressField.first().innerText() : this.detailValue("Indirizzo Completo Immobile")),
      this.detailValue("Lettera"),
    ]);
    const headingField = this.page.locator("h1:visible, h2:visible").first();
    // A Lightning card need not expose an h1/h2. Optional decoration must not
    // spend the default 30-second locator timeout on every matching record.
    const heading = displayName || (await headingField.count() ? await headingField.innerText() : fullAddress);
    const registryLabels = this.page.locator("label").filter({ hasText: /^\s*Importato da visura\s*$/i });
    let importedFromRegistry = false;
    if (await registryLabels.count() === 1) {
      const row = registryLabels.first().locator("xpath=../..");
      const checkbox = row.locator('input[type="checkbox"]');
      const accessible = row.locator('[role="checkbox"][aria-checked]');
      if (await checkbox.count() === 1) importedFromRegistry = await checkbox.isChecked();
      else if (await accessible.count() === 1) importedFromRegistry = await accessible.getAttribute("aria-checked") === "true";
      else importedFromRegistry = /^(?:si|sì|true|vero|yes)$/i.test((await this.detailValue("Importato da visura")).trim());
    } else importedFromRegistry = await this.page.getByText("Importato da visura", { exact: true }).filter({ visible: true }).count() > 0;
    return {
      recordKind: crmRecordKind(heading, ...labels, await this.detailValue("Tipo record"), await this.detailValue('Tipo di record'),await this.detailValue('Record Type'),
        await this.page.title(), await this.detailValue('Codice Immobile'),await this.detailValue('Nome Immobile'),
        await this.page.locator('.slds-page-header:visible,.slds-page-header__title:visible,[data-record-name]:visible').allInnerTexts().then(rows=>rows.join(' '))),
      id: propertyId,
      displayName: heading.replace(/\s+/g, " ").trim(),
      fullAddress: fullAddress || null,
      civicLetter: civicLetter || null,
      cadastral: await this.readCadastralIdentity(),
      importedFromRegistry,
    };
  }

  /** Costruisce l'inventario Cloud dalla normale pagina Immobili residenziali. */
  async listPropertiesByStreet(
    street: string,
    onProgress?: (progress: { phase: "loading" | "reading"; current: number; total: number }) => void,
  ): Promise<CrmPropertySummary[]> {
    return this.readAction("Inventario immobili della via", async () => {
      const requested = street.replace(/\s+/g, " ").trim();
      if (requested.length < 4) throw new ImportV2Error("Via non valida per la ricerca Cloud", "invalid_source");
      await this.navigate(PROPERTY_SEARCH);
      const view = this.page.locator('input[placeholder="--- Seleziona ---"]').filter({ visible: true }).first();
      await view.waitFor({ state: "visible", timeout: 20_000 });
      let viewStable = 0;
      let viewValue = "";
      for (let wait = 0; wait < 60 && viewStable < 3; wait += 1) {
        const current = await view.inputValue();
        const ready = Boolean(current.trim()) && !(await this.searchIsBusy());
        viewStable = ready && current === viewValue ? viewStable + 1 : 0;
        viewValue = current;
        if (viewStable < 3) await this.pauseAwareWait(200);
      }
      if (viewStable < 3) throw new ImportV2Error("La vista immobili non ha terminato il caricamento", "transient_portal", { retryable: true });
      if (!normalized(viewValue).includes("IMMOBILI RESIDENZIALI")) {
        const residential = this.page.locator('[role="option"]').filter({ hasText: /^\s*•?\s*Immobili residenziali\s*$/i }).filter({ visible: true });
        let selected: Locator | null = null;
        for (let attempt = 0; attempt < 3 && !selected; attempt += 1) {
          await view.click({ force: true });
          selected = await residential.first().waitFor({ state: "visible", timeout: 5_000 }).then(() => residential.first()).catch(() => null);
        }
        if (!selected) throw new ImportV2Error("Vista Immobili residenziali non disponibile", "transient_portal", { retryable: true });
        await selected.click({ force: true });
        for (let wait = 0; wait < 40 && !normalized(await view.inputValue()).includes("IMMOBILI RESIDENZIALI"); wait += 1) await this.pauseAwareWait(200);
        if (!normalized(await view.inputValue()).includes("IMMOBILI RESIDENZIALI")) {
          throw new ImportV2Error("Vista Immobili residenziali non confermata", "transient_portal", { retryable: true });
        }
      }

      const filterHosts = this.page.locator('lightning-input[c-queryviewerfilters_queryviewerfilters][data-index]');
      const drawerIsOpen = () => this.propertyFilterDrawerOpen();
      if (!(await drawerIsOpen())) {
        const trigger = await this.one(this.filterButton(), "Filtri immobili", 12_000);
        for (let attempt = 0; attempt < 3 && !(await drawerIsOpen()); attempt += 1) {
          await trigger.click({ force: true });
          for (let wait = 0; wait < 15 && !(await drawerIsOpen()); wait += 1) await this.pauseAwareWait(200);
        }
      }
      if (!(await drawerIsOpen())) throw new ImportV2Error("Il pannello dei filtri immobili non si è aperto", "transient_portal", { retryable: true });

      const pairs = await filterHosts.evaluateAll((elements) => elements.flatMap((element) => {
        const index = Number(element.getAttribute("data-index"));
        const container = element.parentElement?.parentElement?.parentElement;
        const name = (container?.textContent ?? "").replace(/\s+/g, " ").replace(/\s*:\s*$/, "").trim();
        return Number.isFinite(index) && name ? [[name, index] as [string, number]] : [];
      })).catch(() => [] as Array<[string, number]>);
      const addressIndex = new Map(pairs.map(([name, index]) => [normalized(name), index])).get(normalized("Indirizzo")) ?? 9;
      const inputs = filterHosts.locator("input");
      for (let index = 0; index < await inputs.count(); index += 1) {
        const input = inputs.nth(index);
        await input.scrollIntoViewIfNeeded();
        await input.fill("");
      }
      const address = this.page.locator(`lightning-input[c-queryviewerfilters_queryviewerfilters][data-index="${addressIndex}"] input`);
      if (await address.count() !== 1) throw new ImportV2Error("Filtro indirizzo non univoco", "transient_portal", { retryable: true });
      await address.fill(requested);
      if (normalized(await address.inputValue()) !== normalized(requested)) {
        throw new ImportV2Error("Filtro indirizzo non confermato", "transient_portal", { retryable: true });
      }

      const requests = this.watchSearchRequests();
      const ids = this.page.locator('lightning-input[c-queryviewer_queryviewer][data-id]');
      try {
        await (await this.one(this.page.locator("button").filter({ hasText: /^\s*Applica\s*$/, visible: true }), "Applica filtri")).click({ force: true });
        let prior = "";
        let stable = 0;
        for (let attempt = 0; attempt < 80 && stable < 4; attempt += 1) {
          await this.assertSession();
          await this.assertSearchHealthy(requests.failed());
          const records = (await ids.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-id") ?? "").filter(Boolean).sort())).join("|");
          const empty = await this.page.getByText(/^(?:Nessun risultat[io](?: trovato)?|Nessun (?:record|elemento)(?: da visualizzare)?|Non (?:sono presenti|ci sono) (?:record|elementi)|0 (?:record|risultati|elementi))\s*[.!]?$/i).filter({ visible: true }).count() > 0;
          const busy = requests.pending() || await this.searchIsBusy();
          const signature = busy ? "loading" : records || (empty ? "empty" : "loading");
          stable = signature !== "loading" && signature === prior ? stable + 1 : 0;
          prior = signature;
          onProgress?.({ phase: "loading", current: records ? records.split("|").length : 0, total: records ? records.split("|").length : 0 });
          if (stable < 4) await this.pauseAwareWait(250);
        }
        if (stable < 4) throw new ImportV2Error("Ricerca immobili non confermata: accantono questo immobile e continuo la rifinitura.", "transient_portal", { retryable: true });
      } finally { requests.stop(); }

      const unique = [...new Set(await ids.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-id") ?? "").filter(Boolean)))];
      const summaries: CrmPropertySummary[] = [];
      for (const [index, propertyId] of unique.entries()) {
        onProgress?.({ phase: "reading", current: index + 1, total: unique.length });
        summaries.push(await this.readPropertySummary(propertyId));
      }
      return summaries;
    });
  }

  private async propertyLinksForPerson(personId: string, plan: ImportV2Plan): Promise<Array<{ id: string; href: string; label: string }>> {
    await this.openPerson(personId);
    const cards = this.page.locator("article:visible").filter({ hasText: /Immobili\s*\/\s*Notizie\s*\/\s*Incarichi/i });
    const card = cards.filter({ hasNot: cards });
    const current = await this.one(card, "Immobili/Notizie/Incarichi", 20_000);
    const declared = Number((await current.innerText()).match(/Immobili\s*\/\s*Notizie\s*\/\s*Incarichi\s*\((\d+)\)/i)?.[1] ?? 0);
    let scope: Locator = current;
    const viewAll = current.getByText("Visualizza tutto", { exact: true }).filter({ visible: true });
    if (declared > 2 || await viewAll.count() === 1) {
      if (await viewAll.count() !== 1) {
        throw new ImportV2Error("Elenco completo immobili non disponibile", "transient_portal", { retryable: true });
      }
      await viewAll.click({ force: true });
      scope = await this.one(
        this.page.locator('[role="dialog"]:visible').filter({ hasText: /Immobili\s*\/\s*Notizie\s*\/\s*Incarichi/i }),
        "Elenco completo Immobili/Notizie/Incarichi",
        12_000,
      );
    }
    try {
      // The counter includes news and mandates as well as properties. A fully
      // loaded list containing only NT/IN is a valid empty property list.
      const links = scope.locator('a[href*="/s/immobile/"], a[href*="/s/notizia/"], a[href*="/s/incarico/"]').filter({ visible: true });
      /* Il titolo e il contatore della related list arrivano prima delle righe.
       * Aspetta una lista realmente stabilizzata: una prima lettura vuota non e'
       * prova che le righe IM non esistano. */
      let signature = "";
      let stable = 0;
      for (let check = 0; check < 60 && stable < 3; check += 1) {
        const current = (await links.evaluateAll((nodes) => nodes.map((node) => {
          const href = node.getAttribute("href") ?? "";
          const label = (node.textContent ?? "").replace(/\s+/g, " ").trim();
          return `${href}|${label}`;
        }))).join("||");
        const busy = await this.searchIsBusy();
        const loaded = await links.evaluateAll(nodes => new Set(nodes.filter(node => /^\s*(?:IM|NT|IN)\s*-/i.test(node.textContent ?? "")).map(node => node.getAttribute("href"))).size);
        const ready = loaded >= declared;
        stable = ready && !busy && current === signature ? stable + 1 : 0;
        signature = current;
        if (stable < 3) await this.pauseAwareWait(200);
      }
      const rows = await links.evaluateAll((nodes) => nodes.map((node) => {
        const href = node.getAttribute("href") ?? "";
        const label = (node.textContent ?? "").replace(/\s+/g, " ").trim();
        const id = node.getAttribute("data-recordid") ?? node.getAttribute("data-id") ?? href.match(/\/s\/immobile\/([^/?#]+)/i)?.[1] ?? "";
        return { id, href, label };
      }));
      const properties = rows.filter((row) => row.id && /^\s*IM\s*-/i.test(row.label));
      const loadedRecords = new Set(rows.filter(row => /^\s*(?:IM|NT|IN)\s*-/i.test(row.label)).map(row => row.href)).size;
      if (stable < 3 || loadedRecords < declared) {
        throw new ImportV2Error("La scheda dichiara immobili ma la related list non ha completato il caricamento delle righe IM", "transient_portal", { retryable: true });
      }
      const paired = properties.filter((row) => sameAddress(row.label, plan.source.fullAddress));
      // Pair first; if an unknown label format prevents pairing, inspect all IM
      // rows rather than risk creating a duplicate. NT/IN rows never enter here.
      const selected = paired.length ? paired : properties;
      return selected;
    } finally {
      // This modal is read-only. Closing it also permits the bounded refresh
      // recovery; edit and merge dialogs must never be discarded this way.
      const modal = this.page.locator('[role="dialog"]:visible').filter({ hasText: /Immobili\s*\/\s*Notizie\s*\/\s*Incarichi/i });
      if (await modal.count()) {
        const close = modal.getByRole("button", { name: /Chiudi|Close/i }).filter({ visible: true });
        if (await close.count()) {
          await close.last().click({ force: true });
          await modal.waitFor({ state: "hidden", timeout: 10_000 });
        }
      }
    }
  }

  async listAllPropertiesForPeople(personIds: string[], plan: ImportV2Plan): Promise<CrmPropertySummary[]> {
    return this.readAction("Lettura immobili collegati", async () => {
      const links = [] as Array<{ id: string; href: string; label: string }>;
      for (const personId of [...new Set(personIds)]) links.push(...await this.propertyLinksForPerson(personId, plan));
      const unique = [...new Map(links.map((link) => [link.id, link])).values()];
      const summaries: CrmPropertySummary[] = [];
      for (const link of unique) summaries.push(await this.readPropertySummary(link.id, link.label));
      return summaries;
    });
  }

  async findPropertiesByCadastralIdentity(plan: ImportV2Plan): Promise<CrmPropertySummary[]> {
    return this.readAction("Ricerca catastale globale", async () => {
      const openSearchView = async () => {
        await this.navigate(PROPERTY_SEARCH);
        const view = this.page.locator('input[placeholder="--- Seleziona ---"]').filter({ visible: true }).first();
        await view.waitFor({ state: "visible", timeout: 20_000 });
        // The input is visible before Lightning hydrates its selected value.
        // Clicking in that short window is ignored and no options ever open.
        let viewStable = 0;
        let viewValue = "";
        for (let wait = 0; wait < 60 && viewStable < 3; wait += 1) {
          const current = await view.inputValue();
          const ready = Boolean(current.trim()) && !(await this.searchIsBusy());
          viewStable = ready && current === viewValue ? viewStable + 1 : 0;
          viewValue = current;
          if (viewStable < 3) await this.pauseAwareWait(200);
        }
        if (viewStable < 3) {
          throw new ImportV2Error("La vista immobili non ha terminato il caricamento", "transient_portal", { retryable: true });
        }
        if (!normalized(viewValue).includes("IMMOBILI RESIDENZIALI")) {
          const options = this.page.locator('[role="option"]').filter({ visible: true });
          const residential = options.filter({ hasText: /^\s*•?\s*Immobili residenziali\s*$/i });
          let selectedView: Locator | null = null;
          for (let attempt = 0; attempt < 3 && !selectedView; attempt += 1) {
            await view.click({ force: true });
            selectedView = await residential.first().waitFor({ state: "visible", timeout: 5_000 })
              .then(() => residential.first())
              .catch(() => null);
          }
          if (!selectedView) {
            throw new ImportV2Error("Vista Immobili residenziali non disponibile", "transient_portal", { retryable: true });
          }
          // The currently selected option can appear before the requested one.
          await selectedView.click({ force: true });
          for (let wait = 0; wait < 40 && !normalized(await view.inputValue()).includes("IMMOBILI RESIDENZIALI"); wait += 1) {
            await this.pauseAwareWait(200);
          }
          if (!normalized(await view.inputValue()).includes("IMMOBILI RESIDENZIALI")) {
            throw new ImportV2Error("Vista Immobili residenziali non confermata", "transient_portal", { retryable: true });
          }
        }
      };
      await openSearchView();

      const filterHost = (index: number) => this.page.locator(`lightning-input[c-queryviewerfilters_queryviewerfilters][data-index="${index}"]`);
      /* I campi del pannello si raggiungono per posizione, ma la posizione
       * cambia se Tecnocloud ne aggiunge uno. L'etichetta non sta sul campo
       * (`variant="label-hidden"`) bensi' nel contenitore che lo avvolge:
       * leggerla la' rende la mappa indipendente dall'ordine, e i numeri
       * verificati restano come ripiego se la lettura non riesce. */
      const resolveFilterIndex = async (label: string, fallback: number): Promise<number> => {
        if (!this.filterIndexes?.size) {
          const pairs = await this.page.locator('lightning-input[c-queryviewerfilters_queryviewerfilters][data-index]')
            .evaluateAll((elements) => elements.flatMap((element) => {
              const index = Number(element.getAttribute("data-index"));
              const container = element.parentElement?.parentElement?.parentElement;
              const name = (container?.textContent ?? "").replace(/\s+/g, " ").replace(/\s*:\s*$/, "").trim();
              return Number.isFinite(index) && name ? [[name, index] as [string, number]] : [];
            }))
            .catch(() => [] as Array<[string, number]>);
          /* Una lettura a vuoto non va conservata: al giro dopo il pannello
           * potrebbe essere montato e la mappa diventare leggibile. */
          if (pairs.length) this.filterIndexes = new Map(pairs.map(([name, index]) => [normalized(name), index]));
        }
        return this.filterIndexes?.get(normalized(label)) ?? fallback;
      };
      const drawerIsOpen = () => this.propertyFilterDrawerOpen();
      const openDrawer = async () => {
        if (await drawerIsOpen()) return;
        const open = await this.one(this.filterButton(), "Filtri immobili", 12_000);
        for (let attempt = 0; attempt < 3 && !(await drawerIsOpen()); attempt += 1) {
          await open.click({ force: true });
          // Give the same opening time to finish before clicking a toggle again.
          for (let wait = 0; wait < 15 && !(await drawerIsOpen()); wait += 1) await this.pauseAwareWait(200);
        }
        if (!(await drawerIsOpen())) {
          throw new ImportV2Error("Il pannello dei filtri immobili non si è aperto", "transient_portal", { retryable: true });
        }
      };
      const fillFilter = async (index: number, value: string, label: string, optional = false) => {
        const candidates = filterHost(index);
        /* Civico e interno restringono la ricerca ma non tutte le viste li
         * espongono: se il campo non c'e' si cerca piu' largo, come prima,
         * invece di fermare l'import. Una ricerca piu' larga restituisce piu'
         * candidati, mai meno, quindi non puo' far concludere un'assenza. */
        if (optional && !(await candidates.count())) return;
        await candidates.first().waitFor({ state: "attached", timeout: 12_000 });
        const count = await candidates.count();
        if (count !== 1) {
          throw new ImportV2Error(`${label} non univoco (${count})`, "transient_portal", { retryable: true });
        }
        const host = candidates.first();
        // The cadastral fields live far below the fold in Tecnocloud's fixed
        // filter drawer. Filtering the input by visibility before scrolling
        // made a present field look missing and caused the old timeout.
        const inputs = host.locator("input");
        await inputs.first().waitFor({ state: "attached", timeout: 12_000 });
        if (await inputs.count() !== 1) {
          throw new ImportV2Error(`${label} non univoco`, "transient_portal", { retryable: true });
        }
        const input = inputs.first();
        await input.scrollIntoViewIfNeeded({ timeout: 12_000 });
        await input.waitFor({ state: "visible", timeout: 12_000 });
        await input.fill(value);
        if (normalized(await input.inputValue()) !== normalized(value)) {
          throw new ImportV2Error(`${label} non confermato`, "transient_portal", { retryable: true });
        }
      };
      let unsettledPositiveResults = false;
      const collectResults = async (requests: ReturnType<TecnocloudUiV2Port["watchSearchRequests"]>): Promise<string[]> => {
        const ids = this.page.locator('lightning-input[c-queryviewer_queryviewer][data-id]').filter({ visible: true });
        const links = this.page.locator('a[href*="/s/immobile/"]').filter({ visible: true });
        const renderedIds = async () => {
          const linked = await links.evaluateAll(nodes => nodes.flatMap(node => {
            const id = (node.getAttribute("href") ?? "").match(/\/s\/immobile\/([^/?#]+)/i)?.[1];
            return id && !/^Immobile__c$/i.test(id) ? [decodeURIComponent(id)] : [];
          }));
          const checked = await ids.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-id") ?? "").filter(Boolean));
          // Links prove visible rows even when Lightning's checkbox host has no dimensions.
          return [...new Set([...linked, ...checked])];
        };
        await this.pauseAwareWait(1_250);
        let prior = "";
        let stable = 0;
        for (let attempt = 0; attempt < 60 && stable < 4; attempt += 1) {
          await this.assertSession();
          await this.assertSearchHealthy(requests.failed());
          const records = (await renderedIds()).sort().join("|");
          const empty = await this.page.getByText(/^(?:Nessun risultat[io](?: trovato)?|Nessun (?:record|elemento)(?: da visualizzare)?|Non (?:sono presenti|ci sono) (?:record|elementi)|0 (?:record|risultati|elementi))\s*[.!]?$/i).filter({ visible: true }).count() > 0;
          // Positive rows will be opened and verified individually. Background
          // Lightning requests cannot turn those rows into an endless loading state.
          const busy = await this.searchIsBusy() || (requests.pending() && (!this.options.cadastralLookupOnly || !records));
          const signature = busy ? "loading" : records || (empty ? "empty" : "loading");
          stable = signature !== "loading" && signature === prior ? stable + 1 : 0;
          prior = signature;
          if (stable < 4) await this.pauseAwareWait(250);
        }
        if (stable < 4) throw new ImportV2Error("Ricerca immobili non confermata: accantono questo immobile e continuo l'import.", "transient_portal", { retryable: true });
        unsettledPositiveResults ||= requests.pending();
        return renderedIds();
      };
      type SearchFilters = {
        address?: string; civic?: string; internal?: string;
        sheet?: string; parcel?: string; parcelDenomination?: string; subaltern?: string;
      };
      const search = async (filters: SearchFilters): Promise<string[]> => {
        // readPropertySummary leaves Chrome on the candidate record. Re-enter
        // the search view before opening the filters for an alternate lookup.
        const currentPath = new URL(this.page.url()).pathname.replace(/\/$/, "");
        if (currentPath !== new URL(this.url(PROPERTY_SEARCH)).pathname) {
          await openSearchView();
        }
        await openDrawer();
        for (const [label, fallback, value, optional] of [
          ["Indirizzo", 9, filters.address, false],
          ["Civico", 10, filters.civic, true],
          ["Interno", 12, filters.internal, true],
          ["Catasto Foglio", 26, filters.sheet, false],
          ["Catasto Particella", 27, filters.parcel, false],
          ["Catasto Denom Particella", 28, filters.parcelDenomination, true],
          ["Catasto Subalterno", 31, filters.subaltern, false],
        ] as Array<[string, number, string | undefined, boolean]>) {
          await fillFilter(await resolveFilterIndex(label, fallback), value ?? "", `Filtro ${label.toLocaleLowerCase("it")}`, optional);
        }
        const apply = this.page.locator("button").filter({ hasText: /^\s*Applica\s*$/, visible: true });
        const requests = this.watchSearchRequests();
        try {
          await (await this.one(apply, "Applica filtri")).click({ force: true });
          return await collectResults(requests);
        } finally { requests.stop(); }
      };

      /* La particella vive ora in "Catasto Particella" ora in "Catasto Denom
       * Particella": schede vecchie tengono il numero nel secondo campo e il
       * primo vuoto. Due verifiche distinte con lo stesso numero coprono
       * entrambe le forme senza dover indovinare quale sia la buona. */
      const { sheet, parcel, subaltern } = plan.source.cadastral;
      /* La seconda verifica ha senso solo dove la vista espone quel campo:
       * senza, cercherebbe per foglio e subalterno soltanto, cioe' piu' largo
       * di quanto serva. Il campo esiste nel DOM solo a pannello aperto, e
       * "Applica" puo' richiuderlo: si guarda adesso, non dopo la ricerca. */
      await openDrawer();
      const hasDenominationFilter = await filterHost(await resolveFilterIndex("Catasto Denom Particella", 28)).count() > 0;
      const found = new Set<string>();
      for (const id of await search({ sheet, parcel, subaltern })) found.add(id);
      const summaries: CrmPropertySummary[] = [];
      for (const id of found) summaries.push(await this.readPropertySummary(id));
      // Inspect all cadastral candidates so duplicates remain detectable, but
      // stop every fallback once the ordinary parcel field has already given
      // an exact result. In that case repeating the same query through
      // "Denom Particella" only reloads the list and the same record.
      if (summaries.some((candidate) => sameCrmPropertyAddress(plan.source.fullAddress, candidate)
        && sameCadastralIdentity(plan.source.cadastral, candidate.cadastral))) return summaries;
      if (hasDenominationFilter) {
        const previous = new Set(found);
        for (const id of await search({ sheet, parcelDenomination: parcel, subaltern })) found.add(id);
        for (const id of found) if (!previous.has(id)) summaries.push(await this.readPropertySummary(id));
      }
      if (summaries.some((candidate) => sameCrmPropertyAddress(plan.source.fullAddress, candidate)
        && sameCadastralIdentity(plan.source.cadastral, candidate.cadastral))) return summaries;
      if (this.options.cadastralLookupOnly) {
        // Visible records justify an update only after their coordinates match.
        // Old rows left on screen while a real query is pending never prove absence.
        if (unsettledPositiveResults && !summaries.some(candidate => sameCadastralIdentity(
          { ...plan.source.cadastral, income: null }, candidate.cadastral ? { ...candidate.cadastral, income: null } : null)))
          throw new ImportV2Error("La ricerca mostra righe non corrispondenti mentre una richiesta è ancora aperta: nessuna creazione automatica.", "transient_portal", { retryable: true });
        return summaries;
      }
      /* Se il catasto non restituisce un'identità esatta, il riscontro per
       * indirizzo resta sempre attivo: è una protezione anti-duplicato, non
       * una modalità operativa disattivabile. */
      /* Cercare la sola via restituiva ogni immobile della via e ne apriva la
       * scheda uno per uno, anche quelli di un altro civico che `sameAddress`
       * avrebbe comunque scartato: un costo che cresceva a ogni immobile
       * importato, perche' ognuno entrava nei risultati del successivo.
       * Civico e interno restringono la ricerca a cio' che puo' davvero essere
       * questo immobile. Il segnaposto "." non e' un valore: la' si torna alla
       * ricerca per sola via. */
      const draft = propertyDraft(plan);
      const civic = draft.civic && draft.civic !== "." ? draft.civic : "";
      const internal = draft.internal && draft.internal !== "." ? draft.internal : "";
      const addressTerms = propertyAddressFilterTerms(draft.street);
      for (const term of addressTerms) {
        const matches = await search({ address: term, civic, internal });
        for (const id of matches) found.add(id);
        if (matches.length) break;
      }
      const readIds = new Set(summaries.map((candidate) => candidate.id));
      for (const id of found) if (!readIds.has(id)) summaries.push(await this.readPropertySummary(id));
      return summaries;
    });
  }

  private async pick(component: Locator, expected: string, label: string): Promise<void> {
    if (!expected) return;
    const input = await this.one(component.locator('input[role="textbox"]').filter({ visible: true }), label);
    if (normalized(await input.inputValue()) === normalized(expected)) return;
    // LWC may portal the listbox outside the field component.
    const options = this.page.locator('[role="option"]').filter({ visible: true });
    let index = -1;
    let lastTexts = await options.allTextContents();
    index = lastTexts.findIndex((text) => normalized(text) === normalized(expected));
    for (let cycle = 0; cycle < 4 && index < 0; cycle += 1) {
      // LWC portals this menu outside its field and overlays can intercept a
      // regular pointer action; force the known combobox input, then verify
      // the globally rendered option before selecting it.
      await input.click({ force: true });
      for (let wait = 0; wait < 12 && index < 0; wait += 1) {
        lastTexts = await options.allTextContents();
        index = lastTexts.findIndex((text) => normalized(text) === normalized(expected));
        if (index < 0) await this.pauseAwareWait(150);
      }
      if (index < 0) await input.press("Escape").catch(() => undefined);
    }
    if (index < 0) throw new ImportV2Error(`${label}: valore ${expected} non disponibile`, "unsupported_case", {
      details: { currentValue: await input.inputValue(), visibleOptions: lastTexts.map((text) => text.trim()) },
    });
    const expectedOptions = options.filter({ hasText: new RegExp(`^\\s*${expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i") });
    if (await expectedOptions.count() !== 1) {
      throw new ImportV2Error(`${label}: opzione ${expected} non univoca`, "transient_portal", { retryable: true });
    }
    await expectedOptions.click({ force: true });
    for (let attempt = 0; attempt < 20 && normalized(await input.inputValue()) !== normalized(expected); attempt += 1) {
      await this.pauseAwareWait(150);
    }
    if (normalized(await input.inputValue()) !== normalized(expected)) {
      throw new ImportV2Error(`${label} non confermato`, "transient_portal", { retryable: true });
    }
  }

  private async fillVisibleInput(label: string, value: string, required = false): Promise<void> {
    if (!value && !required) return;
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Required fields in the real modal expose the asterisk as part of the
    // accessible label (for example "*Indirizzo"), while fixtures and some
    // Salesforce builds expose only the textual name.
    const fields = this.page.getByLabel(new RegExp(`^\\s*\\*?\\s*${escaped}\\s*$`, "i")).filter({ visible: true });
    if (!(await fields.count())) {
      if (required) throw new ImportV2Error(`Campo ${label} non disponibile`, "transient_portal", { retryable: true });
      return;
    }
    const input = await this.one(fields, label);
    if (normalized(await input.inputValue()) !== normalized(value)) await input.fill(value);
    if (normalized(await input.inputValue()) !== normalized(value)) {
      throw new ImportV2Error(`Il valore del campo ${label} non è rimasto nel modulo`, "transient_portal", { retryable: true });
    }
  }

  private async fillMunicipality(value: string, province: string | null): Promise<void> {
    const component = await this.one(this.page.locator('c-lookup:has(label:has-text("Comune"))').filter({ visible: true }), "Lookup Comune");
    const input = await this.one(component.locator('input[placeholder="Cerca"]').filter({ visible: true }), "Comune");
    await this.fillLookupRecord(component, input, value, province, "Comune", "Rimuovi Comune");
  }

  private async fillPropertyCore(plan: ImportV2Plan): Promise<void> {
    const draft = propertyDraft(plan);
    await this.pick(this.page.locator('c-picklist:has(label:text-is("Tipologia Immobile"))').filter({ visible: true }), draft.type, "Tipologia Immobile");
    await this.pick(this.page.locator('c-picklist:has(label:text-is("Sottotipologia Immobile"))').filter({ visible: true }), draft.subtype, "Sottotipologia Immobile");
    if (draft.floor) await this.pick(this.page.locator('c-picklist:has(label:text-is("Piano Immobile"))').filter({ visible: true }), draft.floor, "Piano Immobile");
    await this.fillVisibleInput("Numero Piano", draft.floorNumber);
    await this.fillVisibleInput("Indirizzo", formatStreetName(draft.street), true);
    await this.fillVisibleInput("Civico", draft.civic, true);
    await this.fillVisibleInput("Interno", draft.internal, true);
    await this.fillVisibleInput("Lettera", draft.letter);
    const province = plan.source.fullAddress.match(/\(([A-Z]{2})\)\s*$/i)?.[1] ?? null;
    await this.fillMunicipality(plan.source.municipality, province);
    const postal = plan.source.fullAddress.match(/,\s*(\d{5})\b/)?.[1] ?? "";
    const postalComponent = this.page.locator('c-picklist:has(label:has-text("CAP"))').filter({ visible: true });
    if (postal && await postalComponent.count() === 1) await this.pick(postalComponent, postal, "CAP");
  }

  private cadastralRows(plan: ImportV2Plan): Array<[string, string]> {
    return [
      ["Catasto Sezione Urbana", plan.source.cadastral.urbanSection ?? ""],
      ["Catasto Foglio", plan.source.cadastral.sheet],
      ["Catasto Particella", plan.source.cadastral.parcel],
      ["Catasto Denom Particella", plan.source.cadastral.parcelDenomination ?? ""],
      ["Catasto Subalterno", plan.source.cadastral.subaltern],
      ["Catasto Rendita", formatDecimal(plan.source.cadastral.income)],
      ["Note Catasto", plan.source.cadastralNotes ?? ""],
    ];
  }

  private async openInlineGroup(label: string): Promise<void> {
    if (await this.page.getByLabel(label, { exact: true }).filter({ visible: true }).count()) return;
    const labels = this.page.locator("label").filter({ hasText: label }).filter({ visible: true });
    const exact: Locator[] = [];
    for (let index = 0; index < await labels.count(); index += 1) {
      if (normalized(await labels.nth(index).innerText()) === normalized(label)) exact.push(labels.nth(index));
    }
    if (exact.length !== 1) throw new ImportV2Error(`Riga ${label} non univoca`, "transient_portal", { retryable: true });
    let row = exact[0]!.locator("xpath=../..");
    for (let depth = 0; depth < 4; depth += 1) {
      const edit = row.locator('button.inline-edit-trigger, button[title*="Modifica"], button[title*="Edit"]').filter({ visible: true });
      if (await edit.count() === 1) {
        await edit.click();
        await this.page.getByLabel(label, { exact: true }).filter({ visible: true }).waitFor({ state: "visible", timeout: 10_000 });
        return;
      }
      row = row.locator("xpath=..");
    }
    throw new ImportV2Error(`Modifica ${label} non disponibile`, "transient_portal", { retryable: true });
  }

  private async syncCadastral(plan: ImportV2Plan): Promise<boolean> {
    const expected = this.cadastralRows(plan).filter(([, value]) => value);
    const mismatches = await Promise.all(expected.map(async ([label, value]) => {
      const actual = await this.detailValue(label);
      const equal = label === "Catasto Rendita"
        ? decimalValue(actual) === decimalValue(value)
        : normalized(actual) === normalized(value);
      return equal ? null : [label, value] as const;
    }));
    const changed = mismatches.filter(row => row !== null);
    if (!changed.length) return false;
    await this.openInlineGroup(changed[0]![0]);
    for (const [label, value] of changed) await this.fillVisibleInput(label, value, true);
    const save = await this.one(this.page.getByRole("button", { name: "Salva", exact: true }).filter({ visible: true }), "Salva catasto");
    const saveRequests = this.watchSearchRequests();
    try {
      await save.click();
      await save.waitFor({ state: "hidden", timeout: 15_000 });
      await this.waitForCloudStable(saveRequests, "Salvataggio dati catastali");
    } finally {
      saveRequests.stop();
    }
    await this.assertSession();
    return true;
  }

  private async finishPropertyPositioning(plan: ImportV2Plan): Promise<void> {
    // In the live LWC modal the dialog's light-DOM text is only "Immobile";
    // the comparison UI lives in nested component roots. Identify this step
    // by its radio groups, which are its stable behavioural contract.
    const globalCurrentRadios = this.page.locator('input[type="radio"][id*="_current-"]');
    const streetCurrent = this.page.locator('input[type="radio"][name="street"][id*="_current-"]');
    const dialog = this.page.locator('[role="dialog"]:visible');
    let structuralStep = false;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (recordIdFromUrl(this.page.url(), "immobile")) return;
      structuralStep = await streetCurrent.count() > 0;
      if (structuralStep || await dialog.filter({ hasText: /posizion|Google|Stesso valore/i }).count()) break;
      await this.pauseAwareWait(250);
    }
    if (!structuralStep && !(await dialog.filter({ hasText: /posizion|Google|Stesso valore/i }).count())) {
      throw new ImportV2Error("Il passaggio di posizionamento immobile non è comparso", "transient_portal", { retryable: true });
    }
    if (await dialog.count() !== 1) {
      throw new ImportV2Error("Posizionamento immobile non univoco", "transient_portal", { retryable: true });
    }
    // LWC renders these controls in synthetic shadow roots that are not DOM
    // descendants of the role=dialog wrapper, so scope by the unique group
    // signatures rather than by ancestry.
    const currentRadios = globalCurrentRadios;
    if (await currentRadios.count()) {
      for (let index = 0; index < await currentRadios.count(); index += 1) {
        const radio = currentRadios.nth(index);
        if (!(await radio.isChecked())) await radio.check({ force: true });
        if (!(await radio.isChecked())) {
          throw new ImportV2Error("Valore SISTER non confermato nel confronto indirizzo", "verification_failed", { retryable: true });
        }
      }
    } else {
      const draft = propertyDraft(plan);
      const postal = plan.source.fullAddress.match(/,\s*(\d{5})\b/)?.[1] ?? "";
      for (const inserted of [draft.street, draft.civic, postal].filter(Boolean)) {
        const text = dialog.getByText(inserted, { exact: true }).filter({ visible: true });
        if (await text.count() !== 1) throw new ImportV2Error("Confronto indirizzo non univoco", "verification_failed", { retryable: true });
        let row = text.locator("xpath=..");
        let selected = false;
        for (let depth = 0; depth < 7 && !selected; depth += 1) {
          if (normalized(await row.innerText()).includes("STESSO VALORE")) { selected = true; break; }
          const action = row.locator('button, a, [role="button"], [role="option"], input[type="radio"], label').filter({ visible: true });
          if (await action.count() === 1) { await action.click({ force: true }); selected = true; break; }
          row = row.locator("xpath=..");
        }
        if (!selected) throw new ImportV2Error("Valore SISTER non selezionabile nel confronto indirizzo", "verification_failed", { retryable: true });
      }
    }
    const locality = this.page.locator('c-picklist:has(label:has-text("Localit")), lightning-combobox:has(label:has-text("Localit"))').filter({ visible: true });
    await locality.first().waitFor({ state: "visible", timeout: 12_000 });
    if (await locality.count() !== 1) {
      throw new ImportV2Error("Località immobile non univoca", "transient_portal", { retryable: true });
    }
    const native = locality.locator("select").filter({ visible: true });
    let localityValue = "";
    if (await native.count()) {
      if (await native.locator("option").count() < 2) {
        throw new ImportV2Error("Il menu Località non contiene valori selezionabili", "transient_portal", { retryable: true });
      }
      await native.selectOption({ index: 1 });
      localityValue = await native.inputValue();
    } else {
      const trigger = locality.locator('input[role="textbox"], button[aria-haspopup="listbox"]').filter({ visible: true }).first();
      localityValue = (await trigger.inputValue().catch(() => trigger.innerText().catch(() => ""))).trim();
      if (!localityValue) {
        await trigger.click();
        const options = locality.locator('[role="option"]').filter({ visible: true });
        await options.first().waitFor({ state: "visible", timeout: 8_000 });
        const selected = (await options.first().innerText()).trim();
        await options.first().click({ force: true });
        for (let attempt = 0; attempt < 20; attempt += 1) {
          localityValue = (await trigger.inputValue().catch(() => trigger.innerText().catch(() => ""))).trim();
          if (localityValue && normalized(localityValue).includes(normalized(selected))) break;
          await this.pauseAwareWait(150);
        }
      }
    }
    if (!localityValue) {
      throw new ImportV2Error("La località non risulta selezionata", "verification_failed", { retryable: true });
    }
    const save = this.page.locator("button").filter({ hasText: /^\s*Salva\s*$/, visible: true });
    await save.first().waitFor({ state: "visible", timeout: 12_000 });
    if (await save.count() !== 1) throw new ImportV2Error("Posizionamento immobile non salvabile", "transient_portal", { retryable: true });
    const saveRequests = this.watchSearchRequests();
    try {
      await save.click();
      await dialog.waitFor({ state: "hidden", timeout: 12_000 });
      await this.waitForCloudStable(saveRequests, "Salvataggio posizionamento immobile");
    } finally {
      saveRequests.stop();
    }
  }

  async createProperty(plan: ImportV2Plan, primaryPersonId: string, identityOnly = false): Promise<CrmPropertySnapshot> {
    return this.action("Creazione immobile", async () => {
      if (this.dryRun) {
        const primarySource = plan.source.owners
          .map((owner, index) => ({ owner, index }))
          .sort((left, right) => ((right.owner.sharePercentage ?? -1) - (left.owner.sharePercentage ?? -1)) || left.index - right.index)[0]?.owner;
        const property: CrmPropertySnapshot = {
          id: `dry-property-${plan.source.cadastral.sheet}-${plan.source.cadastral.parcel}-${plan.source.cadastral.subaltern}`,
          displayName: `IM - ${plan.source.fullAddress.split(",")[0]}`,
          fullAddress: plan.source.fullAddress,
          cadastral: structuredClone(plan.source.cadastral),
          owners: [{ linkId: `dry-primary-${primaryPersonId}`, personId: primaryPersonId, taxCode: primarySource?.taxCode ?? null, sharePercentage: primarySource?.sharePercentage ?? null, rightType: null, role: "Proprietario Principale" }],
        };
        this.virtualProperties.set(property.id, property);
        return structuredClone(property);
      }
      await this.openPerson(primaryPersonId);
      const card = await this.one(this.page.locator("article:visible").filter({ hasText: /Immobili\s*\/\s*Notizie\s*\/\s*Incarichi/i }), "Immobili/Notizie/Incarichi", 20_000);
      const toggle = await this.one(card.locator("c-menu button").filter({ visible: true }), "Menu nuovo immobile");
      let item = card.locator('c-menu a[role="menuitem"] span[title="Nuovo"]').filter({ visible: true });
      if (!(await item.count())) { await toggle.click(); await item.first().waitFor({ state: "visible", timeout: 8_000 }); }
      item = card.locator('c-menu a[role="menuitem"]:has(span[title="Nuovo"])').filter({ visible: true });
      await (await this.one(item, "Nuovo immobile")).click();
      await this.page.locator('c-picklist:has(label:text-is("Tipologia Immobile"))').filter({ visible: true }).waitFor({ state: "visible", timeout: 15_000 });
      await this.fillPropertyCore(plan);
      await (await this.one(this.page.getByRole("button", { name: "Avanti", exact: true }).filter({ visible: true }), "Avanti immobile")).click();
      await this.finishPropertyPositioning(plan);
      const id = await this.waitForPropertyRecord();
      await this.openProperty(id);
      await this.syncCadastral(plan);
      if (identityOnly) return { ...await this.readPropertySummary(id), owners: [] };
      return this.readProperty(id);
    });
  }

  private checkWritableProperty(summary: CrmPropertySummary): void {
    const propertyId = summary.id;
    if(summary.recordKind==='unknown')throw new ImportV2Error('Tipo della scheda non verificato: lavorazione in attesa, nessuna scrittura autorizzata.','global_portal',{global:true,retryable:true,details:{recordKind:'unknown',propertyId,recordHeading:summary.displayName}});
    assertOrdinaryProperty(summary.recordKind ?? 'unknown');
  }

  async assertPropertyWritable(propertyId:string):Promise<void> {
    this.checkWritableProperty(await this.readPropertySummary(propertyId));
  }

  private async propertyCoreMatches(plan: ImportV2Plan, summary: CrmPropertySummary): Promise<boolean> {
    if (!sameCrmPropertyAddress(plan.source.fullAddress, summary)) return false;
    const draft = propertyDraft(plan);
    const expected = [
      ["Tipologia Immobile", draft.type],
      ["Sottotipologia Immobile", draft.subtype],
      ["Piano Immobile", draft.floor],
      ["Numero Piano", draft.floorNumber],
      ["Interno", draft.internal],
      ["Lettera", draft.letter],
    ] as const;
    const address = normalized(summary.fullAddress);
    const municipality = normalized(plan.source.municipality);
    const postal = plan.source.fullAddress.match(/,\s*(\d{5})\b/)?.[1];
    const province = plan.source.fullAddress.match(/\(([A-Z]{2})\)\s*$/i)?.[1];
    if (municipality && !address.includes(municipality)) return false;
    if (postal && !address.includes(postal)) return false;
    if (province && !address.includes(`(${normalized(province)})`)) return false;
    const matches = await Promise.all(expected.filter(([, value]) => value).map(async ([label, value]) =>
      normalized(await this.detailValue(label)) === normalized(value)));
    return matches.every(Boolean);
  }

  async updateProperty(propertyId: string, plan: ImportV2Plan, identityOnly = false): Promise<CrmPropertySnapshot> {
    return this.action("Aggiornamento immobile", async () => {
      const summary = await this.readPropertySummary(propertyId);
      this.checkWritableProperty(summary);
      if (this.dryRun) {
        const previous = await this.readProperty(propertyId);
        const property = { ...previous, fullAddress: plan.source.fullAddress, cadastral: structuredClone(plan.source.cadastral) };
        this.virtualProperties.set(propertyId, property);
        return structuredClone(property);
      }
      await this.openProperty(propertyId);
      const core = this.page.locator('div.flex:has(label span:text-is("Tipologia Immobile"))').filter({ visible: true });
      let coreChanged = false;
      if (!(await this.propertyCoreMatches(plan, summary)) && await core.count() === 1) {
        const edit = core.locator("button.inline-edit-trigger").filter({ visible: true });
        if (await edit.count() === 1) {
          await edit.click();
          await this.page.locator('c-picklist:has(label:text-is("Tipologia Immobile"))').filter({ visible: true }).waitFor({ state: "visible", timeout: 10_000 });
          await this.fillPropertyCore(plan);
          const save = await this.one(this.page.getByRole("button", { name: "Salva", exact: true }).filter({ visible: true }), "Salva dati immobile");
          const saveRequests = this.watchSearchRequests();
          try {
            await save.click();
            await this.waitForCloudStable(saveRequests, "Salvataggio dati immobile");
            try {
              await save.waitFor({ state: "hidden", timeout: 4_000 });
            } catch {
              // Lightning can commit the Cloud request yet leave the inline
              // editor mounted. Reopen the exact record and let the final
              // address/cadastral reread decide whether the save succeeded.
              await this.page.goto(this.propertyUrl(propertyId), { waitUntil: "domcontentloaded", timeout: 30_000 });
            }
          } finally {
            saveRequests.stop();
          }
          await this.finishPropertyPositioning(plan);
          coreChanged = true;
        }
      }
      await this.openProperty(propertyId);
      const cadastralChanged = await this.syncCadastral(plan);
      if (identityOnly) return { ...(coreChanged || cadastralChanged ? await this.readPropertySummary(propertyId) : summary), owners: [] };
      if (!coreChanged && !cadastralChanged) return { ...summary, owners: await this.readOwnerships(propertyId) };
      return this.readProperty(propertyId);
    });
  }

  private async ownershipCard(propertyId: string): Promise<Locator> {
    await this.openProperty(propertyId);
    return this.one(
      this.page.locator("article:visible").filter({ hasText: /^\s*Soggetti collegati\s*\(/i }),
      "Soggetti collegati",
      20_000,
    );
  }

  private async ownershipLinks(propertyId: string): Promise<Array<{ personId: string; linkId: string; text: string }>> {
    const card = await this.ownershipCard(propertyId);
    const expectedCount = Number((await card.innerText()).match(/Soggetti collegati\s*\((\d+)\)/i)?.[1] ?? 0);
    let scope = card;
    const viewAll = card.getByText("Visualizza tutto", { exact: true }).filter({ visible: true });
    if (await viewAll.count() === 1) {
      await viewAll.click({ force: true });
      scope = await this.one(this.page.locator('[role="dialog"]:visible').filter({ hasText: /Soggetti collegati/i }), "Elenco soggetti collegati", 12_000);
    }
    const links = scope.locator('a[href*="/s/account/"]').filter({ visible: true });
    if (expectedCount > 0) {
      for (let attempt = 0; attempt < 50 && await links.count() < expectedCount; attempt += 1) {
        await this.pauseAwareWait(160);
      }
      if (await links.count() < expectedCount) {
        throw new ImportV2Error("Soggetti collegati conteggiati ma non ancora leggibili", "transient_portal", {
          retryable: true,
          details: { expectedCount, visibleLinks: await links.count() },
        });
      }
      // The account link is mounted before the remaining fields of each
      // Lightning tile. Reading immediately here produced null role/share and
      // made an already-correct co-owner look stale. Require the mandatory
      // role to exist and the complete rows to settle before parsing them.
      let signature = "";
      let stable = 0;
      for (let attempt = 0; attempt < 50 && stable < 3; attempt += 1) {
        const texts = await links.evaluateAll((nodes) => nodes.map((node) => {
          const row = node.closest("li") ?? node.closest("tr") ?? node.parentElement?.parentElement ?? node.parentElement;
          // Lightning values are rendered through nested LWC slots: innerText
          // sees the composed UI, textContent only sees the empty slot hosts.
          return ((row as HTMLElement | null)?.innerText ?? row?.textContent ?? "").replace(/\s+/g, " ").trim();
        }));
        const current = JSON.stringify(texts);
        const complete = texts.length >= expectedCount && texts.every((text) => /Ruolo\s*:\s*\S+/i.test(text));
        stable = complete && current === signature ? stable + 1 : 0;
        signature = current;
        if (stable < 3) await this.pauseAwareWait(160);
      }
      if (stable < 3) {
        throw new ImportV2Error("Dettagli dei soggetti collegati non ancora leggibili", "transient_portal", {
          retryable: true,
          details: { expectedCount },
        });
      }
    }
    const result = await links.evaluateAll((nodes) => nodes.map((node) => {
      const href = node.getAttribute("href") ?? "";
      // The live related-list nests the account lookup inside component
      // internals. The enclosing `li` is the whole ownership tile (including
      // Ruolo, Quota and the relationship id), while a nested `tr` can contain
      // only the lookup value.
      const row = node.closest("li") ?? node.closest("tr") ?? node.parentElement?.parentElement ?? node.parentElement;
      const personId = node.getAttribute("data-recordid") ?? node.getAttribute("data-id") ?? href.match(/\/s\/account\/([^/?#]+)/i)?.[1] ?? "";
      const linkId = row?.querySelector("[data-recordid],[data-id]")?.getAttribute("data-recordid")
        ?? row?.querySelector("[data-recordid],[data-id]")?.getAttribute("data-id") ?? `link-${personId}`;
      return {
        personId,
        linkId,
        text: ((row as HTMLElement | null)?.innerText ?? row?.textContent ?? node.textContent ?? "").replace(/\s+/g, " ").trim(),
      };
    }));
    const modal = this.page.locator('[role="dialog"]:visible').filter({ hasText: /Soggetti collegati/i });
    if (await modal.count()) {
      const close = modal.getByRole("button", { name: /Chiudi|Close/i }).filter({ visible: true });
      if (await close.count()) await close.last().click({ force: true });
    }
    // Never hide duplicate relationships: a partial/ambiguous list must not
    // become permission to create or delete another relationship.
    const seen = new Set<string>();
    for (const row of result) {
      const id = row.personId.slice(0, 15);
      if (!id || seen.has(id)) throw new ImportV2Error("Soggetti collegati non univoci: verifica richiesta prima di modificare", "verification_failed");
      seen.add(id);
    }
    return result;
  }

  private roleFromText(text: string): string | null {
    if (/Proprietario Principale/i.test(text)) return "Proprietario Principale";
    if (/Comproprietario/i.test(text)) return "Comproprietario";
    return null;
  }

  private rightFromText(text: string): string | null {
    if (/Usufrutt/i.test(text)) return "Usufrutto";
    if (/Nud[ao]\s+Propriet/i.test(text)) return "Nuda proprietà";
    if (/Propriet/i.test(text)) return "Proprietà";
    return null;
  }

  private shareFromText(text: string): number | null {
    const percent = text.match(/(\d+(?:[.,]\d+)?)\s*%/);
    if (percent?.[1]) return decimalValue(percent[1]);
    const labelled = text.match(/Quota\s*[:\-]?\s*(\d+(?:[.,]\d+)?)/i);
    return labelled?.[1] ? decimalValue(labelled[1]) : null;
  }

  private async readPrimaryOwnership(propertyId: string, quotaReads = 50): Promise<CrmOwnershipSnapshot | null> {
    await this.openProperty(propertyId);
    const labels = this.page.locator("label").filter({ hasText: "Proprietario Predefinito" }).filter({ visible: true });
    const exact: Locator[] = [];
    for (let index = 0; index < await labels.count(); index += 1) {
      if (normalized(await labels.nth(index).innerText()) === "PROPRIETARIO PREDEFINITO") exact.push(labels.nth(index));
    }
    if (!exact.length) return null;
    if (exact.length !== 1) {
      throw new ImportV2Error("Proprietario principale non univoco", "verification_failed", { retryable: true });
    }
    // The link is populated independently from its label. Find it in the
    // nearest ancestor that owns an account link and require the same unique
    // CRM id over multiple settled reads before following it.
    const links = exact[0]!.locator('xpath=ancestor::*[.//a[contains(@href, "/s/account/")]][1]//a[contains(@href, "/s/account/")]').filter({ visible: true });
    let selected: { personId: string; href: string } | null = null;
    let signature = "";
    let stable = 0;
    for (let check = 0; check < 75 && stable < 3; check += 1) {
      const records = await links.evaluateAll((nodes) => nodes.flatMap((node) => {
        const href = node.getAttribute("href") ?? "";
        const personId = node.getAttribute("data-recordid")
          ?? node.getAttribute("data-id")
          ?? href.match(/\/s\/account\/([^/?#]+)/i)?.[1]
          ?? "";
        return personId ? [{ personId, href }] : [];
      }));
      const unique = [...new Map(records.map((record) => [record.personId, record])).values()];
      const currentSignature = JSON.stringify(unique.map((record) => record.personId).sort());
      const ready = unique.length === 1 && !(await this.searchIsBusy());
      stable = ready && currentSignature === signature ? stable + 1 : 0;
      signature = currentSignature;
      selected = unique.length === 1 ? unique[0]! : null;
      if (stable < 3) await this.pauseAwareWait(200);
    }
    if (!selected || stable < 3) {
      throw new ImportV2Error("Scheda del proprietario principale non verificabile", "verification_failed", { retryable: true });
    }
    let sharePercentage: number | null = null;
    for (let check = 0; check < quotaReads && sharePercentage == null; check += 1) {
      sharePercentage = decimalValue(await this.detailValue("Quota Proprietario"));
      if (sharePercentage == null && check + 1 < quotaReads) await this.pauseAwareWait(200);
    }
    const taxCode = await this.readPersonTaxCode(selected.personId);
    return {
      linkId: `primary-${selected.personId}`,
      personId: selected.personId,
      taxCode: taxCode || null,
      sharePercentage,
      rightType: null,
      role: "Proprietario Principale",
    };
  }

  async readDefaultOwner(propertyId: string): Promise<CrmOwnershipSnapshot | null> {
    if (this.virtualProperties.has(propertyId)) return this.virtualProperties.get(propertyId)?.owners.find(owner => owner.role === "Proprietario Principale") ?? null;
    return this.readAction("Rilettura proprietario principale", () => this.readPrimaryOwnership(propertyId, 1));
  }

  async readPropertyWithDefaultOwner(propertyId: string): Promise<CrmPropertySnapshot> {
    const simulated = this.virtualProperties.get(propertyId);
    if (simulated) return structuredClone(simulated);
    return this.readAction("Verifica quota e note catastali", async () => {
      const summary = await this.readPropertySummary(propertyId);
      const cadastralNotes = await this.detailValue("Note Catasto", true);
      const primary = await this.readPrimaryOwnership(propertyId, 8);
      return { ...summary, cadastralNotes, owners: primary ? [primary] : [] };
    });
  }

  private async readOwnerships(propertyId: string): Promise<CrmOwnershipSnapshot[]> {
    const primary = await this.readPrimaryOwnership(propertyId);
    const links = await this.ownershipLinks(propertyId);
    const result: CrmOwnershipSnapshot[] = [];
    for (const link of links) {
      const taxCode = await this.readPersonTaxCode(link.personId);
      result.push({
        linkId: link.linkId,
        personId: link.personId,
        taxCode: taxCode || null,
        sharePercentage: this.shareFromText(link.text),
        rightType: this.rightFromText(link.text),
        role: this.roleFromText(link.text),
      });
    }
    await this.openProperty(propertyId);
    return primary ? [primary, ...result.filter((owner) => !sameCrmRecordId(owner.personId, primary.personId))] : result;
  }

  /** Restituisce true solo se la scheda e' stata davvero modificata. */
  private async syncPrimaryOwnership(propertyId: string, desired: OwnershipWrite, current: CrmOwnershipSnapshot | null, note?: CadastralOwnerNoteBlock): Promise<boolean> {
    const ownerChanged = !sameCrmRecordId(current?.personId, desired.personId) || !this.sameShare(current?.sharePercentage ?? null, desired.sharePercentage);
    if (!ownerChanged && !note) return false;
    await this.openProperty(propertyId);
    const notesEqual = async () => {
      if (!note) return true;
      const value = (await this.detailValue("Note Catasto", true)).replace(/\r\n/g, "\n");
      return mergeCadastralOwnerNotes(value, note) === value;
    };
    let notesPending = !await notesEqual();
    if (!ownerChanged && !notesPending) return false;
    const noteInput = this.page.getByLabel("Note Catasto", { exact: true }).filter({ visible: true });
    const fillNotes = async () => {
      const field = await this.one(noteInput, "Note catasto");
      const value = mergeCadastralOwnerNotes((await field.inputValue()).replace(/\r\n/g, "\n"), note!);
      const max = Number(await field.getAttribute("maxlength") ?? "-1");
      if (max >= 0 && value.length > max) throw new ImportV2Error("Riepilogo troppo lungo per Note catasto: testo esistente conservato", "unsupported_case");
      await field.fill(value);
      if ((await field.inputValue()).replace(/\r\n/g, "\n") !== value) {
        throw new ImportV2Error("Note catasto: il testo completo non è rimasto nel campo", "verification_failed");
      }
      notesPending = false;
    };
    if (ownerChanged) {
      const row = this.page.locator('div.flex:has(label span:text-is("Proprietario Predefinito"))').filter({ visible: true });
      const edit = row.locator("button.inline-edit-trigger").filter({ visible: true });
      await (await this.one(edit, "Modifica proprietario principale")).click();
      if (!sameCrmRecordId(current?.personId, desired.personId)) {
        const component = this.page.locator('c-lookup:has(label:text-is("Proprietario Predefinito"))').filter({ visible: true });
        const lookup = await this.one(component.locator('input[placeholder="Cerca"]').filter({ visible: true }), "Proprietario principale", 10_000);
        await this.fillPersonLookup(component, lookup, desired.personId, personLookupTerms(desired.fullName, desired.taxCode), component, 1, "Proprietario principale", desired.phones);
      }
      const quota = await this.one(this.page.getByLabel("Quota Proprietario", { exact: true }).filter({ visible: true }), "Quota proprietario");
      await this.replaceInputValue(quota, formatDecimal(desired.sharePercentage), "Quota proprietario");
      const internal = this.page.getByLabel("Interno", { exact: true }).filter({ visible: true });
      if (await internal.count() === 1 && !(await internal.inputValue()).trim()) await internal.fill(".");
      if (notesPending && await noteInput.count() === 1) await fillNotes();
      await this.savePrimaryForm(propertyId);
    }
    if (notesPending && !(await notesEqual())) {
      await this.openInlineGroup("Note Catasto");
      await fillNotes();
      await this.savePrimaryForm(propertyId);
    }
    if (!(await notesEqual())) throw new ImportV2Error("Riepilogo dei comproprietari non confermato in Note catasto", "verification_failed", { retryable: true });
    const verified = await this.readPrimaryOwnership(propertyId, note ? 8 : undefined);
    if (!verified || !sameCrmRecordId(verified.personId, desired.personId) || !this.sameShare(verified.sharePercentage, desired.sharePercentage)) {
      throw new ImportV2Error("Proprietario principale o quota non confermati dalla scheda immobile", "verification_failed", { retryable: true });
    }
    return true;
  }

  private async savePrimaryForm(propertyId: string): Promise<void> {
    const save = await this.one(this.page.getByRole("button", { name: "Salva", exact: true }).filter({ visible: true }), "Salva proprietario principale");
    const saveRequests = this.watchSearchRequests();
    try {
      await save.click();
      let editorClosed = true;
      try {
        await save.waitFor({ state: "hidden", timeout: 4_000 });
      } catch {
        editorClosed = false;
      }
      await this.waitForCloudStable(saveRequests, "Salvataggio proprietario principale");
      if (!editorClosed && await save.isVisible().catch(() => false)) {
        // Lightning puo' completare la mutation ma lasciare montato l'editor.
        // Riaprire e rileggere e' prova del risultato; ripetere alla cieca il
        // salvataggio produce invece retry lenti e potenzialmente duplicati.
        await this.page.goto(this.propertyUrl(propertyId), { waitUntil: "domcontentloaded", timeout: 30_000 });
      }
    } finally {
      saveRequests.stop();
    }
  }

  private async ownershipRow(propertyId: string, personId: string, requireAction = false): Promise<Locator> {
    const card = await this.ownershipCard(propertyId);
    let scope = card;
    const linksForPerson = (ownerScope: Locator) => ownerScope.locator('a[href*="/s/account/"]').filter({ visible: true });
    const matchingLinks = async (ownerScope: Locator): Promise<Locator> => {
      const links = linksForPerson(ownerScope);
      const indexes = await links.evaluateAll((nodes, expected) => nodes.flatMap((node, index) => {
        const href = node.getAttribute("href") ?? "";
        const value = node.getAttribute("data-recordid") ?? node.getAttribute("data-id")
          ?? href.match(/\/s\/account\/([^/?#]+)/i)?.[1] ?? "";
        return value.slice(0, 15) === String(expected).slice(0, 15) ? [index] : [];
      }), personId);
      return indexes.length === 1 ? links.nth(indexes[0]!) : ownerScope.locator("a.__worker-no-match__");
    };
    let link = await matchingLinks(scope);
    // The card count is rendered before its account anchors. Keep resolving
    // the dynamic locator instead of freezing the initial "no match" result.
    for (let attempt = 0; attempt < 50 && await link.count() !== 1; attempt += 1) {
      await this.pauseAwareWait(160);
      link = await matchingLinks(scope);
    }
    const relationshipRow = async (candidate: Locator): Promise<Locator> => {
      const listItem = candidate.locator("xpath=ancestor::li[1]");
      if (await listItem.count()) return listItem;
      const tableRow = candidate.locator("xpath=ancestor::tr[1]");
      return await tableRow.count() ? tableRow : candidate.locator("xpath=../..");
    };
    let row = await link.count() === 1 ? await relationshipRow(link) : null;
    const hasAction = async (candidate: Locator | null) => Boolean(candidate && await candidate.locator([
      'button[aria-haspopup="menu"]',
      'button[title*="Azioni" i]',
      'button[title*="Actions" i]',
      'button[aria-label*="azioni" i]',
      'lightning-button-menu button',
    ].join(", ")).filter({ visible: true }).count());
    if (await link.count() !== 1 || (requireAction && !(await hasAction(row)))) {
      const viewAll = card.getByText("Visualizza tutto", { exact: true }).filter({ visible: true });
      if (await viewAll.count() === 1) {
        await viewAll.click({ force: true });
        scope = await this.one(this.page.locator('[role="dialog"]:visible').filter({ hasText: /Soggetti collegati/i }), "Elenco soggetti collegati", 12_000);
        link = await matchingLinks(scope);
        row = await link.count() === 1 ? await relationshipRow(link) : null;
      }
    }
    await link.first().waitFor({ state: "visible", timeout: 10_000 });
    if (await link.count() !== 1) throw new ImportV2Error("Riga soggetto collegato non univoca", "verification_failed", { retryable: true });
    return row ?? link.locator("xpath=../..");
  }

  private async relationshipAction(propertyId: string, personId: string, action: "Modifica" | "Elimina"): Promise<void> {
    const row = await this.ownershipRow(propertyId, personId, true);
    const direct = row.getByRole("button", { name: action, exact: true }).filter({ visible: true });
    if (await direct.count() === 1) { await direct.click(); return; }
    const menu = row.locator([
      'button[aria-haspopup="menu"]',
      'button[title*="Azioni" i]',
      'button[title*="Actions" i]',
      'button[aria-label*="azioni" i]',
      'lightning-button-menu button',
    ].join(", ")).filter({ visible: true });
    if (await menu.count() !== 1) {
      throw new ImportV2Error(`Azione ${action} non disponibile sul soggetto`, "transient_portal", {
        retryable: true,
        details: { actionMenuCount: await menu.count() },
      });
    }
    await menu.click({ force: true });
    const item = this.page.getByText(action, { exact: true }).filter({ visible: true });
    await (await this.one(item, action, 6_000)).click({ force: true });
  }

  private async deleteOwnership(propertyId: string, personId: string): Promise<void> {
    await this.relationshipAction(propertyId, personId, "Elimina");
    const dialog = await this.one(this.page.locator('[role="dialog"]:visible').filter({ hasText: /elimin/i }), "Conferma eliminazione", 8_000);
    const remove = await this.one(dialog.getByRole("button", { name: "Elimina", exact: true }).filter({ visible: true }), "Elimina soggetto");
    const deleteRequests = this.watchSearchRequests();
    try {
      await remove.click();
      await dialog.waitFor({ state: "hidden", timeout: 12_000 });
      await this.waitForCloudStable(deleteRequests, "Eliminazione comproprietario");
    } finally {
      deleteRequests.stop();
    }
  }

  private async fillOwnershipForm(dialog: Locator, desired: OwnershipWrite, selectPerson: boolean): Promise<void> {
    if (selectPerson) {
      const component = await this.one(dialog.locator('c-lookup:has(label:text-is("Cliente"))').filter({ visible: true }), "Lookup Cliente comproprietario");
      const lookup = await this.one(component.locator('input[placeholder="Cerca"]').filter({ visible: true }), "Cliente comproprietario");
      // Quota is also rendered inside c-input-field in the live modal. Its
      // accessible field is stable; requiring a lightning-input wrapper made
      // a successfully selected Client look uncommitted and cleared it again.
      const dependent = dialog.getByLabel("Quota", { exact: true }).filter({ visible: true });
      await this.fillPersonLookup(component, lookup, desired.personId, personLookupTerms(desired.fullName, desired.taxCode), dependent, 1, "Cliente comproprietario", desired.phones);
    }
    const role = dialog.locator('c-picklist:has(label:text-is("Ruolo"))').filter({ visible: true });
    await this.pick(role, desired.role, "Ruolo");
    const quota = await this.one(dialog.getByLabel("Quota", { exact: true }).filter({ visible: true }), "Quota");
    const expectedShare = formatDecimal(desired.sharePercentage);
    await this.replaceInputValue(quota, expectedShare, "Quota comproprietario");
  }

  private async addOwnership(propertyId: string, desired: OwnershipWrite): Promise<void> {
    const card = await this.ownershipCard(propertyId);
    const create = await this.one(card.getByRole("button", { name: "Nuovo", exact: true }).filter({ visible: true }), "Nuovo soggetto collegato");
    await create.click({ force: true });
    const dialog = await this.one(this.page.locator('[role="dialog"]:visible').filter({ hasText: /Soggetto correlato/i }), "Soggetto correlato", 15_000);
    await this.fillOwnershipForm(dialog, desired, true);
    const save = await this.one(dialog.getByRole("button", { name: "Salva", exact: true }).filter({ visible: true }), "Salva soggetto collegato");
    const saveRequests = this.watchSearchRequests();
    try {
      await save.click();
      // Match an actual rejection, not a role option/label in the form.
      const duplicate = dialog.getByText(/(?:già|gia').*(?:proprietario|collegato|presente)|(?:proprietario pri(?:n)?cipale).*(?:già|gia'|non può)/i).filter({ visible: true });
      const outcome = await Promise.race([
        dialog.waitFor({ state: "hidden", timeout: 4_000 }).then(() => "saved" as const),
        duplicate.first().waitFor({ state: "visible", timeout: 4_000 }).then(() => "existing" as const),
      ]).catch(() => "unclosed" as const);
      if (outcome === "existing") {
        const cancel = dialog.getByRole("button", { name: "Annulla", exact: true }).filter({ visible: true });
        if (await cancel.count() === 1) await cancel.click();
        await dialog.waitFor({ state: "hidden", timeout: 8_000 });
      }
      await this.waitForCloudStable(saveRequests, "Salvataggio comproprietario");
      // Anche quando la modale si chiude, la related list resta spesso col
      // vecchio DOM per alcuni secondi. Riaprire l'immobile rende la rilettura
      // una verifica Cloud e non una fotografia precedente al salvataggio.
      await this.page.goto(this.propertyUrl(propertyId), { waitUntil: "domcontentloaded", timeout: 30_000 });
    } finally {
      saveRequests.stop();
    }
  }

  private async updateOwnership(propertyId: string, desired: OwnershipWrite): Promise<void> {
    await this.relationshipAction(propertyId, desired.personId, "Modifica");
    const dialog = await this.one(this.page.locator('[role="dialog"]:visible').filter({ hasText: /Soggetto correlato/i }), "Modifica soggetto correlato", 10_000);
    await this.fillOwnershipForm(dialog, desired, false);
    const save = await this.one(dialog.getByRole("button", { name: "Salva", exact: true }).filter({ visible: true }), "Salva soggetto collegato");
    const saveRequests = this.watchSearchRequests();
    try {
      await save.click();
      await dialog.waitFor({ state: "hidden", timeout: 4_000 }).catch(() => undefined);
      await this.waitForCloudStable(saveRequests, "Aggiornamento comproprietario");
      await this.page.goto(this.propertyUrl(propertyId), { waitUntil: "domcontentloaded", timeout: 30_000 });
    } finally {
      saveRequests.stop();
    }
  }

  private sameShare(left: number | null, right: number | null): boolean {
    return left == null || right == null ? left == null && right == null : Math.abs(left - right) < 0.01;
  }

  /** Never replay a relationship save. Reconcile uncertain responses using
   * bounded fresh reads, and stop before touching the next owner if unproven. */
  private async syncLinkedOwnership(propertyId: string, desired: OwnershipWrite, existing: CrmOwnershipSnapshot | undefined): Promise<CrmOwnershipSnapshot[]> {
    let saveError: unknown;
    try {
      if (existing) await this.updateOwnership(propertyId, desired);
      else await this.addOwnership(propertyId, desired);
    } catch (error) {
      if (error instanceof ImportV2Error && error.options.global) throw error;
      this.throwIfInterruptionRequested();
      saveError = error;
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      this.throwIfInterruptionRequested();
      if (attempt > 0 || saveError) {
        await this.pauseAwareWait(attempt > 1 ? 600 : 250);
        await this.page.goto(this.propertyUrl(propertyId), { waitUntil: "domcontentloaded", timeout: 30_000 });
      }
      const owners = await this.readOwnerships(propertyId);
      if (ownershipSyncConfirmed(owners, [desired], true)) return owners;
    }
    throw new ImportV2Error("Soggetto correlato non confermato: salvataggio non ripetuto per evitare duplicati", "verification_failed", {
      retryable: true,
      details: { propertyId, personId: desired.personId, role: desired.role, sharePercentage: desired.sharePercentage, uncertainSave: Boolean(saveError) },
    });
  }

  async replaceManagedOwnerships(propertyId: string, desired: OwnershipWrite[], options: OwnershipSyncOptions = {}): Promise<CrmOwnershipSnapshotResult> {
    return this.action("Sincronizzazione soggetti collegati", async () => {
      await this.assertPropertyWritable(propertyId);
      const desiredIds = desired.map(owner => owner.personId.slice(0, 15));
      if (desiredIds.some(id => !id) || new Set(desiredIds).size !== desiredIds.length) {
        throw new ImportV2Error("Intestatari richiesti duplicati o senza identità CRM", "invalid_source");
      }
      if (this.dryRun) {
        const property = await this.readProperty(propertyId);
        if (options.cadastralOwnerNotes) property.cadastralNotes = mergeCadastralOwnerNotes(property.cadastralNotes ?? "", options.cadastralOwnerNotes);
        const protectedOwners = property.owners.filter((owner) => !isManagedCrmOwnership(owner));
        const managedBefore = property.owners.filter(isManagedCrmOwnership);
        const unlisted = managedBefore.filter((owner) => !desired.some((candidate) => sameCrmRecordId(candidate.personId, owner.personId)));
        const removedPersonIds = options.keepUnlistedManagedOwners ? [] : unlisted.map((owner) => owner.personId);
        property.owners = [
          ...protectedOwners,
          ...(options.keepUnlistedManagedOwners ? unlisted : []),
          ...desired.map((owner, index) => ({
            linkId: `dry-link-${index}`, personId: owner.personId, taxCode: owner.taxCode,
            sharePercentage: owner.sharePercentage, rightType: null, role: owner.role,
          })),
        ];
        this.virtualProperties.set(propertyId, property);
        return { propertyId, owners: structuredClone(property.owners), removedPersonIds };
      }
      const notesMode = options.cadastralOwnerNotes !== undefined;
      const before = notesMode ? [await this.readPrimaryOwnership(propertyId, 1)].filter((owner): owner is CrmOwnershipSnapshot => owner !== null)
        : await this.readOwnerships(propertyId);
      // I collegamenti privati senza ruolo/diritto restano protetti e fuori
      // dal set gestito: non sono prova sufficiente per cancellare qualcuno,
      // ma non devono neppure bloccare tutta la rifinitura. Se SISTER include
      // quel soggetto, editableLinkedOwnerships lo riconosce per id e lo
      // normalizza esplicitamente.
      const currentPrimary = before.find((owner) => owner.role === "Proprietario Principale") ?? null;
      if (!currentPrimary) throw new ImportV2Error("Proprietario principale Cloud non verificabile: nessuna modifica agli intestatari", "verification_failed");
      // SISTER supplies shares, not the operator's choice of principal contact.
      // Preserve that choice whenever the current owner is still in the source.
      if (currentPrimary) {
        // A merge can replace the CRM ID without changing the person. Verified
        // CF equality preserves the principal contact instead of reporting a false conflict.
        const retained = desired.find((owner) => sameCrmRecordId(owner.personId, currentPrimary.personId))
          ?? (isPrivateFiscalCode(currentPrimary.taxCode ?? "") ? desired.find(owner => canonicalTaxCode(owner.taxCode) === canonicalTaxCode(currentPrimary.taxCode!)) : undefined);
        const inFullSource = options.sourceOwnerTaxCodes?.some(code => canonicalTaxCode(code) === canonicalTaxCode(currentPrimary.taxCode));
        if (!retained && (!options.replaceUnlistedPrimary || inFullSource || !isPrivateFiscalCode(currentPrimary.taxCode ?? ""))) {
          throw new ImportV2Error("Proprietario principale Cloud assente dagli intestatari verificati: immobile da rifinire senza cambiare proprietario", "verification_failed", {
            details: { currentPrimaryPersonId: currentPrimary.personId, expectedPersonIds: desired.map((owner) => owner.personId) },
          });
        }
        if (retained) desired = desired.map((owner) => ({ ...owner, role: owner === retained ? "Proprietario Principale" : "Comproprietario" }));
      }
      const desiredPrimary = desired.filter((owner) => owner.role === "Proprietario Principale");
      if (desiredPrimary.length !== 1) {
        throw new ImportV2Error("La fonte deve identificare un solo proprietario principale", "invalid_source");
      }
      if (notesMode) {
        const primary = desiredPrimary[0]!;
        await this.syncPrimaryOwnership(propertyId, primary, currentPrimary, options.cadastralOwnerNotes);
        const verified = { ...currentPrimary, personId: primary.personId, taxCode: primary.taxCode, sharePercentage: primary.sharePercentage };
        return { propertyId, owners: [verified], removedPersonIds: [] };
      }
      if (ownershipSyncConfirmed(before, desired, options.keepUnlistedManagedOwners)) {
        return { propertyId, owners: before, removedPersonIds: [] };
      }
      /* Se il proprietario principale era gia' quello giusto la scheda non e'
       * stata toccata: rileggere i collegamenti darebbe la stessa risposta
       * appena letta. */
      const primaryChanged = await this.syncPrimaryOwnership(propertyId, desiredPrimary[0]!, currentPrimary);
      const afterPrimary = primaryChanged ? await this.readOwnerships(propertyId) : before;
      const desiredLinked = desired.filter((owner) => owner.role !== "Proprietario Principale");
      let managed = editableLinkedOwnerships(afterPrimary, desired);
      const removedPersonIds: string[] = [];
      /* Escludere i comproprietari da questo import significa non aggiungerli,
       * non toglierli: chi e' gia' collegato resta collegato. */
      if (!options.keepUnlistedManagedOwners) {
        for (const existing of managed) {
          if (!desiredLinked.some((candidate) => sameCrmRecordId(candidate.personId, existing.personId))) {
            await this.deleteOwnership(propertyId, existing.personId);
            removedPersonIds.push(existing.personId);
          }
        }
      }
      for (const owner of desiredLinked) {
        const existing = managed.find((candidate) => sameCrmRecordId(candidate.personId, owner.personId));
        if (existing && (!this.sameShare(existing.sharePercentage, owner.sharePercentage) || normalized(existing.role) !== normalized(owner.role))) {
          managed = editableLinkedOwnerships(await this.syncLinkedOwnership(propertyId, owner, existing), desired);
        } else if (!existing) {
          managed = editableLinkedOwnerships(await this.syncLinkedOwnership(propertyId, owner, undefined), desired);
        }
      }
      let owners = await this.readOwnerships(propertyId);
      if (!ownershipSyncConfirmed(owners, desired, options.keepUnlistedManagedOwners)) {
        await this.pauseAwareWait(1_200);
        // Save already waited for the Cloud requests. Let Lightning publish
        // the component state and reread it in place, without a full reload.
        owners = await this.readOwnerships(propertyId);
      }
      if (!ownershipSyncConfirmed(owners, desired, options.keepUnlistedManagedOwners)) {
        const managedAfter = owners.filter(isManagedCrmOwnership);
        throw new ImportV2Error("Tecnocloud non espone ancora tutti i comproprietari e le quote salvati", "transient_portal", {
          retryable: true,
          details: {
            expectedPersonIds: desired.map((owner) => owner.personId),
            actualPersonIds: managedAfter.map((owner) => owner.personId),
          },
        });
      }
      const ownershipReplacement = options.replaceUnlistedPrimary && primaryChanged
        && !desired.some(owner => sameCrmRecordId(owner.personId, currentPrimary.personId) || canonicalTaxCode(owner.taxCode) === canonicalTaxCode(currentPrimary.taxCode))
        ? { before: structuredClone(currentPrimary), afterPersonId: desiredPrimary[0]!.personId } : undefined;
      return { propertyId, owners, removedPersonIds, ...(ownershipReplacement ? { ownershipReplacement } : {}) };
    });
  }

  async readPropertyIdentity(propertyId: string): Promise<CrmPropertySummary> {
    const virtual = this.virtualProperties.get(propertyId);
    if (virtual) {
      const { owners: _owners, ...identity } = virtual;
      return structuredClone(identity);
    }
    return this.readAction("Rilettura identita immobile", () => this.readPropertySummary(propertyId));
  }

  async readProperty(propertyId: string): Promise<CrmPropertySnapshot> {
    const virtual = this.virtualProperties.get(propertyId);
    if (virtual) return structuredClone(virtual);
    return this.readAction("Rilettura immobile", async () => {
      const summary = await this.readPropertySummary(propertyId);
      return { ...summary, owners: await this.readOwnerships(propertyId) };
    });
  }

  private async activityCard(propertyId: string): Promise<Locator> {
    await this.openProperty(propertyId);
    // Related-list cards may be nested in a record-wide article. Only the
    // innermost card owns this heading and its New action.
    const cards = this.page.locator("article:visible").filter({ hasText: /Attivit[aà] e appuntamenti/i });
    return this.one(cards.filter({ hasNot: cards }), "Attività e appuntamenti", 20_000);
  }

  async readActivityHistory(propertyId:string,clientId:string){
    return this.action('Storico attività',()=>readCrmActivityHistory(this.page,{propertyId,clientId,
      propertyUrl:this.propertyUrl(propertyId),clientUrl:this.personUrl(clientId),assertSession:()=>{
        this.throwIfInterruptionRequested();
        return this.assertSession();
      },stopOnPropertyCoverage:true}));
  }

  private async readActivityEvidence(propertyId: string, description: string, status: string, scope?: { excludedIds: ReadonlySet<string>; submitted: boolean; activityId?:string;clientId?:string }): Promise<{
    card: Locator;
    activityId: string | null;
    found: boolean;
    descriptionVerified: boolean;
    statusVerified: boolean;
    knownIds: string[];
    task?:CrmActivitySnapshot;
  }> {
    const expected = normalized(description);
    const expectedStatus = normalized(status);
    let responseMatched = false;
    let responseActivityId: string | null = null;
    let unresolvedResponse = false;
    const knownIds = new Set<string>();
    const fragments=new Map<string,TaskFragment>();
    const responseTasks = new Set<Promise<void>>();
    const requests = this.watchSearchRequests();
    const inspect = (response: Response) => {
      if (!response.ok() || !["xhr", "fetch"].includes(response.request().resourceType())) return;
      let task: Promise<void>;
      task = activityResponseText(response).then((body) => {
        for(const row of activityTaskFragments(body,scope?.clientId))mergeTaskFragment(fragments,row);
        const evidence = cloudActivityEvidence(body, propertyId, description, status, scope?.excludedIds,scope?.activityId);
        for (const id of evidence.knownIds) knownIds.add(id);
        if (evidence.found) { responseMatched = true; responseActivityId = evidence.activityId; }
        if (evidence.unresolved) unresolvedResponse = true;
      }).catch(() => undefined).finally(() => responseTasks.delete(task));
      responseTasks.add(task);
    };
    this.page.on("response", inspect);
    try {
      // Always reload the record: completed activities can be absent from the
      // visible card while still being present in Lightning's server payload.
      await this.page.goto(this.propertyUrl(propertyId), { waitUntil: "domcontentloaded", timeout: 30_000 });
      let card = await this.activityCard(propertyId);
      let stable = 0;
      for (let wait = 0; wait < 80 && stable < 4; wait += 1) {
        await this.assertSession();
        await this.assertSearchHealthy(requests.failed(), scope?.submitted || this.submittedActivities.has(propertyId));
        const settled = !requests.pending() && responseTasks.size === 0 && !(await this.searchIsBusy());
        stable = settled ? stable + 1 : 0;
        if (stable < 4) await this.pauseAwareWait(250);
      }
      if (stable < 4) throw new ImportV2Error("Il caricamento delle attività CRM non è concluso: nessuna assenza confermata", "transient_portal", { retryable: true });
      await Promise.all(responseTasks);
      // Completed Tasks are often absent from the preview (including 0+).
      // Open the actual complete list before declaring a submitted Task unreadable.
      if(scope?.submitted||scope?.activityId){
        const all=card.getByRole('link',{name:/^Visualizza tutt[oi]$/i}).or(card.getByRole('button',{name:/^Visualizza tutt[oi]$/i})).or(card.locator('a').filter({hasText:/^Visualizza tutt[oi]$/i}));
        if(await all.count()===1){
          await all.click();
          const modal=this.page.locator('[role="dialog"]:visible').filter({hasText:/Attivit[aà](?: e appuntamenti)?/i});
          await modal.first().waitFor({state:'visible',timeout:3000}).catch(()=>undefined);
          if(await modal.count()===1)card=modal;
          else {const cards=this.page.locator('article:visible').filter({hasText:/Attivit[aà](?: e appuntamenti)?/i});card=cards.filter({hasNot:cards});}
          if(await card.count()!==1)throw new ImportV2Error('Elenco completo delle attività non identificabile','verification_failed');
          await this.waitForCloudStable(requests,'Elenco completo attività',40);
          await Promise.all(responseTasks);
        }
      }
      // A description on one visible activity and a status on another do
      // not constitute a match. Prefer the individual related-list rows.
      const candidates = card.locator('tr, [role="row"], li, .slds-timeline__item, [data-record-id^="00T"], [data-recordid^="00T"]').filter({ visible: true });
      const rows = candidates.filter({ hasNot: candidates });
      const visibleRows = await rows.count()
        ? await rows.evaluateAll(nodes => nodes.map(node => {
          const html = node.outerHTML;
          return { text: (node as HTMLElement).innerText ?? "", ids: [...html.matchAll(/\b00T[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?\b/g)].map(m => m[0]) };
        })) : [{ text: await card.innerText(), ids: [] as string[] }];
      let visibleId: string | null = null;
      for (const row of visibleRows) row.ids.forEach(id => knownIds.add(id.slice(0, 15)));
      const visibleMatched = visibleRows.some(({ text, ids }) => {
        const id = ids.find(id => !scope?.excludedIds.has(id.slice(0, 15)));
        if (scope && !id) return false;
        if(scope?.activityId&&id?.slice(0,15)!==scope.activityId.slice(0,15))return false;
        const value = normalized(text);
        const statuses = value.match(/(?:NON\s+)?ESEGUITO|DA ESEGUIRE/g) ?? [];
        const descriptionMatches = scope ? text.split(/\r?\n/).some(line => normalized(line).replace(/^DESCRIZIONE\s*:?\s*/, "") === expected) : value.includes(expected);
        const matches = descriptionMatches && statuses.length > 0 && statuses.every(actual => actual === expectedStatus);
        if (matches) visibleId = id ?? null;
        return matches;
      });
      // A related-list response can omit WhatId/Status. Follow the actual
      // persisted Task link once, instead of reloading the same list three times.
      if(scope?.activityId&&!fragments.has(scope.activityId.slice(0,15)))fragments.set(scope.activityId.slice(0,15),{id:scope.activityId});
      const suspects=[...fragments.values()].filter(row=>(scope?.activityId?sameCrmRecordId(row.id,scope.activityId):normalized(row.description)===expected)
        &&!scope?.excludedIds.has(row.id.slice(0,15)));
      for(const suspect of suspects.slice(0,10)){
        const needsDetail=!responseMatched||scope?.clientId&&!taskSnapshot(suspect);
        if(!needsDetail)break;
        const link=this.page.locator(`a[href*="${suspect.id.slice(0,15)}"]`).filter({visible:true});
        if(await link.count()!==1)continue;
        const href=await link.getAttribute('href');if(!href)continue;
        const target=new URL(href,this.page.url());if(target.origin!==new URL(this.page.url()).origin)continue;
        await this.page.goto(target.href,{waitUntil:'commit',timeout:20_000});
        let stable=0;
        for(let wait=0;wait<32&&stable<3;wait++){
          await this.assertSession();stable=!requests.pending()&&!responseTasks.size&&!(await this.searchIsBusy())?stable+1:0;
          if(stable<3)await this.pauseAwareWait(250);
        }
        await Promise.all(responseTasks);
        const detail=await readActivityDetailDom(this.page,suspect.id);
        if(detail){
          mergeTaskFragment(fragments,detail);
          const row=fragments.get(suspect.id.slice(0,15));
          const evidence=cloudActivityEvidence(JSON.stringify({Id:row?.id,WhatId:row?.propertyId,Description:row?.description,Status:row?.status}),propertyId,description,status,scope?.excludedIds,scope?.activityId);
          if(evidence.found){responseMatched=true;responseActivityId=evidence.activityId;}
        }
      }
      // UI API may split fields for one Task across multiple responses.
      // Verify the merged record, never a description/status from different Tasks.
      for(const row of fragments.values()){
        const task=taskSnapshot(row,!scope?.clientId);
        if(!task||scope?.excludedIds.has(task.id.slice(0,15))||scope?.activityId&&!sameCrmRecordId(task.id,scope.activityId))continue;
        if(sameCrmRecordId(task.propertyId,propertyId)&&normalized(task.description)===expected&&normalized(task.status).replace('COMPLETED','ESEGUITO').replace('NOT STARTED','DA ESEGUIRE')===expectedStatus){responseMatched=true;responseActivityId=task.id;break;}
      }
      const candidateId=(responseActivityId??visibleId) as string|null;
      const snapshot=candidateId?taskSnapshot(fragments.get(candidateId.slice(0,15))??{id:candidateId}):null;
      const found = (responseMatched || visibleMatched)&&(!scope?.clientId||Boolean(snapshot?.clientId&&sameCrmRecordId(snapshot.clientId,scope.clientId)&&activityDay(snapshot)));
      const descriptionVerified = found;
      const statusVerified = found;
      if (!found && (unresolvedResponse||scope?.activityId)) throw new ImportV2Error("Task salvato ancora da verificare: mancano campi correlati leggibili. Nessun nuovo salvataggio.", "verification_failed",{details:{savedActivityId:scope?.activityId??candidateId,propertyVerified:Boolean(snapshot?.propertyId&&sameCrmRecordId(snapshot.propertyId,propertyId)),clientVerified:Boolean(snapshot?.clientId&&(!scope?.clientId||sameCrmRecordId(snapshot.clientId,scope.clientId))),creationDateVerified:Boolean(snapshot&&activityDay(snapshot)),statusVerified:Boolean(snapshot?.status)}});
      return { card, activityId: candidateId, found, descriptionVerified, statusVerified, knownIds: [...knownIds],...(snapshot?{task:snapshot}:{}) };
    } finally {
      this.page.off("response", inspect);
      requests.stop();
    }
  }

  private async waitForActivityFormToSettle(dialog: Locator): Promise<void> {
    const fields = [
      dialog.locator('c-input-field:has-text("Cliente") input').filter({ visible: true }),
      dialog.locator('c-input-field:has-text("Correlato a") input').filter({ visible: true }),
      dialog.locator('c-input-field:has-text("Modalit"):has-text("Contatto") input').filter({ visible: true }),
      dialog.locator('c-input-field:has-text("Stato") input').filter({ visible: true }),
      dialog.locator('c-input-field:has-text("Descrizione") textarea').filter({ visible: true }),
    ];
    let prior = "";
    let stable = 0;
    for (let attempt = 0; attempt < 40 && stable < 4; attempt += 1) {
      if ((await Promise.all(fields.map((field) => field.count()))).some((count) => count !== 1)) {
        stable = 0;
        await this.pauseAwareWait(250);
        continue;
      }
      const signature = JSON.stringify(await Promise.all(fields.map((field) => field.inputValue())));
      stable = signature === prior ? stable + 1 : 0;
      prior = signature;
      if (stable < 4) await this.pauseAwareWait(250);
    }
    if (stable < 4) {
      throw new ImportV2Error("Il modulo attività non si è stabilizzato", "transient_portal", { retryable: true });
    }
  }

  async ensureActivity(propertyId: string, plan: ImportV2Plan, request?: ActivityWriteRequest): Promise<ActivityEvidence> {
    if (!plan.source.activity.enabled) return { activityId: null, outcome: "disabled", descriptionVerified: true, statusVerified: true, expectedStatus: plan.source.activity.status };
    if (this.dryRun) return { activityId: null, outcome: "existing", expectedStatus: plan.source.activity.status };
    if (request?.state.legacyUncertain) throw new ImportV2Error("Attività di un vecchio lavoro dall'esito incerto: manca il riferimento del salvataggio. Immobile conservato; attività da verificare senza creare duplicati", "verification_failed");
    // The submitted form was validated before saving and the CRM returned one
    // new Task ID for this property. A later incomplete related list cannot
    // undo that acknowledgement or justify creating the Task again.
    if (request?.state.submittedAt && request.state.saveAcknowledgedAt && request.state.savedActivityId && request.state.activityDay && request.client
      && sameCrmRecordId(request.state.clientId, request.client.id)
      && !request.state.baselineIds.some(id => sameCrmRecordId(id, request.state.savedActivityId))) {
      return { activityId: request.state.savedActivityId, outcome: "existing", descriptionVerified: true, statusVerified: true,
        expectedStatus: plan.source.activity.status, propertyId, clientId: request.client.id, activityDay: request.state.activityDay, checkedAt: request.state.saveAcknowledgedAt };
    }
    return this.action("Attività immobile", async () => {
      await this.assertPropertyWritable(propertyId);
      const description = plan.source.activity.description?.trim() || "Inserire attività";
      const submissionKey = request ? `${propertyId}|${request.state.operationId}` : propertyId;
      const scope = request ? { excludedIds: new Set(request.state.baselineIds), submitted: Boolean(request.state.submittedAt),
        activityId:request.state.savedActivityId,...(request.state.submittedAt&&request.client?{clientId:request.client.id}:{}) } : undefined;
      const checked=request?.history;
      const checkedAt=checked?Date.parse(checked.checkedAt):NaN;
      const freshHistory=Boolean(checked&&request?.client&&!request.state.submittedAt&&sameCrmRecordId(checked.propertyId,propertyId)
        &&sameCrmRecordId(checked.clientId,request.client.id)&&Number.isFinite(checkedAt)&&Date.now()-checkedAt>=0&&Date.now()-checkedAt<60_000);
      // The calendar checks already read the complete history. Keep that exact
      // baseline instead of loading and parsing the same list a second time.
      const before = freshHistory
        ?{card:await this.activityCard(propertyId),activityId:null,found:false,descriptionVerified:false,statusVerified:false,knownIds:checked!.baselineIds,task:undefined}
        :await this.readActivityEvidence(propertyId, description, plan.source.activity.status, scope);
      if (before.found && (!request || request.state.submittedAt)) {
        return {
          activityId: before.activityId,
          outcome: "existing",
          descriptionVerified: before.descriptionVerified,
          statusVerified: before.statusVerified,
          expectedStatus: plan.source.activity.status,
          ...(before.task?{propertyId,clientId:before.task.clientId??undefined,activityDay:activityDay(before.task)??undefined,checkedAt:new Date().toISOString()}:{}),
        };
      }
      if (request?.state.submittedAt || this.submittedActivities.has(submissionKey)) {
        throw new ImportV2Error("L'attività già inviata non è ancora verificabile nel Cloud. Import in pausa senza ripetere il salvataggio.", "global_portal", { global: true });
      }
      const card = before.card;
      const create = await this.one(card.getByRole("button", { name: "Nuovo", exact: true }).filter({ visible: true }), "Nuova attività");
      await create.click();
      const dialog = await this.one(this.page.locator('[role="dialog"]:visible'), "Attività", 20_000);
      await this.waitForActivityFormToSettle(dialog);
      const descriptionField = await this.one(dialog.locator('c-input-field:has-text("Descrizione") textarea').filter({ visible: true }), "Descrizione attività", 20_000);
      await descriptionField.fill(description);
      const related = await this.one(dialog.locator('c-input-field:has-text("Correlato a") input').filter({ visible: true }), "Correlato a");
      let relatedValue = (await related.inputValue()).trim();
      for (let wait = 0; !relatedValue && wait < 10; wait += 1) { await this.pauseAwareWait(250); relatedValue = (await related.inputValue()).trim(); }
      if (!/^IM\s*-/i.test(relatedValue)) {
        throw new ImportV2Error("L’attività non è correlata all’immobile aperto", "transient_portal", { retryable: true });
      }
      const client = await this.one(dialog.locator('c-input-field:has-text("Cliente") input').filter({ visible: true }), "Cliente attività");
      let clientValue = (await client.inputValue()).trim();
      for (let wait = 0; !clientValue && wait < 10; wait += 1) { await this.pauseAwareWait(250); clientValue = (await client.inputValue()).trim(); }
      if (!clientValue) throw new ImportV2Error("Cliente obbligatorio dell’attività non valorizzato", "transient_portal", { retryable: true });
      if(request?.client){
        const field=dialog.locator('c-input-field:has-text("Cliente")').filter({visible:true});
        const lookup=field.locator('c-lookup');
        const selectedClientId=()=>field.evaluate(element=>{
          const component=element as HTMLElement&{value?:unknown};
          const nested=component.querySelector('c-lookup') as HTMLElement&{value?:unknown}|null;
          return typeof nested?.value==='string'?nested.value:typeof component.value==='string'?component.value:component.querySelector('[data-recordid]')?.getAttribute('data-recordid')??null;
        });
        let actual = await selectedClientId();
        if (!sameCrmRecordId(actual,request.client.id) && await lookup.count() === 1) {
          await this.fillPersonLookup(lookup,client,request.client.id,personLookupTerms(request.client.name,request.client.taxCode),dialog,1,'Cliente attività',request.client.phones);
          actual = await selectedClientId();
        }
        if(!actual||!sameCrmRecordId(actual,request.client.id))throw new ImportV2Error('Il cliente dell’attività non coincide con l’intestatario previsto. Nessun salvataggio.','verification_failed');
      }
      await this.pick(dialog.locator('c-input-field:has-text("Modalit"):has-text("Contatto")').filter({ visible: true }), plan.source.activity.contactMode, "Modalità contatto");
      await this.pick(dialog.locator('c-input-field:has-text("Stato")').filter({ visible: true }), plan.source.activity.status, "Stato attività");
      if (normalized(await descriptionField.inputValue()) !== normalized(description)) {
        throw new ImportV2Error("Descrizione attività non confermata", "transient_portal", { retryable: true });
      }
      const save = await this.one(dialog.getByRole("button", { name: "Salva", exact: true }).filter({ visible: true }), "Salva attività");
      const saveRequests = this.watchSearchRequests();
      const savedIds=new Set<string>(),conflictingIds=new Set<string>(),captureTasks=new Set<Promise<void>>();
      const capture=(response:Response)=>{
        if(!response.ok()||!['POST','PATCH'].includes(response.request().method()))return;
        const submitted=response.request().postData()??'';
        if(!submitted.includes(propertyId)&&!submitted.includes(encodeURIComponent(propertyId)))return;
        let task:Promise<void>;task=activityResponseText(response).then(body=>{
          for(const id of savedActivityIds(body))savedIds.add(id);
          for(const row of activityTaskFragments(body,request?.client?.id)) {
            if (row.conflicted || (row.propertyId && !sameCrmRecordId(row.propertyId,propertyId)) || (row.clientId && request?.client && !sameCrmRecordId(row.clientId,request.client.id))
              || (row.status && normalized(row.status).replace('COMPLETED','ESEGUITO').replace('NOT STARTED','DA ESEGUIRE')!==normalized(plan.source.activity.status))
              || (row.description && normalized(row.description)!==normalized(description))) conflictingIds.add(row.id.slice(0,15));
          }
        })
          .catch(()=>undefined).finally(()=>captureTasks.delete(task));captureTasks.add(task);
      };
      this.page.on('response',capture);
      try {
        if (request) {
          request.state = { ...request.state, baselineIds: before.knownIds, submittedAt: new Date().toISOString() };
          await request.persist(request.state);
        }
        if (this.options.submittedActivities || request) this.submittedActivities.add(submissionKey);
        await save.click();
        await descriptionField.waitFor({ state: "hidden", timeout: 15_000 });
        let saveStable = 0;
        for (let wait = 0; wait < 80 && saveStable < 4; wait += 1) {
          await this.assertSession();
          await this.assertSearchHealthy(saveRequests.failed(), true);
          const settled = !saveRequests.pending() && !(await this.searchIsBusy());
          saveStable = settled ? saveStable + 1 : 0;
          if (saveStable < 4) await this.pauseAwareWait(250, false);
        }
        if (saveStable < 4) {
          throw new ImportV2Error("Il salvataggio dell’attività non ha terminato le richieste Cloud", "global_portal", { global: true });
        }
        await Promise.all(captureTasks);
        if(request){
          const ids=[...savedIds].filter(id=>!conflictingIds.has(id.slice(0,15))&&!request.state.baselineIds.some(before=>sameCrmRecordId(before,id)));
          request.state={...request.state,...(ids.length===1?{savedActivityId:ids[0]}:{}),saveAcknowledgedAt:new Date().toISOString()};
          await request.persist(request.state);
        }
      } finally {
        this.page.off('response',capture);
        saveRequests.stop();
      }
      const followUp = this.page.locator('[role="dialog"]:visible').filter({ hasText: /Vuoi pianificare un'altra attività\/appuntamento/i });
      if (await followUp.count()) {
        const cancel = followUp.getByRole("button", { name: "Annulla", exact: true }).filter({ visible: true });
        if (await cancel.count() === 1) {
          await cancel.click();
          await followUp.waitFor({ state: "hidden", timeout: 10_000 });
        }
      }
      this.submittedActivities.add(submissionKey);
      if (request?.state.saveAcknowledgedAt && request.state.savedActivityId && request.state.activityDay && request.client
        && sameCrmRecordId(request.state.clientId, request.client.id)
        && !request.state.baselineIds.some(id => sameCrmRecordId(id, request.state.savedActivityId))) {
        return { activityId: request.state.savedActivityId, outcome: "created", descriptionVerified: true, statusVerified: true,
          expectedStatus: plan.source.activity.status, propertyId, clientId: request.client.id, activityDay: request.state.activityDay, checkedAt: request.state.saveAcknowledgedAt };
      }
      const after = await this.readActivityEvidence(propertyId, description, plan.source.activity.status, request ? { excludedIds: new Set(request.state.baselineIds), submitted: true,
        activityId:request.state.savedActivityId,...(request.client?{clientId:request.client.id}:{}) } : undefined);
      if (!after.found) {
        // The save was submitted, therefore a blind retry could duplicate it.
        throw new ImportV2Error("L’attività salvata non è ancora verificabile nel Cloud. Import in pausa senza ripetere il salvataggio.", "global_portal", { global: true });
      }
      return {
        activityId: after.activityId,
        outcome: "created",
        descriptionVerified: after.descriptionVerified,
        statusVerified: after.statusVerified,
        expectedStatus: plan.source.activity.status,
        ...(after.task?{propertyId,clientId:after.task.clientId??undefined,activityDay:activityDay(after.task)??undefined,checkedAt:new Date().toISOString()}:{}),
      };
    });
  }

  async recover(_stage: ImportV2Checkpoint["stage"], _error: unknown): Promise<void> {
    await this.assertSession();
    /* Il tentativo successivo sa già aprire la pagina necessaria. Tornare alla
     * home qui aggiungeva un caricamento completo ad ogni errore transitorio e
     * poteva lasciare due navigazioni concorrenti. Si smontano invece, dalla
     * più interna, solo le modal rimaste a metà. */
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const dialogs = this.page.locator('[role="dialog"]:visible');
      const count = await dialogs.count();
      if (!count) break;
      const dialog = dialogs.last();
      const cancel = dialog.getByRole("button", { name: /Annulla|Chiudi|Close/i }).filter({ visible: true });
      const close = dialog.locator('button[aria-label*="Chiudi" i], button[aria-label*="Close" i], button[title*="Chiudi" i], button[title*="Close" i]').filter({ visible: true });
      const action = await cancel.count() ? cancel.last() : await close.count() ? close.last() : null;
      if (!action) break;
      await action.click({ force: true }).catch(() => undefined);
      await dialog.waitFor({ state: "hidden", timeout: 3_000 }).catch(() => undefined);
    }
    await this.assertSession();
  }
}
