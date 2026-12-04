const STEPS = [
  "ready",
  "sister_results_acquired",
  "properties_extracted",
  "owners_extracted",
  "data_normalized",
  "acquisition_reviewed",
  "properties_processed",
  "verified",
  "completed",
];
const PHASES = [
  {
    key: "prepare",
    label: "Preparazione",
    detail: "Apro e controllo i collegamenti",
  },
  {
    key: "read",
    label: "Leggo tutti i dati",
    detail: "Immobili, proprietari e quote da SISTER",
  },
  {
    key: "review",
    label: "Ti mostro il riepilogo",
    detail: "Controlli tutto prima di proseguire",
  },
  {
    key: "work",
    label: "Completo un immobile alla volta",
    detail: "Tutti i proprietari, immobile, attività e quote",
  },
  {
    key: "finish",
    label: "Controllo e termino",
    detail: "Verifico che non manchi nulla",
  },
];
const GUIDE = {
  ready: {
    label: "Preparazione",
    doing:
      "Controllo che Chrome, SISTER, gestionale ed Excel siano raggiungibili.",
    next: "Quando tutto è pronto, ti chiederò di acquisire i risultati SISTER.",
  },
  sister_results_acquired: {
    label: "Lettura SISTER",
    doing: "Sto leggendo la pagina dei risultati che hai già aperto.",
    next: "Individuerò solo gli immobili delle categorie A/ e C/.",
  },
  properties_extracted: {
    label: "Raccolta immobili",
    doing:
      "Sto raccogliendo foglio, particella, subalterno, indirizzo e dati catastali.",
    next: "Per ogni immobile aprirò l’elenco dei proprietari.",
  },
  owners_extracted: {
    label: "Raccolta proprietari",
    doing:
      "Sto leggendo nominativi, codici fiscali, diritti e quote di proprietà, una riga alla volta.",
    next: "Verificherò tutti i proprietari e creerò soltanto quelli assenti dal gestionale.",
  },
  data_normalized: {
    label: "Controllo dati",
    doing:
      "Sto uniformando codici fiscali, quote e chiavi catastali per evitare duplicati.",
    next: "Ti mostrerò un riepilogo completo prima del confronto col gestionale.",
  },
  acquisition_reviewed: {
    label: "Riepilogo acquisizione",
    doing:
      "I dati SISTER sono raccolti. Attendo il tuo controllo del riepilogo.",
    next: "Dopo la conferma completerò il primo immobile con tutti i suoi proprietari, poi passerò al successivo.",
  },
  properties_processed: {
    label: "Lavorazione degli immobili",
    doing:
      "Completo un immobile alla volta sotto il nominativo con la quota di proprietà più alta.",
    next: "Verifico tutti i proprietari, creo l'immobile e l'attività, poi collego i comproprietari con le rispettive quote.",
  },
  person_searched: {
    label: "Ricerca nominativi",
    doing:
      "Cerco ogni persona nel gestionale soltanto per codice fiscale e aggiorno l’anagrafica verificata.",
    next: "Se non esiste, preparerò una nuova scheda; se esiste, sostituirò i dati anagrafici conservando i recapiti.",
  },
  person_created_or_updated: {
    label: "Aggiornamento nominativi",
    doing:
      "Sto creando o aggiornando le schede delle persone senza duplicare i recapiti.",
    next: "Controllerò eventuali unioni proposte dal gestionale.",
  },
  person_merge_reviewed: {
    label: "Controllo unioni",
    doing:
      "Verifico che gli eventuali merge del gestionale siano conclusi senza conflitti.",
    next: "Aprirò gli immobili collegati ai nominativi.",
  },
  property_searched: {
    label: "Ricerca immobili",
    doing:
      "Cerco l’immobile dentro la scheda del proprietario, confrontando prima dati catastali e poi via e civico.",
    next: "Se lo trovo aggiorno i dati; altrimenti preparo una nuova scheda immobile.",
  },
  property_created_or_updated: {
    label: "Aggiornamento immobili",
    doing:
      "Sto completando i dati catastali dell’immobile usando SISTER come fonte principale.",
    next: "Creerò una sola attività direttamente dalla scheda dell’immobile.",
  },
  activity_created: {
    label: "Attività sugli immobili",
    doing:
      "Sto aggiungendo l’attività “Da eseguire” dalla scheda di ciascun immobile, non dal cliente.",
    next: "Poi abbinerò i recapiti del file Excel.",
  },
  contacts_matched: {
    label: "Recapiti Excel",
    doing:
      "Cerco il codice fiscale nel file Excel e raccolgo telefoni ed email senza duplicati.",
    next: "Aggiungerò i recapiti mancanti alle persone già individuate.",
  },
  owners_linked: {
    label: "Soggetti correlati",
    doing:
      "Collego i comproprietari verificati all’immobile con ruolo e quota.",
    next: "Eseguirò l’ultimo controllo di completezza su proprietari, immobile e attività.",
  },
  verified: {
    label: "Verifica finale",
    doing:
      "Controllo che immobili, persone, attività, recapiti e quote siano stati elaborati.",
    next: "Se non manca nulla, il lavoro sarà concluso.",
  },
  completed: {
    label: "Completato",
    doing: "La lavorazione è terminata e tutti i passaggi risultano salvati.",
    next: "Puoi aprire i dettagli oppure iniziare una nuova lavorazione.",
  },
};
const ERROR_STATES = new Set([
  "needs_review",
  "session_expired",
  "portal_error",
  "data_incomplete",
  "failed",
]);
let appState = null,
  checks = [],
  selectedMode = "assisted",
  toastTimer = null,
  pendingCancelJobId = null,
  cancelInFlight = false,
  resolutionDetail = null,
  resolutionJobId = null,
  pendingPropertyRemovalId = null,
  propertyRemovalInFlight = false,
  uiCommandSequence = 0,
  latestUiCommand = null,
  selectedRunSlide = "civic",
  selectedPortoniId = null,
  portoniRenderKey = null,
  selectedInspectorJobId = null;
let completedImportsRenderKey = null,
  jobsRenderKey = null,
  refinementJobsRenderKey = null,
  refinementDiagnosticsRenderKey = null,
  lastRunRenderKey = null,
  importJobId = null,
  importActivityMode = null,
  importCoOwners = true,
  importParallelCloud = false,
  importOptionsLocked = false,
  operationQueueDetail = null,
  operationQueueKey = "",
  jobDetailJobId = null,
  jobDetailParallelCloud = false,
  jobDetailLoaded = null,
  jobDetailRefinement = false,
  jobDetailEditing = false;
/* Firma dell'ultima riga disegnata nel diario e quante ne sono a schermo:
 * servono a capire quali righe sono nuove senza ridisegnare le altre. */
let attivitaCimaDisegnata = null,
  attivitaRigheDisegnate = 0,
  diagnosticiRenderKey = null;
const MAX_RIGHE_DIARIO = 300;
const COMMAND_CANCELLED = Symbol("command-cancelled");
const $ = (id) => document.getElementById(id);
const SECTION_LABELS = {
  'worker-v2': ["Territorio e archivio", "Worker"],
  operations: ["Registro operativo", "Lavorazioni"],
  refinement: ["Verifica e aggiornamento", "Rifinitura"],
  portoni: ["Raccolta territoriale", "Portoni"],
  agencies: ["Cataloghi pubblici", "Agenzie e portali"],
  sync: ["Archivi del gestionale", "Sincronizzazione"],
  history: ["Memoria del worker", "Cronologia"],
  settings: ["Sistema", "Impostazioni"],
};
const storedTheme = localStorage.getItem("property-worker-theme");
document.documentElement.dataset.theme = storedTheme === "light" ? "light" : "dark";

function renderThemeToggle() {
  const button = $("themeToggle");
  if (!button) return;
  const dark = document.documentElement.dataset.theme === "dark";
  button.setAttribute("aria-label", dark ? "Attiva tema chiaro" : "Attiva tema scuro");
  button.title = dark ? "Passa al tema chiaro" : "Passa al tema scuro";
  button.dataset.themeState = dark ? "dark" : "light";
}

const operationConsoleBody = $("operationConsoleBody");
const operationConsoleMain = $("operationConsoleMain");
for (const id of ["commandMonitor", "retryMonitor", "actionPanel", "manualCorrectionPanel", "progressPercent", "workflowSteps"]) {
  const element = $(id);
  if (!element || !operationConsoleMain) continue;
  if (id === "progressPercent" || id === "workflowSteps") continue;
  operationConsoleMain.append(element);
}
const progressCard = document.querySelector(".progress-card");
if (progressCard && operationConsoleMain) operationConsoleMain.append(progressCard);
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>'"]/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[
        c
      ],
  );
const timeFormatter = new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit" });
let agencyReadRunning = false;
let openTabsRunning = false;
let displayedOpenTabResults = 0;
let desktopSources = [];
function updateAgencyButtons() {
  $('agencies').querySelectorAll('[data-agency-browse],#openTabsAcquire').forEach(button => { button.disabled = agencyReadRunning || openTabsRunning; });
}
function paintAgencyRead(progress) {
  const moving = progress?.phase === "catalog" || progress?.phase === "details";
  agencyReadRunning = moving;
  updateAgencyButtons();
  $('agencyStop').classList.toggle('is-hidden', !moving);
  const source = desktopSources.find(item => item.id === progress?.source)?.label;
  const phase = { catalog:"Lettura catalogo", details:"Visita delle schede", done:"Visita completata", stopped:"Visita interrotta", blocked:"Sito bloccato", partial:"Visita incompleta" }[progress?.phase];
  const counts = progress?.pages ? `${progress.pages} pagine · ${progress.visited}/${progress.found} schede visitate${progress.failed ? ` · ${progress.failed} non lette` : ""}` : "";
  $('agencyProgress').textContent = [source, phase, counts, progress?.message].filter(Boolean).join(" · ") || "Pronto";
}
function paintOpenTabs(progress) {
  if (!progress) return;
  openTabsRunning = Boolean(progress.running);
  updateAgencyButtons();
  $('openTabsStop').classList.toggle('is-hidden', !openTabsRunning);
  const names = {new:"Nuovo",updated:"Aggiornato",unchanged:"Invariato",review:"Da verificare",skipped:"Escluso",error:"Errore"};
  const labels = {new:"nuovi",updated:"aggiornati",unchanged:"invariati",review:"da verificare",skipped:"esclusi",error:"errori"};
  const items = progress.results || [];
  const counts = Object.entries(labels).flatMap(([key,label]) => {
    const count=items.filter(item=>item.state===key).length;
    return count ? [`${count} ${label}`] : [];
  });
  $('openTabsProgress').textContent = [progress.message, progress.total ? `${progress.processed}/${progress.total} esiti disponibili` : ""].filter(Boolean).join(" · ");
  const summary = $('openTabsSummary');
  const byReason = new Map();
  for (const item of items) {
    if ((item.state === "review" || item.state === "error") && item.message) {
      byReason.set(item.message, (byReason.get(item.message) ?? 0) + 1);
    }
  }
  const confirmed = items.filter(item => ["new", "updated", "unchanged"].includes(item.state)).length;
  const changed = items.filter(item => ["new", "updated"].includes(item.state)).length;
  const reasons = [...byReason.entries()].sort((a,b) => b[1] - a[1]).slice(0, 3)
    .map(([reason, count]) => `${count} × ${reason}`);
  summary.hidden = !items.length;
  summary.textContent = [
    changed ? `${changed} salvate · ${confirmed} confermate in archivio`
      : confirmed ? `${confirmed} già presenti, nessuna nuova modifica confermata` : "Nessun annuncio confermato in archivio",
    counts.join(" · "),
    progress.sourceReportPending ? "Riepilogo Fonti da aggiornare" : "",
    !progress.running ? reasons.join(" ") : "",
  ].filter(Boolean).join(" · ");
  const report = $('openTabsReport');
  report.hidden = !items.length;
  if (!progress.running && byReason.size) report.open = true;
  if (progress.running && !items.length) report.open = false;
  if (items.length < displayedOpenTabResults) {
    $('openTabsResults').replaceChildren();
    displayedOpenTabResults = 0;
  }
  const pending = items.slice(displayedOpenTabResults);
  if (pending.length) {
    $('openTabsResults').insertAdjacentHTML("beforeend", pending.map(item => `<li><strong>${esc(names[item.state])}</strong> · ${esc(item.url)}${item.message ? `<p>${esc(item.message)}</p>` : ""}</li>`).join(""));
    displayedOpenTabResults = items.length;
  }
}
window.propertyWorker.onAgencyProgress?.(paintAgencyRead);
window.propertyWorker.onOpenTabsProgress?.(paintOpenTabs);
void window.propertyWorker.getAgencySources?.().then(({sources,progress,openTabs}) => {
  desktopSources = sources;
  const button = source => `<button type="button" class="button secondary agency-source" ${source.portal?'data-portal-open':'data-agency-browse'}="${esc(source.id)}">${source.icon ? `<img alt="" src="./source-icons/${esc(source.icon)}">` : `<span class="agency-monogram" aria-hidden="true">${esc(source.label.slice(0,2).toUpperCase())}</span>`}<span>${esc(source.label)}</span></button>`;
  $('agencyButtons').innerHTML = sources.filter(source => !source.portal).map(button).join("");
  $('portalButtons').innerHTML = sources.filter(source => source.portal).map(button).join("");
  paintAgencyRead(progress);
  paintOpenTabs(openTabs);
}).catch(() => { $('agencyProgress').textContent = "Elenco delle fonti non disponibile."; });
const dateFormatter = new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const fmtTime = (value) =>
  value
    ? timeFormatter.format(new Date(value))
    : "—";
const fmtDate = (value) =>
  value
    ? dateFormatter.format(new Date(value))
    : "—";
const guide = (step) =>
  GUIDE[step] ?? {
    label: String(step ?? "Elaborazione").replaceAll("_", " "),
    doing: "Il programma sta completando questo passaggio.",
    next: "L’avanzamento sarà salvato automaticamente.",
  };
/* Le sezioni di servizio restano chiuse finché non servono davvero.
 * Quando qualcosa punta al loro interno, la sezione si apre da sola. */
function revealSection(node) {
  if (!node) return null;
  if (node.tagName === "DETAILS") node.open = true;
  let parent = node.parentElement;
  while (parent) {
    if (parent.tagName === "DETAILS") parent.open = true;
    parent = parent.parentElement;
  }
  return node;
}
/* La pagina mostra una sezione per volta: prima di scorrere verso qualcosa
 * bisogna portare in vista la sezione che lo contiene, altrimenti si scorre
 * verso un nodo nascosto. Cio che non sta in una sezione di servizio
 * appartiene alla lavorazione. */
function goTo(id) {
  const target = document.getElementById(id);
  const view = id === 'worker-v2' ? id : target?.closest("details.section")?.id;
  if (!["worker-v2", "agencies", "sync", "settings"].includes(view)) return;
  const node = revealSection(target);
  document.body.dataset.workerView = view;
  markActiveNav(view);
  node.scrollIntoView({ behavior: "smooth", block: "start" });
  void updateWorkerV2Viewport();
}

let workerV2Update = 0;
async function updateWorkerV2Viewport() {
  if (!window.propertyWorker.workerV2Viewport) return;
  const version = ++workerV2Update;
  const viewport = $('workerV2Viewport'), visible = document.body.dataset.workerView === 'worker-v2';
  const rect = viewport.getBoundingClientRect();
  try {
    await window.propertyWorker.workerV2Viewport({ visible, theme: document.documentElement.dataset.theme, bounds: { x: Math.max(0, Math.round(rect.x)), y: Math.max(0, Math.round(rect.y)), width: Math.max(0, Math.round(rect.width)), height: Math.max(0, Math.round(rect.height)) } });
    if (version === workerV2Update) $('workerV2Retry').classList.add('is-hidden');
  } catch (error) {
    if (version !== workerV2Update) return;
    $('workerV2Status').textContent = `Worker non disponibile: ${error.message}. Chiudi l'eventuale laboratorio Territorio aperto e riprova.`;
    $('workerV2Retry').classList.remove('is-hidden');
  }
}
new ResizeObserver(() => { void updateWorkerV2Viewport(); }).observe($('workerV2Viewport'));
new MutationObserver(() => { void updateWorkerV2Viewport(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
/* La tappa «Cronologia» dice quanto ha gia in memoria, come le altre tappe
 * dicono il proprio stato: e lo stesso numero mostrato dentro la sezione. */
function updateHistoryNavHint() {
  const hint = $("historyNavHint");
  if (!hint) return;
  const jobs = Number($("jobCount")?.textContent ?? 0);
  const imports = Number($("completedImportCount")?.textContent ?? 0);
  const total = jobs + imports;
  hint.textContent = total
    ? `${total} ${total === 1 ? "lavoro salvato" : "lavori salvati"}`
    : "Import conclusi e lavori salvati";
}
function markActiveNav(id) {
  document.querySelectorAll(".nav-item[data-scroll]").forEach((item) => {
    item.classList.toggle("is-active", item.dataset.scroll === id);
    if (item.dataset.scroll === id) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  const [eyebrow, title] = SECTION_LABELS[id] ?? SECTION_LABELS.operations;
  if ($("headerSectionEyebrow")) $("headerSectionEyebrow").textContent = eyebrow;
  if ($("headerSectionTitle")) $("headerSectionTitle").textContent = title;
}

function renderWorkspaceInspector() {
  const inspector = $("workspaceInspector");
  if (!inspector || !appState) return;
  const jobs = [
    ...(appState.jobs ?? []),
    ...(appState.refinement?.jobs ?? []),
    ...(appState.completedImports ?? []).map((entry) => entry.job ?? entry),
    ...(appState.refinement?.completedImports ?? []).map((entry) => entry.job ?? entry),
  ].filter(Boolean);
  const workRunActive = Boolean(
    appState.active || appState.streetRun?.active || appState.networkRun?.active || appState.refinement?.active,
  );
  const activeInspectorJob = workRunActive
    ? jobs.find((entry) => entry.id === appState.activeJobId)
    : null;
  const job = activeInspectorJob
    ?? jobs.find((entry) => entry.id === selectedInspectorJobId)
    ?? jobs.find((entry) => entry.id === appState.activeJobId)
    ?? null;
  if (!job) {
    $("inspectorTitle").textContent = "Nessun record selezionato";
    $("inspectorSubtitle").textContent = "Seleziona una riga del registro per vedere stato, impostazioni e prossima azione.";
    $("inspectorBody").innerHTML = `<div class="inspector-empty"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4zM8 9h8M8 13h5"/></svg><b>Il lavoro, senza perdere il filo</b><p>Qui compariranno posizione esatta, anomalie e regole fissate alla partenza.</p></div>`;
    return;
  }
  selectedInspectorJobId = job.id;
  const inspectorRunActive = Boolean(workRunActive && job.id === appState.activeJobId);
  const place = [job.municipality, job.street, civicNumberFromJob(job)].filter(Boolean).join(" · ") || `Ricerca ${job.id.slice(0, 8)}`;
  const acquisitionProgress = job.acquisition?.acquisitionProgress;
  const total = Number(job.import_progress?.total ?? job.total_properties ?? 0);
  const liveCompleted = job.id === appState.activeJobId && Number.isFinite(appState.propertyProgress?.completed)
    ? Number(appState.propertyProgress.completed ?? 0)
    : 0;
  const handled = Math.min(total, Math.max(liveCompleted, Number(job.import_progress?.handled ?? job.processed_properties ?? 0)));
  const remaining = Math.max(0, total - handled);
  const anomalies = Number(job.import_progress?.completedWithAnomalies ?? 0);
  const skipped = Number(job.import_progress?.skipped ?? 0);
  const complete = job.status === "completed";
  const refinement = job.acquisition?.engine === "rifinitura" || job.acquisition?.strategy === "street_refinement";
  const acquisitionRetryable = acquisitionHasRetryableAnomalies(job.acquisition);
  const acquisitionIncomplete = jobAcquisitionIncomplete(job);
  $("inspectorTitle").textContent = place;
  $("inspectorSubtitle").textContent = inspectorRunActive
    ? refinement ? "Rifinitura in corso" : "Lavorazione in corso"
    : refinement ? "Rifinitura salvata" : "Lavorazione salvata";
  const primary = workRunActive
    ? `<button class="button secondary" data-scroll="operationConsole">Apri centro operativo</button>`
    : complete
      ? `<button class="button secondary" data-${refinement ? "refinement-detail-job" : "detail-job"}="${job.id}">Apri riepilogo</button>`
      : acquisitionIncomplete
        ? `<button class="button primary" data-resume-acquisition="${job.id}">${acquisitionRetryable ? "Riprova anomalie SISTER" : "Continua acquisizione"}</button>`
        : `<button class="button primary" data-resume-job="${job.id}">${job.import_started_at ? "Riprendi dal punto salvato" : refinement ? "Avvia rifinitura" : "Avvia import"}</button>`;
  const liveProgress = appState.propertyProgress
    ?? (appState.streetRun?.active ? appState.streetRun?.progress : null)
    ?? (appState.networkRun?.active ? appState.networkRun?.progress : null)
    ?? (appState.refinement?.active ? appState.refinement?.progress : null);
  const liveIndex = Number(liveProgress?.index ?? liveProgress?.current ?? 0);
  const liveTotal = Number(liveProgress?.total ?? total ?? 0);
  const liveAddress = liveProgress?.address ?? null;
  const liveMessage = liveProgress?.message
    ?? (appState.active ? guide(appState.currentStep).doing : "Preparazione del prossimo record");
  const currentSection = inspectorRunActive ? `
    <section class="inspector-section inspector-current" aria-live="polite">
      <p class="eyebrow">Adesso</p>
      ${liveIndex ? `<span class="inspector-position">${fmtCount(liveIndex)} di ${fmtCount(liveTotal)}</span>` : ""}
      <b>${esc(liveAddress ?? "Sto preparando il prossimo record")}</b>
      <small>${esc(liveMessage)}</small>
    </section>` : "";
  const settingsSection = inspectorRunActive
    ? `<details class="inspector-disclosure"><summary>Regole fissate per questa run</summary><p>${esc(riassuntoAcquisizione(job.acquisition) || "Impostazioni storiche non disponibili")}</p></details>`
    : `<section class="inspector-section"><p class="eyebrow">Impostazioni fissate</p><p>${esc(riassuntoAcquisizione(job.acquisition) || "Impostazioni storiche non disponibili")}</p></section>`;
  $("inspectorBody").innerHTML = `
    <section class="inspector-section"><span class="inspector-status ${inspectorRunActive ? "is-running" : complete ? "is-complete" : job.import_started_at ? "is-paused" : "is-ready"}">${inspectorRunActive ? "In corso" : complete ? "Completata" : job.import_started_at ? "In pausa" : acquisitionIncomplete ? "Acquisizione incompleta" : "Pronta"}</span></section>
    ${currentSection}
    <section class="inspector-section inspector-phase"><p class="eyebrow">Acquisizione SISTER</p><b>${acquisitionProgress ? esc(acquisitionResultCopy(job.acquisition)) : "Raccolta storica conservata"}</b><small>${acquisitionProgress ? esc(statoAcquisizione(acquisitionProgress)?.detail ?? "Acquisizione percorsa") : "Immobili, intestatari e quote disponibili nel record."}</small></section>
    <section class="inspector-section inspector-phase"><p class="eyebrow">Import Cloud</p><progress class="inspector-progress" max="${Math.max(1, total)}" value="${handled}" aria-label="${fmtCount(handled)} di ${fmtCount(total)} righe concluse"></progress><b>${fmtCount(handled)} di ${fmtCount(total)} righe concluse</b><small>${remaining ? `${fmtCount(remaining)} righe ancora aperte; la posizione esatta è nel dettaglio.` : total ? "Tutte le righe risultano concluse" : "Import non ancora disponibile"}</small></section>
    <section class="inspector-section"><p class="eyebrow">Esito registrato</p><dl class="inspector-stats"><div><dt>Eseguite</dt><dd>${fmtCount(Math.max(0, handled - anomalies - skipped))}</dd></div><div><dt>Anomalie</dt><dd>${fmtCount(anomalies)}</dd></div><div><dt>Saltate</dt><dd>${fmtCount(skipped)}</dd></div><div><dt>Proprietari</dt><dd>${fmtCount(job.total_people ?? 0)}</dd></div></dl></section>
    ${settingsSection}
    <div class="inspector-actions">${primary}<button class="button quiet" data-${refinement ? "refinement-detail-job" : "detail-job"}="${job.id}">Vedi tutte le righe</button></div>`;
}
function lockSecondaryPageActions(locked) {
  for (const id of ["refinement", "portoni", "sync", "history", "settings"]) {
    const section = $(id);
    if (!section) continue;
    /* Gli archivi restano consultabili durante qualsiasi run. Blocchiamo solo
     * l'avvio di un secondo motore: rendere inert l'intera pagina cancellava
     * di fatto contesto, dettagli e memoria proprio mentre servivano. */
    const sectionLocked = locked
      && !(id === "portoni" && appState?.portoni?.active)
      && !(id === "refinement" && appState?.refinement?.active);
    section.toggleAttribute("data-operation-locked", sectionLocked);
  }
  const starts = ["refinementStart", "portoniStart", "portoniBlank", "requestArchiveStart", "requestArchiveNew", "mandateArchiveStart", "mandateArchiveNew"];
  for (const id of starts) {
    const control = $(id);
    if (!control) continue;
    const ownRun = (id.startsWith("refinement") && appState?.refinement?.active)
      || (id.startsWith("portoni") && appState?.portoni?.active)
      || (id.startsWith("request") && appState?.requestArchive?.active)
      || (id.startsWith("mandate") && appState?.mandateArchive?.active);
    if (locked && !ownRun) control.disabled = true;
  }
}
const RUN_SLIDES = ["civic", "street", "network"];
function setRunSlide(slide) {
  if (!RUN_SLIDES.includes(slide)) return;
  selectedRunSlide = slide;
  const index = RUN_SLIDES.indexOf(slide);
  document.querySelector(".run-carousel")?.setAttribute("data-active-slide", slide);
  document.querySelectorAll("[data-run-slide]").forEach((panel) => panel.classList.toggle("is-selected", panel.dataset.runSlide === slide));
  document.querySelectorAll("[data-run-status]").forEach((pill) => pill.classList.toggle("is-selected", pill.dataset.runStatus === slide));
  document.querySelectorAll("[data-run-slide-target]").forEach((button) => {
    const selected = button.dataset.runSlideTarget === slide;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-selected", String(selected));
    if (selected && button.dataset.runDescription && $("runModeDescription"))
      $("runModeDescription").textContent = button.dataset.runDescription;
  });
  if ($("runCarouselPosition")) $("runCarouselPosition").textContent = `${index + 1} di ${RUN_SLIDES.length}`;
}
function moveRunSlide(direction) {
  const current = RUN_SLIDES.indexOf(selectedRunSlide);
  const delta = direction === "previous" ? -1 : 1;
  setRunSlide(RUN_SLIDES[(current + delta + RUN_SLIDES.length) % RUN_SLIDES.length]);
}
function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("is-visible"), 3500);
}
const fmtCount = (value) =>
  String(Math.max(0, Math.trunc(Number(value ?? 0)))).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    ".",
  );
const fmtNamedCount = (value, singular, plural) =>
  `${fmtCount(value)} ${Number(value ?? 0) === 1 ? singular : plural}`;
function commandIdentity(target) {
  const action = target.dataset.updateAction
    ? `update-${target.dataset.updateAction}`
    : (target.dataset.action ??
      (target.dataset.runSlideTarget ? `run-slide-${target.dataset.runSlideTarget}` : null) ??
      (target.dataset.activityMode ? `activity-mode-${target.dataset.activityMode}` : null) ??
      (target.dataset.carouselDirection ? `carousel-${target.dataset.carouselDirection}` : null) ??
      (target.dataset.scroll
        ? `navigate-${target.dataset.scroll}`
        : target.dataset.mode
          ? `mode-${target.dataset.mode}`
          : target.dataset.prompt
            ? `prompt-${target.dataset.prompt}`
            : target.dataset.reviewDecision
              ? `review-${target.dataset.reviewDecision}`
              : target.dataset.skipProperty
                ? "skip-property"
                 : target.dataset.resumeJob
                   ? "resume-job"
                  : target.dataset.resumeAcquisition
                    ? "resume-acquisition"
                   : target.dataset.detailJob
                    ? "job-details"
                    : target.dataset.refinementDetailJob
                      ? "refinement-details"
                    : target.dataset.completedSession
                      ? "completed-session"
                      : target.dataset.cancelJob
                        ? "cancel-job"
                        : target.dataset.cancelDialog
                          ? `cancel-dialog-${target.dataset.cancelDialog}`
                          : target.id || "button"));
  const explicit = {
      "activity-mode-direct_contact": "Attività: autocompila contatto diretto",
      "activity-mode-plain": "Attività: generica",
      "activity-mode-killer": "Attività: killer",
      "activity-mode-none": "Attività: nessuna",
      checkButton: "Controlla collegamenti",
      chromeButton: "Apri Chrome di lavoro",
      chooseExcelButton: "Scegli file Excel",
      openOperationLogButton: "Apri registro operativo",
      importV2DiagnosticsButton: "Esegui diagnostica Import V2 in sola lettura",
      startButton: "Avvia lavorazione",
      streetRunStart: "Avvia acquisizione via completa",
      streetRegistryStart: "Lavora la prossima via del registro",
      streetRegistryRefresh: "Aggiorna la coda del registro",
      networkRegistryStart: "Avvia Rete proprietari dalle vie",
      networkRegistryPause: "Ferma Rete proprietari dopo la via corrente",
      networkRegistryRefresh: "Aggiorna il registro vie",
      streetRunCancel: "Metti in pausa e conserva acquisizione via",
      streetRunAbandon: "Ferma e abbandona acquisizione via",
      networkRunStart: "Esplora rete proprietaria",
      networkRunCancel: "Metti in pausa e conserva esplorazione rete",
      networkFilterReset: "Azzera i filtri della coda",
      "import-dialog-confirm": "Avvia l'import dell'acquisizione",
      "import-dialog-close": "Chiudi la finestra dell'import",
      stopAfterNextImportButton: "Pausa dopo questo immobile",
      stopAllButton: "Ferma tutte le operazioni",
      requestArchiveStart: "Sincronizza archivio richieste",
      requestArchiveCancel: "Interrompi sincronizzazione richieste",
      requestArchiveNew: "Avvia nuova sincronizzazione richieste",
      mandateArchiveStart: "Sincronizza archivio incarichi",
      mandateArchiveCancel: "Interrompi sincronizzazione incarichi",
      mandateArchiveNew: "Avvia nuova sincronizzazione incarichi",
      completedImportsLoadMore: "Carica altre sessioni",
      softwareUpdateAction: "Gestisci aggiornamento",
      softwareUpdateCancel: "Interrompi download aggiornamento",
      updateButton: "Gestisci aggiornamento",
      portoniStart: "Acquisisci scheda Portoni da SISTER",
      portoniBlank: "Crea scheda Portoni vuota",
      portoniCancel: "Metti in pausa scheda Portoni",
      portoniSave: "Salva bozza Portoni",
      portoniGenerate: "Genera PDF Portoni",
      portoniToggle: "Comprimi o espandi tabella Portoni",
    },
    navigation = {
      operations: "Apri sezione Lavora",
      sync: "Apri sezione Sincronizza",
      history: "Apri sezione Cronologia",
      settings: "Apri sezione Impostazioni",
      portoni: "Apri sezione Portoni",
    };
  const label =
    explicit[target.id] ??
    (target.dataset.scroll ? navigation[target.dataset.scroll] : null) ??
    target.getAttribute("aria-label") ??
    target.textContent?.replace(/\s+/g, " ").trim() ??
    action;
  return { action, label: label.slice(0, 160) };
}
function reportUiAction(command, status, detail = null) {
  window.propertyWorker
    .recordUiAction?.({
      action: command.action,
      label: command.label,
      status,
      detail,
    })
    .catch(() => undefined);
}
function setUiCommand(command, status, detail) {
  latestUiCommand = {
    ...command,
    id: ++uiCommandSequence,
    status,
    detail,
    at: new Date().toISOString(),
  };
  renderCommandMonitor();
}
async function executeButtonCommand(target, command, work) {
  if (target.dataset.commandRunning === "true") {
    setUiCommand(command, "running", "Il comando è già in esecuzione");
    toast(`Comando già in esecuzione: ${command.label}`);
    return;
  }
  target.dataset.commandRunning = "true";
  target.setAttribute("aria-busy", "true");
  setUiCommand(command, "running", "Comando ricevuto, avvio in corso");
  toast(`Comando ricevuto: ${command.label}`);
  reportUiAction(command, "started");
  try {
    const result = await work();
    if (result === COMMAND_CANCELLED) {
      setUiCommand(
        command,
        "cancelled",
        "Operazione annullata prima dell’avvio",
      );
      reportUiAction(command, "cancelled");
      return;
    }
    setUiCommand(command, "completed", "Comando eseguito correttamente");
    reportUiAction(command, "completed");
    return result;
  } catch (error) {
    const detail = error?.message ?? String(error);
    setUiCommand(command, "failed", detail);
    reportUiAction(command, "failed", detail);
    toast(`Errore: ${detail}`);
    throw error;
  } finally {
    delete target.dataset.commandRunning;
    target.removeAttribute("aria-busy");
  }
}
function currentOperation() {
  const request = appState?.requestArchive,
    mandate = appState?.mandateArchive,
    street = appState?.streetRun,
    property = appState?.propertyProgress;
  if (appState?.stoppingAll)
    return {
      status: "warning",
      title: "Arresto globale in corso",
      detail:
        "Interrompo le operazioni attive e conservo soltanto gli stati recuperabili.",
      position: "Ferma tutto",
      percent: null,
    };
  if (appState?.pausingJobId)
    return {
      status: "warning",
      title: "Pausa richiesta e acquisita",
      detail:
        "Completo l’azione atomica corrente e salvo l’avanzamento prima di fermarmi.",
      position: "Arresto sicuro",
      percent: null,
    };
  if (appState?.skippingPropertyId && property)
    return {
      status: "warning",
      title: `Skip della voce ${fmtCount(property.index)} di ${fmtCount(property.total)}`,
      detail:
        property.address ??
        "Completo il passaggio atomico e continuo con la voce successiva.",
      position: `${fmtCount(property.index)}/${fmtCount(property.total)}`,
      percent: property.total ? (property.index / property.total) * 100 : null,
    };
  if (appState?.active && property)
    return property.workerCount > 1 ? {
      status: "running",
      title: `Importazione di ${fmtCount(property.total)} immobili · due finestre`,
      detail: `${property.message} · Voce ${fmtCount(property.index)} · ${property.address ?? "Immobile senza indirizzo"}`,
      position: `${fmtCount(property.completed ?? 0)}/${fmtCount(property.total)}`,
      percent: property.total ? ((property.completed ?? 0) / property.total) * 100 : null,
    } : {
      status: "running",
      title: `Importazione di ${fmtCount(property.total)} immobili`,
      detail: `Voce ${fmtCount(property.index)} di ${fmtCount(property.total)} · ${property.address ?? "Immobile senza indirizzo"} · ${property.message}`,
      position: `${fmtCount(property.index)}/${fmtCount(property.total)}`,
      percent: property.total
        ? ((property.index - 1) / property.total) * 100
        : null,
    };
  if (appState?.active) {
    const job = currentJob(),
      total = job?.total_properties ?? 0,
      processed = job?.processed_properties ?? 0;
    return {
      status: "running",
      title: total
        ? `Importazione programmata: ${fmtCount(total)} immobili`
        : guide(appState.currentStep).label,
      detail: total
        ? `Completati ${fmtCount(processed)} di ${fmtCount(total)} · ${guide(appState.currentStep).doing}`
        : guide(appState.currentStep).doing,
      position: total
        ? `${fmtCount(processed)}/${fmtCount(total)}`
        : "In corso",
      percent: total ? (processed / total) * 100 : null,
    };
  }
  if (street?.active) {
    const progress = street.progress,
      checkpoint = street.checkpoint,
      variantTotal =
        progress?.variantTotal ?? checkpoint?.variants?.length ?? 0,
      variantIndex =
        (progress?.variantIndex ?? checkpoint?.currentVariantIndex ?? 0) + 1,
      current = progress?.current ?? 0,
      total = progress?.total ?? 0;
    return {
      status: street.cancelling ? "warning" : "running",
      title: `Acquisizione via completa · variante ${fmtCount(variantIndex)} di ${fmtCount(variantTotal)}`,
      detail: total
        ? `Voce ${fmtCount(current)} di ${fmtCount(total)}${progress?.address ? ` · ${progress.address}` : ""}`
        : "Preparazione ed estrazione dell’elenco; civico ricavato dalla riga",
      position: total
        ? `${fmtCount(current)}/${fmtCount(total)}`
        : `${fmtCount(variantIndex)}/${fmtCount(variantTotal)}`,
      percent: total
        ? (current / total) * 100
        : variantTotal
          ? ((variantIndex - 1) / variantTotal) * 100
          : null,
    };
  }
  if (request?.active) {
    const p = request.progress;
    return {
      status: request.cancelling ? "warning" : "running",
      title: p?.total
        ? `Importazione di ${fmtCount(p.total)} richieste`
        : `Indicizzazione archivio richieste`,
      detail: p?.total
        ? `Voce ${fmtCount(p.index)} di ${fmtCount(p.total)} · ${p.title}`
        : (p?.title ?? "Ricerca di tutte le voci disponibili"),
      position: p?.total
        ? `${fmtCount(p.index)}/${fmtCount(p.total)}`
        : `Pagina ${fmtCount(p?.index ?? 0)}`,
      percent: p?.total ? (p.index / p.total) * 100 : null,
    };
  }
  if (mandate?.active) {
    const p = mandate.progress;
    return {
      status: mandate.cancelling ? "warning" : "running",
      title: p?.total
        ? `Importazione di ${fmtCount(p.total)} incarichi`
        : `Indicizzazione archivio incarichi`,
      detail: p?.total
        ? `Voce ${fmtCount(p.index)} di ${fmtCount(p.total)} · ${p.title}`
        : (p?.title ?? "Ricerca di tutte le voci disponibili"),
      position: p?.total
        ? `${fmtCount(p.index)}/${fmtCount(p.total)}`
        : `Pagina ${fmtCount(p?.index ?? 0)}`,
      percent: p?.total ? (p.index / p.total) * 100 : null,
    };
  }
  if (appState?.softwareUpdate?.status === "downloading")
    return {
      status: "running",
      title: "Scaricamento aggiornamento worker",
      detail: appState.softwareUpdate.message,
      position: `${Math.round(appState.softwareUpdate.percent ?? 0)}%`,
      percent: appState.softwareUpdate.percent ?? 0,
    };
  if (latestUiCommand) {
    const map = {
      running: "running",
      completed: "success",
      failed: "error",
      cancelled: "warning",
    };
    return {
      status: map[latestUiCommand.status] ?? "idle",
      title: latestUiCommand.label,
      detail: latestUiCommand.detail,
      position:
        latestUiCommand.status === "running"
          ? "In esecuzione"
          : latestUiCommand.status === "completed"
            ? "Eseguito"
            : latestUiCommand.status === "failed"
              ? "Errore"
              : "Annullato",
      percent: null,
    };
  }
  return {
    status: "idle",
    title: "In attesa di un comando",
    detail: "Ogni clic, avanzamento ed errore verrà mostrato qui.",
    position: "Pronto",
    percent: null,
  };
}
function renderCommandMonitor() {
  const monitor = $("commandMonitor");
  if (!monitor) return;
  const operation = currentOperation(),
    bar = $("commandMonitorProgress");
  monitor.className = `command-monitor is-${operation.status}`;
  $("commandMonitorTitle").textContent = operation.title;
  $("commandMonitorDetail").textContent = operation.detail;
  $("commandMonitorPosition").textContent = operation.position;
  bar.classList.toggle("is-hidden", operation.percent == null);
  bar.querySelector("span").style.width =
    `${Math.max(0, Math.min(100, operation.percent ?? 0))}%`;
}
function renderRunControls() {
  const parallelActive = Number(appState?.crmImportConcurrency ?? 1) > 1;
  const canScheduleStop =
    Boolean(appState?.active) ||
    Boolean(appState?.streetRun?.active) ||
    Boolean(appState?.networkRun?.active) ||
    Boolean(appState?.requestArchive?.active) ||
    Boolean(appState?.mandateArchive?.active);
  const button = $("stopAfterNextImportButton");
  if (!button) return;
  const scheduled = Boolean(appState?.stopAfterNextImport);
  button.classList.toggle("is-hidden", !canScheduleStop);
  button.disabled = Boolean(appState?.stoppingAll);
  button.setAttribute("aria-pressed", String(scheduled));
  button.textContent = scheduled
    ? "Annulla pausa programmata"
    : parallelActive
      ? "Pausa dopo gli immobili in corso"
      : "Pausa dopo questo immobile";
  $("stopAfterNextImportStatus").textContent = scheduled
    ? parallelActive
      ? "Concludo gli immobili già in corso nelle due finestre, salvo i checkpoint e metto in pausa il resto della run."
      : "Concludo l'immobile corrente, salvo il checkpoint e metto in pausa il resto della run."
    : canScheduleStop
      ? "Puoi richiedere la pausa in qualsiasi momento durante la run."
      : "Disponibile appena parte una run.";
}

function renderRetryMonitor() {
  const panel = $("retryMonitor"), telemetry = appState?.retryMonitor;
  if (!panel) return;
  panel.classList.toggle("is-hidden", !telemetry);
  if (!telemetry) return;

  const runLabels = {
    import: "Import immobili",
    street: "Long run via",
    network: "Esplorazione rete",
    requests: "Sincronizzazione richieste",
    mandates: "Sincronizzazione incarichi",
  };
  const maximum = Math.max(1, Number(telemetry.maximumAttempts) || 3);
  const attempt = Math.max(1, Math.min(maximum, Number(telemetry.attempt) || 1));
  const remainingSeconds = telemetry.nextRetryAt
    ? Math.max(0, Math.ceil((new Date(telemetry.nextRetryAt).getTime() - Date.now()) / 1000))
    : 0;
  const elapsedSeconds = telemetry.status === "running" && telemetry.updatedAt
    ? Math.max(0, Math.floor((Date.now() - new Date(telemetry.updatedAt).getTime()) / 1000))
    : 0;
  const clockSeconds = telemetry.status === "waiting" ? remainingSeconds : elapsedSeconds;
  const minutes = String(Math.floor(clockSeconds / 60)).padStart(2, "0");
  const seconds = String(clockSeconds % 60).padStart(2, "0");
  const labels = {
    running: [`Tentativo ${attempt} di ${maximum}`, "Il passaggio è in corso. Il timer misura da quanto sto lavorando."],
    waiting: [`Prossimo tentativo ${attempt} di ${maximum}`, `Riprovo automaticamente tra ${remainingSeconds} secondi.`],
    succeeded: ["Passaggio riuscito", `Completato al tentativo ${attempt} di ${maximum}.`],
    exhausted: ["Tentativi esauriti", `Il passaggio richiede attenzione dopo ${maximum} tentativi.`],
  };
  const [title, detail] = labels[telemetry.status] ?? labels.running;
  panel.className = `retry-monitor is-${telemetry.status}`;
  $("retryMonitorTitle").textContent = title;
  $("retryMonitorDetail").textContent = `${telemetry.operation}. ${detail}`;
  $("retryMonitorRunType").textContent = runLabels[telemetry.runType] ?? "Run";
  $("retryMonitorTimer").textContent = `${minutes}:${seconds}`;
  $("retryMonitorAttempts").innerHTML = Array.from({ length: maximum }, (_, index) => {
    const number = index + 1;
    const state = telemetry.status === "succeeded" && number === attempt
      ? "is-success"
      : telemetry.status === "exhausted" && number <= attempt
        ? "is-error"
        : number < attempt
          ? "is-complete"
          : number === attempt
            ? "is-current"
            : "";
    return `<li class="${state}"><span>${number}</span><small>${number === attempt ? "Ora" : number < attempt ? "Fatto" : "Pronto"}</small></li>`;
  }).join("");
}
function completedJobs() {
  return (appState?.completedImports ?? []).map((item) => item.job);
}
function allSavedJobs() {
  return [...(appState?.jobs ?? []), ...(appState?.refinement?.jobs ?? [])];
}
function currentJob() {
  return [...(appState?.jobs ?? []), ...completedJobs()].find(
    (job) => job.id === appState?.activeJobId,
  );
}

function errorAdvice(job, error) {
  const raw = String(error ?? job?.error_message ?? "");
  const text = raw.toLowerCase();
  const status = job?.status,
    details = job?.error_details ?? {},
    portalAction = String(details.action ?? ""),
    operation = String(details.operationLabel ?? "");
  if (
    portalAction === "job-graph-integrity" ||
    portalAction === "job-ownership-integrity" ||
    text.includes("006_property_worker_archives")
  )
    return {
      cause:
        "L’archivio dati non è ancora aggiornato alla versione richiesta dal programma.",
      steps: [
        "Non riprendere questa lavorazione: il programma l’ha fermata prima di modificare il gestionale.",
        "Applica la migration 006_property_worker_archives.sql al progetto Supabase condiviso.",
        "Dopo l’aggiornamento avvia una nuova acquisizione SISTER: i vecchi lavori incompleti non verranno riutilizzati.",
      ],
      action: "schema",
      operation: operation || "Controllo integrità della lavorazione",
    };
  if (portalAction === "person-multiple-exact-matches")
    return {
      cause: "Nel gestionale esistono più schede con lo stesso codice fiscale; la nuova regola ne seleziona una automaticamente.",
      steps: [
        "Premi “Riprendi lavorazione”.",
        "Il worker verificherà le schede e ne sceglierà una casualmente.",
        "L’import proseguirà senza creare un nuovo nominativo.",
      ],
      action: "selected-person",
      operation: operation || "Scelta del nominativo esistente",
    };
  if (
    portalAction === "person-field-missing" &&
    details.selectorKey === "personFirstName"
  )
    return {
      cause:
        "Il programma ha confuso la scheda di un nominativo già esistente con la finestra per crearne uno nuovo.",
      steps: [
        "Non devi compilare nuovamente il nominativo.",
        "Lascia aperta la sua scheda nel gestionale.",
        "Premi “Riprova questo passaggio”: la versione aggiornata riconoscerà la scheda e passerà direttamente all’immobile.",
      ],
      action: "portal",
      operation: operation || "Passaggio dal nominativo all’immobile",
    };
  if (
    portalAction.startsWith("phone-") ||
    portalAction.startsWith("person-contact-")
  )
    return {
      cause:
        "Il gestionale non ha completato la verifica o l’assegnazione dei recapiti.",
      steps: [
        "Lascia aperta la scheda del nominativo.",
        "Il programma controllerà di nuovo i recapiti già presenti senza ricreare la persona.",
        "Se il numero appartiene a un’altra scheda, lo sposterà automaticamente quando la corrispondenza è univoca.",
      ],
      action: "portal",
      operation: operation || "Verifica recapiti Excel",
    };
  if (
    portalAction.startsWith("person-property-") ||
    portalAction.startsWith("property-")
  )
    return {
      cause:
        "Il gestionale non ha completato il passaggio relativo all’immobile.",
      steps: [
        "Lascia aperta la scheda attuale.",
        "Premi “Riprova questo passaggio”: il programma riaprirà il nominativo o l’immobile corretto usando l’identificativo salvato.",
        "Se continua a non riuscire, usa “Salta immobile” per proseguire con gli altri.",
      ],
      action: "portal",
      operation: operation || "Ricerca o compilazione immobile",
    };
  if (portalAction.startsWith("activity-"))
    return {
      cause:
        "La finestra dell’attività non ha terminato il caricamento o non ha confermato il salvataggio.",
      steps: [
        "Non creare l’attività dal nominativo: il programma la riaprirà dalla scheda dell’immobile.",
        "Lascia il gestionale aperto e riprova.",
        "Prima di salvare, il programma ricontrollerà immobile collegato, descrizione e stato.",
      ],
      action: "portal",
      operation: operation || "Attività dall’immobile",
    };
  if (
    status === "session_expired" ||
    (text.includes("sessione") && text.includes("scad"))
  )
    return {
      cause: "La sessione del portale non è più valida.",
      steps: [
        "Apri Chrome di lavoro.",
        "Accedi di nuovo al portale indicato, senza chiudere la scheda.",
        "Torna qui e premi “Ho effettuato l’accesso, riprendi”.",
      ],
      action: "session",
    };
  if (
    status === "data_incomplete" ||
    text.includes("mancant") ||
    text.includes("quota")
  )
    return {
      cause:
        "Uno o più dati indispensabili non sono disponibili o non sono leggibili con certezza.",
      steps: [
        "Apri “Correggi dati qui sotto”.",
        "Compila i campi evidenziati usando il dato visibile su SISTER.",
        "Salva e riprendi: il programma continuerà dal passaggio successivo.",
      ],
      action: "data",
    };
  if (
    status === "needs_review" ||
    text.includes("più") ||
    text.includes("merge")
  )
    return {
      cause:
        "Il programma ha trovato più possibilità e non vuole scegliere quella sbagliata.",
      steps: [
        "Controlla nel gestionale quale scheda è corretta.",
        "Se serve, completa il merge o la scelta manualmente.",
        "Premi “Ho risolto nel gestionale, riprendi”.",
      ],
      action: "review",
    };
  if (
    status === "portal_error" &&
    (text.includes("campo") ||
      text.includes("luogo di nascita") ||
      text.includes("sesso"))
  )
    return {
      cause: raw,
      steps: [
        "Lascia aperta la finestra Nominativo così com’è.",
        "Premi “Riprova questo passaggio”: il programma riutilizzerà la finestra già aperta.",
        "Se il gestionale mostra più alternative per il luogo di nascita, scegli quella corretta e riprendi.",
      ],
      action: "portal",
    };
  if (
    text.includes("selector") ||
    text.includes("locator") ||
    text.includes("pagina") ||
    status === "portal_error"
  )
    return {
      cause:
        "La pagina del portale è diversa da quella attesa oppure c’è una finestra aperta che copre i comandi.",
      steps: [
        "Lascia aperta la pagina indicata nel gestionale o in SISTER.",
        "Chiudi eventuali messaggi o finestre rimaste a metà.",
        "Premi “Riprova questo passaggio”. Se manca un valore, puoi inserirlo dall’app.",
      ],
      action: "portal",
    };
  return {
    cause:
      "Si è verificato un problema inatteso, ma l’avanzamento precedente è al sicuro.",
    steps: [
      "Attendi il controllo automatico dei collegamenti nella barra in alto.",
      "Quando i sistemi sono verdi, riprova il passaggio.",
      "Se manca un dato, usa “Correggi dati qui sotto”.",
    ],
    action: "unknown",
  };
}

/* Le quattro modalità dell'attività nel gestionale. La regola vale per tutte le
 * run: lavorazioni, long run, richieste e incarichi. */
const ACTIVITY_MODE_HELP = {
  direct_contact: "Senza recapiti usa “Contatto diretto”, “Eseguito” e una descrizione automatica.",
  plain: "Senza recapiti lascia l’attività generica: “Da eseguire” e “Inserire attività”.",
  killer: "Crea sempre un’attività “Eseguito”: con un numero usa “Telefonata” e alterna “Non vende”, “Ci abita”, “Segreteria” e “Rifiutato chiamata”; senza usa “Contatto diretto”.",
  none: "Nessuna attività viene creata nel gestionale, per nessun immobile.",
};
function activityMode() {
  const stored = appState?.preferences?.propertyActivityMode;
  return ACTIVITY_MODE_HELP[stored] ? stored : "direct_contact";
}
/* L'eco immediata del clic: lo stato vero torna con la prossima pubblicazione. */
function renderActivityModeOptimistic(mode) {
  if (appState?.preferences) appState.preferences.propertyActivityMode = mode;
  renderActivityMode();
}
function renderActivityMode() {
  const mode = activityMode();
  document.querySelectorAll("[data-activity-mode]").forEach((button) => {
    const selected = button.dataset.activityMode === mode;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-checked", String(selected));
  });
  $("autoFillDirectContactHelp").textContent = `${ACTIVITY_MODE_HELP[mode]} ${appState?.active ? "La scelta vale dal prossimo immobile non ancora iniziato." : "La scelta viene salvata per la prossima lavorazione."}`;
}
function renderChecks() {
  const wanted = [
    ["chrome", "Chrome"],
    ["sister", "SISTER"],
    ["crm", "Gestionale"],
    ["excel", "File Excel"],
    ["supabase", "Archivio dati"],
  ];
  const rotti = [];
  $("checksGrid").innerHTML = wanted
    .map(([id, label]) => {
      const keep = appState?.sisterKeepAlive,
        browserResult = checks.find((x) => x.id === id),
        keepIsNewer = Date.parse(keep?.checkedAt ?? "") > Date.parse(appState?.connections?.checkedAt ?? ""),
        sisterNotRequired = id === "sister"
          && Boolean(appState?.activeJobId)
          && !["ready", "sister_results_acquired", "properties_extracted", "owners_extracted"].includes(appState?.currentStep);
      // Un timeout isolato del keep-alive non significa che la scheda sia
      // chiusa: il controllo CDP resta autorevole. Sostituiscilo soltanto con
      // un successo o con una sessione esplicitamente scaduta.
      const keepResult =
        id === "sister" && !sisterNotRequired && keepIsNewer && (keep?.ok || keep?.sessionExpired)
          ? {
              ok: keep.ok,
              state: keep.ok ? "ready" : keep.sessionExpired ? "login" : "unreachable",
              detail: keep.ok
                ? `Sessione attiva · ${fmtTime(keep.checkedAt)}`
                : keep.message,
            }
          : null;
      const result = keepResult ?? browserResult;
      if (result && !result.ok) rotti.push({ id, label, state: result.state, detail: result.detail });
      return `<div class="check-item ${result ? (result.ok ? "is-ok" : "is-error") : ""}"><span></span><div><b>${label}</b><small title="${esc(result?.detail ?? "Da controllare")}">${esc(result?.detail ?? "Da controllare")}</small></div></div>`;
    })
    .join("");
  $("chromeButton").classList.toggle("is-hidden", checks.find((check) => check.id === "chrome")?.ok === true);
  renderConnectionState(rotti, checks.length > 0);
}

/**
 * Lo stato dei collegamenti si legge in due posti soltanto: una pastiglia
 * nella barra del titolo, sempre presente, e una barra nella pagina che
 * compare unicamente quando c'e qualcosa da sistemare. La griglia per sistema
 * resta, ma dietro «Dettagli»: serve a chi deve capire quale pezzo manca.
 */
/**
 * L'ultima lavorazione conclusa, accanto alla partenza.
 *
 * Non aggiunge dati: legge la prima voce degli import conclusi, la stessa che
 * la Cronologia mostra per esteso, e riusa il comando che ne apre il
 * riepilogo. Serve a sapere da dove si riparte senza cambiare pagina.
 */
function renderLastRun() {
  const panel = $("lastRunPanel");
  if (!panel) return;
  const ultimo = (appState?.completedImports ?? [])[0];
  const renderKey = ultimo
    ? [
        ultimo.job.id,
        ultimo.job.updated_at ?? ultimo.job.completed_at ?? "",
        ultimo.propertyCount ?? ultimo.properties?.length ?? 0,
        ultimo.peopleCount ?? ultimo.people?.length ?? 0,
      ].join(":")
    : "empty";
  if (renderKey === lastRunRenderKey) return;
  lastRunRenderKey = renderKey;
  if (!ultimo) {
    panel.innerHTML = `<p class="run-last-empty">Nessuna lavorazione conclusa: la prima comparirà qui.</p>`;
    return;
  }
  const job = ultimo.job;
  const luogo = [job.municipality, job.street, civicNumberFromJob(job)].filter(Boolean).join(" · ")
    || `Lavorazione ${job.id.slice(0, 8)}`;
  panel.innerHTML = `
    <div class="run-last-head">
      <span class="run-last-label">Ultima lavorazione</span>
      <span class="run-last-outcome">completata</span>
    </div>
    <b class="run-last-place">${esc(luogo)}</b>
    <span class="run-last-when">${esc(fmtDate(job.completed_at ?? job.updated_at))}</span>
    <dl class="run-last-figures">
      <div><dt>Immobili</dt><dd>${fmtCount(ultimo.propertyCount ?? ultimo.properties?.length ?? 0)}</dd></div>
      <div><dt>Nominativi</dt><dd>${fmtCount(ultimo.peopleCount ?? ultimo.people?.length ?? 0)}</dd></div>
    </dl>
    <button class="text-button run-last-open" data-detail-job="${esc(job.id)}">Apri il riepilogo</button>`;
}
function renderConnectionState(rotti, controllato) {
  const pill = $("connectionPill");
  const alert = $("connectionAlert");
  if (!pill || !alert) return;

  pill.classList.toggle("is-ok", controllato && rotti.length === 0);
  pill.classList.toggle("is-error", rotti.length > 0);
  $("connectionPillLabel").textContent = !controllato
    ? "Controllo in corso"
    : rotti.length === 0
      ? "Tutti i collegamenti pronti"
      : rotti.length === 1
        ? "1 collegamento da sistemare"
        : `${rotti.length} collegamenti da sistemare`;

  alert.classList.toggle("is-hidden", rotti.length === 0);
  if (!rotti.length) return;
  const login = rotti.filter((item) => item.state === "login").map((item) => item.label),
    missing = rotti.filter((item) => item.state === "missing").map((item) => item.label),
    unreachable = rotti.filter((item) => item.state === "unreachable").map((item) => item.label),
    databaseConfiguration = rotti.some((item) => item.id === "supabase" && item.state === "configuration");
  $("configurationButton").classList.toggle("is-hidden", !databaseConfiguration);
  $("connectionAlertTitle").textContent = databaseConfiguration
    ? "Aggiorna il collegamento al nuovo archivio dati."
    : login.length
    ? `Completa l’accesso in ${login.join(" e ")}.`
    : missing.length
      ? `Apri ${missing.join(" e ")} in Chrome.`
      : unreachable.includes("Chrome")
        ? "Chrome di lavoro non è raggiungibile."
        : `Controlla ${rotti.map((item) => item.label).join(" e ")}.`;
}
function currentPhase(step) {
  if (step === "ready") return 0;
  if (
    [
      "sister_results_acquired",
      "properties_extracted",
      "owners_extracted",
      "data_normalized",
    ].includes(step)
  )
    return 1;
  if (step === "acquisition_reviewed") return 2;
  if (
    step === "properties_processed" ||
    [
      "person_searched",
      "person_created_or_updated",
      "person_merge_reviewed",
      "property_searched",
      "property_created_or_updated",
      "activity_created",
      "contacts_matched",
      "owners_linked",
    ].includes(step)
  )
    return 3;
  return 4;
}
function nextStepName(last) {
  const index = STEPS.indexOf(last);
  return index < 0
    ? "properties_processed"
    : STEPS[Math.min(index + 1, STEPS.length - 1)];
}
function renderSteps() {
  const completion = appState?.operationCompletion;
  if (completion) {
    $("operationTitle").textContent = completion.title;
    $("progressPercent").textContent = "100%";
    $("progressBar").style.width = "100%";
    $("workflowSteps").innerHTML = `<li class="workflow-step is-done"><span class="index">✓</span><b>Operazione conclusa<small>${esc(completion.summary)}</small></b></li>`;
    return;
  }
  const nonPropertyRun = appState?.streetRun?.active || appState?.networkRun?.active || appState?.requestArchive?.active || appState?.mandateArchive?.active;
  if (nonPropertyRun) {
    const operation = currentOperation();
    const percent = Math.max(0, Math.min(100, Number(operation?.percent ?? 0)));
    const definitions = appState?.streetRun?.active
      ? [
          ["Preparo la via", "Verifico pagina e varianti esatte"],
          ["Leggo gli immobili", "Raccolgo righe e dati catastali"],
          ["Leggo i proprietari", "Estraggo nominativi, quote e codici fiscali"],
          ["Salvo e importo", "Conservo la coda e avvio il cloud se previsto"],
        ]
      : appState?.networkRun?.active
        ? [
            ["Scelgo i nominativi", "Parto dai codici fiscali verificati"],
            ["Esploro le proprietà", "Attraverso soci e comproprietari"],
            ["Applico le barriere", "Scarto esistenti e immobili non strategici"],
            ["Consolido la coda", "Salvo soltanto candidati verificati"],
          ]
        : [
            ["Apro la ricerca", "Raggiungo automaticamente la pagina corretta"],
            ["Indicizzo le righe", "Raccolgo tutti gli elementi disponibili"],
            ["Sincronizzo i dettagli", "Aggiorno un record alla volta"],
            ["Chiudo il ciclo", "Salvo esito e record da riprovare"],
          ];
    const currentIndex = Math.min(definitions.length - 1, Math.floor(percent / 25));
    $("operationTitle").textContent = operation?.title ?? "Operazione in corso";
    $("progressPercent").textContent = `${Math.round(percent)}%`;
    $("progressBar").style.width = `${percent}%`;
    $("workflowSteps").innerHTML = definitions.map(([label, detail], index) =>
      `<li class="workflow-step ${index < currentIndex ? "is-done" : index === currentIndex ? "is-current" : ""}"><span class="index">${index < currentIndex ? "✓" : index + 1}</span><b>${esc(label)}<small>${esc(detail)}</small></b></li>`,
    ).join("");
    return;
  }
  const job = appState?.jobs?.find((j) => j.id === appState.activeJobId);
  const current = appState?.currentStep ?? job?.current_step ?? "ready",
    phase = currentPhase(current),
    done = current === "completed";
  let percent = [0, 15, 40, 50, 95][phase] ?? 0;
  const p = appState?.propertyProgress;
  if (current === "properties_processed" && p?.total) {
    const completed = Number.isFinite(p.completed)
      ? Number(p.completed)
      : p.index - 1 + (p.stage === "completed" ? 1 : 0);
    percent = Math.round(
      50 + (Math.max(0, Math.min(p.total, completed)) / p.total) * 40,
    );
  }
  if (done) percent = 100;
  $("progressPercent").textContent = `${percent}%`;
  $("progressBar").style.width = `${percent}%`;
  $("workflowSteps").innerHTML = PHASES.map(
    (item, i) =>
      `<li class="workflow-step ${done || i < phase ? "is-done" : i === phase ? "is-current" : ""}"><span class="index">${done || i < phase ? "✓" : i + 1}</span><b>${esc(item.label)}<small>${esc(item.detail)}</small></b></li>`,
  ).join("");
}
function cancelButton(jobId) {
  return jobId
    ? `<button class="button danger" data-cancel-job="${esc(jobId)}">Annulla lavoro</button>`
    : "";
}
function promptButtons(prompt) {
  if (prompt.kind === "merge")
    return `<button class="button primary" data-prompt="confirm">Il merge è corretto</button><button class="button secondary" data-prompt="manual">Lo sistemo manualmente</button>`;
  if (prompt.kind === "decision")
    return `<button class="button primary" data-prompt="confirm">Conferma</button><button class="button secondary" data-prompt="skip">Salta questo caso</button><button class="button secondary" data-prompt="manual">Modifico nel gestionale</button><button class="button danger" data-prompt="review">Segna da verificare</button>`;
  return `<button class="button primary" data-prompt="confirm">${prompt.kind === "acquisition" ? "Acquisisci risultati" : "Ho terminato, continua"}</button>`;
}
function activeBackgroundOperation() {
  return appState?.streetRun?.active
    ? { label: "Long run via", title: "Acquisizione della via in corso", detail: "Leggo varianti, immobili e proprietari. L’avanzamento viene salvato continuamente.", action: "pause-street-run", actionLabel: "Metti in pausa e conserva" }
    : appState?.networkRun?.active
      ? { label: "Rete proprietari", title: "Lavorazione delle vie in corso", detail: "Procedo dal centro verso l’esterno e completo ogni import CRM prima di passare alla via successiva.", action: "pause-network-run", actionLabel: "Pausa dopo questa via e conserva" }
      : appState?.requestArchive?.active
        ? { label: "Sincronizzazione", title: "Sto sincronizzando le richieste", detail: "La pagina necessaria viene aperta automaticamente. I risultati già completati restano salvati.", action: "cancel-request-sync", actionLabel: "Interrompi" }
        : appState?.mandateArchive?.active
          ? { label: "Sincronizzazione", title: "Sto sincronizzando gli incarichi", detail: "La pagina necessaria viene aperta automaticamente. I risultati già completati restano salvati.", action: "cancel-mandate-sync", actionLabel: "Interrompi" }
          : null;
}
function hasActiveBackgroundOperation() {
  return Boolean(activeBackgroundOperation());
}
function hasVisibleForegroundError() {
  return Boolean(appState?.lastError && !hasActiveBackgroundOperation());
}
function renderAction() {
  const panel = $("actionPanel"),
    job = currentJob(),
    completed =
      job?.status === "completed" || appState?.currentStep === "completed";
  if (appState?.configError) {
    panel.className = "now-card is-error";
    panel.innerHTML = `<div class="now-grid"><div class="now-main"><div class="now-label"><span></span>Configurazione necessaria</div><h2>Completa una sola volta le impostazioni</h2><p>Il programma non ha trovato la configurazione interna. Non serve creare un file: inserisci i valori nella sezione avanzata e Windows li proteggerà.</p><div class="now-actions"><button class="button primary" data-action="config">Apri impostazioni</button></div></div><div class="now-side"><h3>Cosa manca</h3><p>${esc(appState.configError)}</p></div></div>`;
    return;
  }
  if (appState?.cloudError) {
    panel.className = "now-card is-warning";
    panel.innerHTML = `<div class="now-grid"><div class="now-main"><div class="now-label"><span></span>Cloud temporaneamente limitato</div><h2>Le operazioni cloud restano ferme in sicurezza</h2><p>Il worker non avvia operazioni cloud che potrebbero lasciare dati incompleti nel gestionale. I dry-run locali e il controllo e download degli aggiornamenti restano disponibili perché non usano Supabase.</p></div><div class="now-side"><h3>Dettaglio</h3><p>${esc(appState.cloudError)}</p></div></div>`;
    return;
  }
  if (appState?.cancellingJobId) {
    panel.className = "now-card is-warning";
    panel.innerHTML = `<div class="now-grid"><div class="now-main"><div class="now-label"><span></span>Arresto sicuro</div><h2>Sto annullando la lavorazione</h2><p>Attendo la fine dell’operazione già iniziata, poi elimino i dati del lavoro.</p></div><div class="now-side"><b>Non chiudere l’app.</b><p>Ti avviserò appena l’annullamento è concluso.</p></div></div>`;
    return;
  }
  if (appState?.prompt) {
    if (appState.prompt.kind === "acquisition-review") {
      panel.className = "now-card";
      panel.innerHTML = `<div class="now-grid"><div class="now-main"><div class="now-label"><span></span>Dati raccolti</div><h2>Controlla immobili e proprietari</h2><p>La raccolta da SISTER è finita. Prima di toccare il gestionale, verifica il riepilogo.</p><div class="now-actions"><button class="button primary" data-action="open-review">Apri il riepilogo</button>${cancelButton(appState.activeJobId)}</div></div><div class="now-side"><h3>Dopo la conferma</h3><p>Inizierò a cercare i nominativi nel gestionale.</p></div></div>`;
      return;
    }
    panel.className = "now-card is-warning";
    panel.innerHTML = `<div class="now-grid"><div class="now-main"><div class="now-label"><span></span>Serve una tua conferma</div><h2>${esc(appState.prompt.title)}</h2><p>${esc(appState.prompt.summary)}</p><div class="now-actions">${promptButtons(appState.prompt)}${cancelButton(appState.activeJobId)}</div></div><div class="now-side"><h3>Perché mi sono fermato?</h3><p>Questa scelta può modificare dati nel gestionale. Attendo la tua decisione per sicurezza.</p></div></div>`;
    return;
  }
  const backgroundRun = activeBackgroundOperation();
  if (backgroundRun) {
    panel.className = "now-card";
    panel.innerHTML = `<div class="operation-current"><div class="now-label"><span></span>${esc(backgroundRun.label)}</div><h2>${esc(backgroundRun.title)}</h2><p>${esc(backgroundRun.detail)}</p><div class="now-actions"><button class="button secondary" data-action="${backgroundRun.action}">${backgroundRun.actionLabel}</button></div><details class="operation-secondary"><summary>Dettagli e protezioni</summary><p>Checkpoint, tentativi e anomalie vengono conservati automaticamente. Se serve una decisione, comparirà qui senza perdere il record corrente.</p></details></div>`;
    return;
  }
  const completion = appState?.operationCompletion;
  if (completion) {
    const stats = Array.isArray(completion.stats) ? completion.stats : [];
    panel.className = "now-card is-success";
    panel.innerHTML = `<div class="now-grid"><div class="now-main"><div class="now-label"><span>✓</span>Operazione completata</div><h2>${esc(completion.title)}</h2><p>${esc(completion.summary)}</p>${stats.length ? `<div class="success-summary">${stats.map((stat) => `<b>${fmtCount(stat.value)} ${esc(stat.label.toLowerCase())}</b>`).join("")}</div>` : ""}</div><div class="now-side"><h3>Tutto concluso con successo</h3><p>Conclusa il ${esc(fmtDate(completion.completedAt))}. Puoi avviare una nuova operazione: questa schermata verrà sostituita automaticamente.</p></div></div>`;
    return;
  }
  if (completed) {
    const properties = job?.processed_properties ?? job?.total_properties ?? 0,
      people = job?.processed_people ?? job?.total_people ?? 0;
    panel.className = "now-card is-success";
    panel.innerHTML = `<div class="now-grid"><div class="now-main"><div class="now-label"><span>✓</span>Import concluso</div><h2>Import eseguito con successo</h2><p>Il gestionale è stato aggiornato e tutti i passaggi risultano completati.</p><div class="success-summary"><b>${properties} immobili completati</b><b>${people} nominativi elaborati</b></div><div class="now-actions"><button class="button primary" data-scroll="completedImports">Vedi cosa è stato importato</button></div></div><div class="now-side"><h3>Nessuna azione richiesta</h3><p>Il lavoro è memorizzato nella sezione “Import effettuati con successo”. Puoi iniziare una nuova lavorazione.</p></div></div>`;
    return;
  }
  if (hasVisibleForegroundError()) {
    const advice = errorAdvice(job, appState.lastError),
      last = guide(job?.last_completed_step),
      next = guide(nextStepName(job?.last_completed_step)),
      property = job?.error_details?.propertyAddress,
      operation = advice.operation ?? job?.error_details?.operationLabel,
      reanalyzePropertyId = typeof job?.error_details?.propertyId === "string" ? job.error_details.propertyId : null;
    panel.className = "now-card is-error";
    panel.innerHTML = `<div class="now-grid"><div class="now-main"><div class="now-label"><span></span>Lavorazione ferma, dati salvati</div><h2>${esc(advice.cause)}</h2>${operation ? `<p><b>Cosa stavo facendo:</b> ${esc(operation)}${property ? ` su ${esc(property)}` : ""}.</p>` : ""}<p>Ultimo punto concluso: <b>${esc(last.label)}</b>. Ripartirò da <b>${esc(next.label)}</b>, senza ricominciare.</p><div class="recovery-box"><b>Cosa fare adesso</b><ol>${advice.steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ol></div><div class="now-actions">${advice.action === "data" || advice.action === "unknown" ? `<button class="button primary" data-action="open-corrections">Correggi dati qui sotto</button>` : ""}<button class="button ${advice.action === "data" ? "secondary" : "primary"}" data-action="resume-current">${advice.action === "session" ? "Ho effettuato l’accesso, riprendi" : advice.action === "review" ? "Ho risolto nel gestionale, riprendi" : advice.action === "selected-person" ? "Ho scelto la scheda corretta, continua" : "Riprova questo passaggio"}</button><button class="button secondary" data-action="checks">Controlla collegamenti</button>${cancelButton(appState.activeJobId)}</div><details class="technical-details"><summary>Dettaglio tecnico per assistenza</summary><pre>${esc(appState.lastError)}</pre></details></div><div class="now-side"><h3>Il lavoro è al sicuro</h3><p>Ogni passaggio concluso è stato salvato. La ripresa riapre le schede tramite i loro identificativi e non ricrea ciò che è già completo.</p></div></div>`;
    if (reanalyzePropertyId) {
      panel.querySelector(".now-actions")?.insertAdjacentHTML(
        "beforeend",
        `<button class="button secondary" data-action="reanalyze-current" data-property-id="${esc(reanalyzePropertyId)}">Rianalizza situazione</button>`,
      );
      panel.querySelector(".now-side p").textContent = "Rianalizza situazione riparte da questo immobile, conserva ciò che il Cloud ha già e aggiunge soltanto gli elementi mancanti.";
    }
    return;
  }
  const current = guide(appState?.currentStep ?? "ready");
  if (appState?.active) {
    const progress = appState.propertyProgress,
      isAcquisition = appState.currentStep === "owners_extracted",
      pausePending = appState.pausingJobId === appState.activeJobId,
      propertyContext = progress
        ? `<span class="property-position">${isAcquisition ? "Riga" : "Immobile"} ${progress.index} di ${progress.total}${!isAcquisition && Number.isFinite(progress.completed) ? ` · ${fmtCount(progress.completed)} concluse complessive` : ""}</span><h2>${esc(progress.address ?? "Immobile senza indirizzo")}</h2><p><b>${esc(progress.message)}</b></p>`
        : `<h2>${esc(current.label)}</h2><p>${esc(current.doing)}</p>`;
    panel.className = pausePending ? "now-card is-warning" : "now-card";
    const secondary = pausePending
      ? "La richiesta è stata ricevuta. Concludo soltanto l’azione atomica già iniziata e salvo il punto esatto da cui ripartire."
      : isAcquisition
        ? "Ogni riga SISTER è isolata: saltare quella corrente non perde le precedenti e non ferma le successive."
        : "Ordine automatico: recapiti, anagrafiche, immobile, attività, comproprietari e quote. I controlli conclusi vengono salvati prima di avanzare.";
    panel.innerHTML = `<div class="operation-current"><div class="now-label"><span></span>${pausePending ? "Pausa acquisita" : "In lavorazione"}</div>${propertyContext}<div class="now-actions"><button class="button secondary" data-action="pause" ${pausePending ? "disabled" : ""}>${pausePending ? "Salvo il checkpoint…" : "Metti in pausa"}</button>${cancelButton(appState.activeJobId)}</div><details class="operation-secondary"><summary>Dettagli e protezioni</summary><p>${esc(secondary)}</p></details></div>`;
    return;
  }
  panel.className = "now-card is-hidden";
  panel.innerHTML = "";
}

function renderOperationQueue() {
  const container = $("operationQueue");
  if (!container) return;
  const checkpointRecords = (appState?.streetRun?.checkpoint?.results ?? []).flatMap((result) => result.recordLedger ?? []);
  const progress = appState?.propertyProgress ?? appState?.streetRun?.progress ?? appState?.networkRun?.progress;
  const properties = operationQueueDetail?.properties?.length
    ? operationQueueDetail.properties
    : checkpointRecords.length
      ? checkpointRecords.map((record) => ({ address: record.label, cadastral_key: record.key, processing_status: record.status === "completed" ? "completed" : record.status }))
      : progress?.address
        ? [{ address: progress.address, cadastral_key: progress.cadastralKey ?? "Record corrente" }]
        : [];
  const runActive = Boolean(appState?.active || appState?.streetRun?.active || appState?.networkRun?.active);
  if (!runActive || !properties.length) {
    container.innerHTML = `<p class="empty-message">${runActive ? "Sto preparando la coda salvata…" : "La coda comparirà quando parte la lavorazione."}</p>`;
    $("operationQueuePosition").textContent = "—";
    return;
  }
  const requestedIndex = Number(progress?.index ?? progress?.current ?? 1) - 1;
  const matchedIndex = properties.findIndex((property) =>
    (progress?.propertyId && property.id === progress.propertyId)
    || (progress?.cadastralKey && property.cadastral_key === progress.cadastralKey)
    || (progress?.address && property.address === progress.address));
  const currentIndex = properties.length === 1 ? 0 : matchedIndex >= 0 ? matchedIndex : Math.max(0, Math.min(properties.length - 1, requestedIndex));
  const aggregatePosition = Number.isFinite(progress?.completed)
    ? progress.completed ?? 0
    : progress?.index ?? progress?.current ?? currentIndex + 1;
  $("operationQueuePosition").textContent = `${fmtCount(aggregatePosition)}/${fmtCount(progress?.total ?? properties.length)}`;
  $("operationQueueTitle").textContent = progress?.message ?? "Record in lavorazione";
  container.innerHTML = properties.map((property, index) => {
    const handled = importPropertyIsHandled(property);
    const current = index === currentIndex;
    return `<div class="operation-queue-row ${current ? "is-current" : handled ? "is-handled" : ""}"${current ? ' aria-current="true"' : ""}><span class="queue-civic"><small>Civico</small>${esc(civicLabel(property))}</span><span><b>${esc(property.address ?? property.cadastral_key)}</b><small>${esc(property.cadastral_key)}</small></span><i aria-hidden="true">${handled ? "✓" : current ? "●" : ""}</i></div>`;
  }).join("");
  requestAnimationFrame(() => {
    const currentRow = container.querySelector(".operation-queue-row.is-current");
    if (!currentRow) return;
    const containerRect = container.getBoundingClientRect();
    const rowRect = currentRow.getBoundingClientRect();
    const centeredTop = container.scrollTop
      + rowRect.top
      - containerRect.top
      - ((container.clientHeight - rowRect.height) / 2);
    const maximumTop = Math.max(0, container.scrollHeight - container.clientHeight);
    container.scrollTo({
      top: Math.max(0, Math.min(maximumTop, centeredTop)),
      behavior: "auto",
    });
  });
}

async function refreshOperationQueue(force = false) {
  const jobId = appState?.activeJobId;
  if (!appState?.active || !jobId) {
    operationQueueDetail = null;
    operationQueueKey = "";
    renderOperationQueue();
    return;
  }
  const key = `${jobId}:${appState?.propertyProgress?.index ?? 0}:${appState?.propertyProgress?.stage ?? ""}`;
  if (!force && key === operationQueueKey) return renderOperationQueue();
  operationQueueKey = key;
  try {
    const detail = await window.propertyWorker.getJobDetails(jobId);
    if (appState?.activeJobId !== jobId) return;
    operationQueueDetail = detail;
  } catch {
    operationQueueDetail = null;
  }
  renderOperationQueue();
}

function renderRunAlerts() {
  const panel = $("runAlertsPanel");
  if (!panel) return;
  const active = Boolean(appState?.active || appState?.streetRun?.active || appState?.networkRun?.active);
  panel.classList.toggle("is-hidden", !active);
  if (!active) return;
  const jobId = appState?.activeJobId;
  const activeJob = currentJob();
  const runStartedAt = Date.parse(activeJob?.import_started_at ?? activeJob?.started_at ?? appState?.streetRun?.checkpoint?.startedAt ?? appState?.networkRun?.checkpoint?.startedAt ?? "") || 0;
  const diagnostics = (appState?.diagnosticErrors ?? []).filter((item) => !jobId || !item.jobId || item.jobId === jobId);
  const warnings = (appState?.activity ?? []).filter((item) => ["warning", "error"].includes(item.tone) && (!runStartedAt || Date.parse(item.at) >= runStartedAt));
  const rows = [
    ...diagnostics.map((item) => ({ at: item.at, tone: "error", message: item.message, detail: item.details?.operationLabel ?? item.details?.action ?? "Controllo automatico" })),
    ...warnings.map((item) => ({ at: item.at, tone: item.tone, message: item.message, detail: "Registro della run" })),
  ].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 40);
  $("runAlertCount").textContent = String(rows.length);
  $("runAlertList").innerHTML = rows.length
    ? rows.map((item) => `<article class="run-alert is-${esc(item.tone)}"><time>${esc(fmtTime(item.at))}</time><span aria-hidden="true">${item.tone === "error" ? "!" : "△"}</span><div><b>${esc(item.message)}</b><small>${esc(item.detail)}</small></div></article>`).join("")
    : `<p class="empty-message">Nessun errore o avvertimento in questa run.</p>`;
}

/* Da dove viene una raccolta e con quali limiti: senza questa riga tre
 * acquisizioni conservate si distinguono solo per la data. */
const ACQUISIZIONE_TIPO = { network: "Rete proprietari", street: "Via completa", civic: "Civico" };
const ATTIVITA_ETICHETTA = { direct_contact: "attività autocompilata", plain: "attività generica", killer: "attività killer", none: "nessuna attività" };

function riassuntoAcquisizione(acquisition) {
  if (!acquisition || typeof acquisition !== "object") return "";
  const pezzi = [];
  if (acquisition.kind === "network") {
    const s = acquisition.settings ?? {};
    if (s.targetProperties != null) pezzi.push(`obiettivo ${fmtCount(s.targetProperties)}`);
    if (s.maxDepth != null) pezzi.push(`profondità ${fmtCount(s.maxDepth)}`);
    if (s.maxPeople != null) pezzi.push(`${fmtCount(s.maxPeople)} persone`);
    if (s.seedCount != null) pezzi.push(`${fmtCount(s.seedCount)} clienti`);
    if (s.residentialOnly) pezzi.push("solo abitazioni");
    if (acquisition.peopleVisited != null) pezzi.push(`${fmtCount(acquisition.peopleVisited)} visitate`);
    const scartati = Object.values(acquisition.skipped ?? {}).reduce((somma, valore) => somma + Number(valore || 0), 0);
    if (scartati) pezzi.push(`${fmtCount(scartati)} scartati`);
  } else if (acquisition.workerMode) {
    pezzi.push(acquisition.workerMode === "automatic" ? "automatica" : "guidata");
  }
  const attivita = ATTIVITA_ETICHETTA[acquisition.importOptions?.activityMode ?? acquisition.activityMode];
  if (attivita) pezzi.push(attivita);
  const opzioni = acquisition.importOptions ?? {};
  if (typeof opzioni.importCoOwners === "boolean") pezzi.push(opzioni.importCoOwners ? "tutti i comproprietari" : "solo proprietario principale");
  if (typeof opzioni.parallelCrmWindows === "boolean") pezzi.push(opzioni.parallelCrmWindows ? "due finestre Cloud" : "una finestra Cloud");
  const raccolta = acquisition.runSettings ?? acquisition.acquisitionSettings ?? {};
  if (raccolta.expandAllOwners === true) pezzi.push("sviluppa tutti i proprietari");
  if (raccolta.filters?.residentialOnly === true) pezzi.push("solo abitazioni");

  pezzi.push(...filtriAcquisizione(acquisition));
  if (acquisition.mergedRuns?.length) pezzi.push(...acquisition.mergedRuns.flatMap((run) => filtriAcquisizione(run.acquisition)));
  return [...new Set(pezzi)].join(" · ");
}

function filtriAcquisizione(acquisition) {
  const filters = acquisition?.runSettings?.filters ?? acquisition?.acquisitionSettings?.filters ?? acquisition?.acquisitionCheckpoint?.filters ?? acquisition?.filters ?? {};
  return [
    filters.minCivicNumber != null || filters.maxCivicNumber != null ? `Civici ${filters.minCivicNumber ?? "inizio"}–${filters.maxCivicNumber ?? "fine"}` : null,
    filters.floorMode && filters.floorMode !== "any" && filters.floorValue != null ? `Piano ${filters.floorMode === "minimum" ? "da" : filters.floorMode === "maximum" ? "fino a" : "="} ${filters.floorValue}` : null,
    filters.minOwnerAge != null || filters.maxOwnerAge != null ? `Età ${filters.minOwnerAge ?? "qualsiasi"}–${filters.maxOwnerAge ?? "qualsiasi"}` : null,
    filters.minOwnerCount != null || filters.maxOwnerCount != null ? `Proprietari ${filters.minOwnerCount ?? "qualsiasi"}–${filters.maxOwnerCount ?? "qualsiasi"}` : null,
  ].filter(Boolean);
}

function civicNumberFromJob(job) {
  if (job?.civic_number) return job.civic_number;
  const filters = job?.acquisition?.runSettings?.filters
    ?? job?.acquisition?.acquisitionSettings?.filters
    ?? job?.acquisition?.acquisitionCheckpoint?.filters
    ?? job?.acquisition?.filters
    ?? {};
  return filters.minCivicNumber != null
    && filters.maxCivicNumber != null
    && String(filters.minCivicNumber).trim() === String(filters.maxCivicNumber).trim()
      ? String(filters.minCivicNumber).trim()
      : null;
}

function jobAcquisitionIncomplete(job) {
  if (job?.status === "completed" || job?.import_started_at) return false;
  const progress = job?.acquisition?.acquisitionProgress;
  return Boolean(progress && progress.state !== "completed") || acquisitionHasRetryableAnomalies(job?.acquisition);
}

function badgeAcquisizione(acquisition) {
  if (!acquisition || typeof acquisition !== "object") return "";
  const settings = acquisition.runSettings ?? acquisition.acquisitionSettings ?? {};
  const options = acquisition.importOptions ?? acquisition;
  const badges = [
    settings.expandAllOwners === true ? "Sviluppo proprietari" : "Via diretta",
    options.importCoOwners === false ? "Solo principale" : "Comproprietari",
    options.parallelCrmWindows === true ? "2 finestre Cloud" : "1 finestra Cloud",
    ATTIVITA_ETICHETTA[options.activityMode] ?? null,
    settings.filters?.residentialOnly === true ? "Solo abitazioni" : null,
    ...filtriAcquisizione(acquisition),
  ].filter(Boolean);
  return `<span class="acquisition-badges">${badges.map((badge) => `<span>${esc(badge)}</span>`).join("")}</span>`;
}

function capabilityIcon(kind, available) {
  const path = kind === "owners"
    ? '<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3.5 19c.4-4 2.3-6 5.5-6s5.1 2 5.5 6M14 14c3.5 0 5.4 1.7 5.8 5"/>'
    : '<path d="M4 6h16v12H4zM8 10h8M8 14h5"/><path d="m16.5 15.5 2 2 3.5-4"/>';
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${path}${available ? "" : '<path d="M4 20 20 4" class="capability-slash"/>'}</svg>`;
}

function acquisitionCapabilities(acquisition) {
  const settings = acquisition?.runSettings ?? acquisition?.acquisitionSettings ?? {};
  const options = acquisition?.importOptions ?? acquisition ?? {};
  const coOwners = options.importCoOwners !== false;
  const expanded = settings.expandAllOwners === true;
  return { coOwners, expanded };
}

function renderCapabilities(acquisition, compact = false) {
  const capabilities = acquisitionCapabilities(acquisition);
  const items = [
    {
      kind: "owners",
      available: capabilities.coOwners,
      title: capabilities.coOwners ? "Comproprietari acquisiti" : "Solo proprietario principale",
      detail: capabilities.coOwners ? "Quote e intestatari disponibili per l’import." : "I comproprietari non sono presenti in questa raccolta e non si possono attivare alla ripresa.",
    },
    {
      kind: "expand",
      available: capabilities.expanded,
      title: capabilities.expanded ? "Proprietari sviluppati" : "Sviluppo non eseguito",
      detail: capabilities.expanded ? "Sono stati raccolti anche gli immobili intestati ai proprietari." : "La raccolta non contiene l’espansione degli altri immobili e non può aggiungerla in fase di import.",
    },
  ];
  return `<div class="capability-list${compact ? " is-compact" : ""}">${items.map((item) => `<span class="capability-item ${item.available ? "is-available" : "is-unavailable"}"${compact ? ` title="${esc(item.detail)}"` : ""}>${capabilityIcon(item.kind, item.available)}<span><b>${esc(item.title)}</b>${compact ? "" : `<small>${esc(item.detail)}</small>`}</span></span>`).join("")}</div>`;
}

function civicLabel(property, fallback = "s.n.") {
  const direct = property?.civic_number ?? property?.civicNumber ?? property?.raw_payload?.civic_number;
  if (String(direct ?? "").trim()) return String(direct).trim();
  const address = String(property?.address ?? "");
  const matches = [
    address.match(/\b(?:n\.?|civico)\s*([0-9]+[A-Z]?)/i),
    address.match(/[,·]\s*([0-9]+[A-Z]?)(?:\b|\s)/i),
    address.match(/\s([0-9]+[A-Z]?)(?=\s*(?:\[[^\]]+\]|Interno\b|Piano\b|$))/i),
  ];
  return matches.find(Boolean)?.[1]?.replace(/\s+/g, "") ?? fallback;
}

function civicSortValue(property) {
  const label = civicLabel(property, "");
  const match = label.match(/^(\d+)([A-Z]*)$/i);
  return match
    ? { number: Number(match[1]), suffix: match[2].toUpperCase(), label }
    : { number: Number.MAX_SAFE_INTEGER, suffix: "", label };
}

function detailPropertyStatusRank(rowState) {
  if (["is-done", "is-anomaly"].includes(rowState.className)) return 0;
  if (rowState.className === "is-skipped") return 1;
  return 2;
}

function sortedDetailProperties(properties, progress, ledgerById) {
  return properties.map((property, index) => ({
    property,
    index,
    rowState: importPropertyRowState(property, index, progress, ledgerById.get(property.id)),
    civic: civicSortValue(property),
  })).sort((left, right) =>
    detailPropertyStatusRank(left.rowState) - detailPropertyStatusRank(right.rowState)
    || left.civic.number - right.civic.number
    || left.civic.suffix.localeCompare(right.civic.suffix, "it", { numeric: true })
    || String(left.property.address ?? "").localeCompare(String(right.property.address ?? ""), "it", { numeric: true }));
}

function streetPreview(label) {
  return `<span class="street-preview" aria-hidden="true"><svg viewBox="0 0 72 46"><path d="M-4 35C13 20 22 30 38 13S61 13 77 2"/><path d="M-2 42C16 27 25 37 42 20S63 21 76 10"/><circle cx="39" cy="16" r="4"/></svg><small>${esc(label)}</small></span>`;
}

function statoAcquisizione(progress) {
  if (!progress || progress.state === "completed") return null;
  const handled = Number(progress.completed || 0) + Number(progress.completedWithAnomalies || 0) + Number(progress.skipped || 0);
  const action = progress.state === "running" ? "In lettura alla riga" : progress.state === "failed" ? "Interrotta alla riga" : "Riparte dalla riga";
  const position = progress.position && progress.total
    ? `${action} ${fmtCount(progress.position)} di ${fmtCount(progress.total)}${progress.totalIsFinal === false ? " note finora" : ""}`
    : progress.total
      ? `${fmtCount(handled)} di ${fmtCount(progress.total)} righe gestite`
      : "Preparazione SISTER salvata";
  const owner = progress.currentOwnerNames?.length ? progress.currentOwnerNames.join(", ") : "";
  const current = progress.currentLabel ?? "";
  const next = owner || current ? `Prossimo record: ${[owner, current].filter(Boolean).join(" · ")} · ` : "";
  return {
    title: position,
    detail: `${next}${fmtNamedCount(progress.completed, "salvata", "salvate")} · ${fmtNamedCount(progress.completedWithAnomalies, "con anomalia", "con anomalie")} · ${fmtNamedCount(progress.skipped, "esclusa", "escluse")} · ${fmtNamedCount(progress.remaining, "mancante", "mancanti")}`,
  };
}

function acquisitionRecords(acquisition) {
  return (acquisition?.acquisitionCheckpoint?.results ?? []).flatMap((result) => result.recordLedger ?? []);
}

function acquisitionHasRetryableAnomalies(acquisition) {
  return acquisitionRecords(acquisition).some((record) => record.status === "completed_with_anomalies");
}

function acquisitionResultCopy(acquisition) {
  const records = acquisitionRecords(acquisition),
    acquired = records.filter((record) => record.status === "completed").length,
    retryable = records.filter((record) => record.status === "completed_with_anomalies").length,
    excluded = records.filter((record) => record.status === "skipped").length;
  if (!records.length) return "Nessun diario riga per riga disponibile";
  return `${fmtNamedCount(records.length, "riga esaminata", "righe esaminate")} · ${fmtNamedCount(acquired, "acquisita", "acquisite")} · ${fmtNamedCount(retryable, "da riprovare", "da riprovare")} · ${fmtNamedCount(excluded, "esclusa", "escluse")}`;
}

function acquisitionAnomalyLabel(value) {
  const labels = {
    non_strategic_category: "Categoria esclusa da “Solo abitazioni”",
    floor_out_of_range: "Piano fuori dai filtri scelti",
    civic_out_of_range: "Civico fuori dall’intervallo scelto",
  };
  return labels[value] ?? value ?? "Nessun dettaglio registrato";
}

function dettaglioAcquisizione(acquisition, detail = {}, jobId = "") {
  const progress = acquisition?.acquisitionProgress;
  const checkpoint = acquisition?.acquisitionCheckpoint;
  if (!progress || !checkpoint) return "";
  const state = statoAcquisizione(progress);
  const records = acquisitionRecords(acquisition),
    propertyByKey = new Map((detail.properties ?? []).map((property) => [property.cadastral_key, property])),
    relationships = relationshipIndex(detail.people, detail.ownerships);
  return `<section class="acquisition-detail"><header><div><p class="eyebrow">Acquisizione SISTER</p><h3>${esc(state?.title ?? "Acquisizione percorsa")}</h3><small>${esc(acquisitionResultCopy(acquisition))}</small></div>${badgeAcquisizione(acquisition)}</header><div class="acquisition-record-list">${records.map((record, recordIndex) => {
    const property = propertyByKey.get(record.key),
      owners = property
        ? (relationships.ownershipsByPropertyId.get(property.id) ?? []).map((ownership) => ({ ownership, person: relationships.peopleById.get(ownership.person_id) })).filter((entry) => entry.person)
        : [],
      label = record.status === "completed" ? "Acquisita" : record.status === "skipped" ? "Esclusa" : "Da riprovare",
      className = record.status === "completed" ? "is-completed" : record.status === "skipped" ? "is-skipped" : "has-anomaly",
      skipAction = record.status === "completed_with_anomalies" && jobId
        ? `<button type="button" class="text-button is-destructive acquisition-skip" data-skip-sister-record="${esc(record.key)}" data-job-id="${esc(jobId)}">Escludi questa riga</button>`
        : "";
    return `<details class="acquisition-record ${className}"><summary><span class="detail-row-number">${fmtCount(recordIndex + 1)}</span><span><b>${esc(record.label)}</b><small>${esc(record.ownerNames?.join(", ") || (record.status === "completed" ? "Proprietari acquisiti" : "Proprietari non acquisiti"))}</small></span><span class="completion-label">${label}</span><i aria-hidden="true">⌄</i></summary><div class="acquisition-record-body"><dl><div><dt>Riferimento catastale</dt><dd>${esc(record.key)}</dd></div><div><dt>Esito SISTER</dt><dd>${esc(acquisitionAnomalyLabel(record.anomaly))}</dd></div>${skipAction ? `<div><dt>Azione</dt><dd>${skipAction}</dd></div>` : ""}</dl><div class="acquisition-owner-list"><b>Proprietari e quote</b>${owners.length ? owners.map(({ ownership, person }) => `<p><strong>${esc(person.full_name ?? "Senza nome")}</strong><span>${esc([ownership.right_type, ownership.share_percentage == null ? null : `${new Intl.NumberFormat("it-IT").format(ownership.share_percentage)}%`, person.tax_code].filter(Boolean).join(" · "))}</span></p>`).join("") : `<p><span>${esc(record.ownerNames?.join(", ") || (record.status === "skipped" ? "Riga esclusa dall’import." : "Non disponibili: correggi, riprova o escludi la riga."))}</span></p>`}</div></div></details>`;
  }).join("")}</div></section>`;
}

function renderJobs() {
  const jobs = appState?.jobs ?? [];
  const conservate = jobs.length;
  $("jobCount").textContent = String(conservate);
  updateHistoryNavHint();
  const renderKey = [
    appState?.active ? "active" : "idle",
    ...jobs.map((job) => [
      job.id,
      job.updated_at ?? job.saved_at ?? job.created_at ?? "",
      job.status,
      job.import_started_at ?? "",
      job.acquisition ? "p" : "",
      job.import_progress ? `${job.import_progress.handled}/${job.import_progress.total}/${job.import_progress.completed ?? 0}/${job.import_progress.skipped ?? 0}/${job.import_progress.completedWithAnomalies ?? 0}` : "",
    ].join(":")),
  ].join("|");
  if (renderKey === jobsRenderKey) return;
  jobsRenderKey = renderKey;
  $("jobsList").innerHTML = jobs.length
    ? jobs
        .map((job) => {
          const acquisitionProgress = job.acquisition?.acquisitionProgress,
            acquisitionState = statoAcquisizione(acquisitionProgress),
            acquisitionRetryable = acquisitionHasRetryableAnomalies(job.acquisition),
            acquisitionIncomplete = jobAcquisitionIncomplete(job),
            canImport = !appState.active && job.status !== "completed" && !acquisitionIncomplete && Number(job.total_properties ?? 0) > 0,
            canResumeAcquisition = !appState.active && acquisitionIncomplete,
            tipo = ACQUISIZIONE_TIPO[job.acquisition?.kind] ?? null,
            luogo =
              [job.municipality, job.street, civicNumberFromJob(job)]
                .filter(Boolean)
                .join(" · "),
            place = luogo || tipo || `Ricerca ${job.id.slice(0, 8)}`,
            fattori = riassuntoAcquisizione(job.acquisition),
            imported = job.status === "completed",
            inProgress = Boolean(job.import_started_at) && !imported,
            total = Number(job.import_progress?.total ?? job.total_properties ?? 0),
            handled = Math.min(total, Number(job.import_progress?.handled ?? job.processed_properties ?? 0)),
            anomalies = Math.min(handled, Number(job.import_progress?.completedWithAnomalies ?? 0)),
            skipped = Math.min(handled, Number(job.import_progress?.skipped ?? 0)),
            executed = Math.max(0, Number(job.import_progress?.completed ?? handled - skipped) - anomalies),
            runState = acquisitionIncomplete ? acquisitionState?.title : (imported
              ? `${fmtNamedCount(executed, "importato", "importati")} · ${fmtNamedCount(anomalies + skipped, "da rifinire", "da rifinire")} · run conclusa`
              : inProgress
                ? `Interrotta · ${fmtNamedCount(executed, "eseguita", "eseguite")} · ${fmtNamedCount(anomalies, "con anomalia", "con anomalie")} · ${fmtNamedCount(skipped, "saltata", "saltate")} · ${fmtNamedCount(Math.max(0, total - handled), "aperta", "aperte")}`
                : `Pronta per l'import · ${fmtNamedCount(total, "riga", "righe")}`);
          const stoppedHelp = "Le righe concluse restano salvate, anche quando non sono consecutive. La ripresa parte dalla prima riga aperta e salta tutte quelle già concluse.";
          const help = acquisitionState?.detail ?? (inProgress ? stoppedHelp : "");
          const primaryAction = canResumeAcquisition
            ? `<button class="row-primary" data-resume-acquisition="${job.id}">Continua acquisizione</button>`
            : canImport
              ? `<button class="row-primary" data-resume-job="${job.id}">${inProgress ? "Riprendi import" : "Avvia import"}</button>`
              : `<button class="row-primary is-secondary" data-detail-job="${job.id}">Apri record</button>`;
          return `<article class="ledger-row job-item ${imported ? "is-completed" : acquisitionIncomplete || inProgress ? "is-running" : "is-not-started"}" data-record-id="${job.id}"><span class="ledger-mark${help ? " has-tooltip" : ""}"${help ? ` tabindex="0" aria-label="${esc(help)}" data-tooltip="${esc(help)}"` : ""}>${acquisitionIncomplete || inProgress ? "!" : imported ? "✓" : ""}</span>${streetPreview(job.street ?? place)}<span class="ledger-place"><b>${esc(place)}</b><small>${esc([tipo && luogo ? tipo : null, fmtDate(job.saved_at ?? job.created_at), fattori].filter(Boolean).join(" · "))}</small>${renderCapabilities(job.acquisition, true)}</span><span class="ledger-figure">${fmtCount(acquisitionProgress?.total ?? total)}</span><span class="ledger-figure">${fmtCount(job.total_people ?? 0)}</span><span class="ledger-state"${help ? ` title="${esc(help)}"` : ""}><b>${esc(runState)}</b>${acquisitionState ? `<small>${esc(acquisitionState.detail)}</small>` : ""}</span><span class="ledger-actions">${primaryAction}<details class="row-overflow"><summary aria-label="Altre azioni" title="Altre azioni">•••</summary><div><button class="text-button" data-detail-job="${job.id}">Apri dettagli</button><button class="text-button is-destructive" data-cancel-job="${job.id}">Elimina record</button></div></details></span></article>`;
        })
        .join("")
    : `<p class="empty-message">Nessuna ricerca salvata. Dopo la lettura SISTER potrai conservarla qui e importarla quando vuoi.</p>`;
}
function markImportActivity() {
  for (const scelta of document.querySelectorAll("#importActivityChoices [data-import-activity]")) {
    const attiva = scelta.dataset.importActivity === importActivityMode;
    scelta.classList.toggle("is-selected", attiva);
    scelta.setAttribute("aria-checked", String(attiva));
  }
  const job = allSavedJobs().find((row) => row.id === importJobId),
    inProgress = Boolean(job?.import_started_at) && job?.status !== "completed",
    suffix = inProgress
      ? "La scelta vale per le righe non concluse; i passaggi già salvati non vengono ripetuti."
      : "La scelta vale per questa importazione.";
  $("importActivityHelp").textContent = `${ACTIVITY_MODE_HELP[importActivityMode] ?? ACTIVITY_MODE_HELP.direct_contact} ${suffix}`;
}

async function openImportDialog(jobId, parallelOverride = null) {
  const job = allSavedJobs().find((riga) => riga.id === jobId);
  const inProgress = Boolean(job?.import_started_at) && job?.status !== "completed";
  importJobId = jobId;
  /* Il modo con cui i dati sono stati raccolti e' il default: se allora le
   * attivita' erano autocompilate, importarle mute sarebbe una sorpresa. */
  const savedOptions = job?.acquisition?.importOptions ?? {};
  const capabilities = acquisitionCapabilities(job?.acquisition);
  const isRefinement = job?.acquisition?.engine === "rifinitura" || job?.acquisition?.strategy === "street_refinement";
  importOptionsLocked = Boolean(isRefinement || savedOptions.lockedAt || inProgress);
  importActivityMode = savedOptions.activityMode
    ?? job?.acquisition?.activityMode
    ?? appState?.preferences?.propertyActivityMode
    ?? "direct_contact";
  importCoOwners = capabilities.coOwners && (typeof savedOptions.importCoOwners === "boolean"
    ? savedOptions.importCoOwners
    : typeof job?.acquisition?.importCoOwners === "boolean"
      ? job.acquisition.importCoOwners
    : appState?.preferences?.importCoOwners !== false);
  importParallelCloud = typeof savedOptions.parallelCrmWindows === "boolean"
    ? savedOptions.parallelCrmWindows
    : typeof job?.acquisition?.parallelCrmWindows === "boolean"
      ? job.acquisition.parallelCrmWindows
    : appState?.preferences?.parallelCrmWindows === true;
  if (typeof parallelOverride === "boolean") importParallelCloud = parallelOverride;
  markImportActivity();
  $("importCapabilities").innerHTML = `<p class="eyebrow">Dati fissati durante l’acquisizione</p>${renderCapabilities(job?.acquisition)}`;
  $("importCoOwnersToggle").checked = importCoOwners;
  $("importParallelCloudToggle").checked = importParallelCloud;
  for (const choice of document.querySelectorAll("#importActivityChoices [data-import-activity]")) choice.disabled = importOptionsLocked;
  $("importCoOwnersToggle").disabled = importOptionsLocked || !capabilities.coOwners;
  $("importCoOwnersToggle").closest(".import-setting-row")?.classList.toggle("is-unavailable", !capabilities.coOwners);
  $("importCoOwnersToggle").closest(".import-setting-row")?.querySelector("small")?.replaceChildren(document.createTextNode(
    capabilities.coOwners
      ? "Collega tutti gli intestatari SISTER con la rispettiva quota."
      : "Non disponibile: questa acquisizione contiene solo il proprietario principale.",
  ));
  $("importParallelCloudToggle").disabled = false;
  $("importDialogWarning").textContent = inProgress
    ? "Attività e comproprietari restano quelli fissati alla partenza. Puoi scegliere una o due finestre Cloud; il checkpoint non ripete i record conclusi."
    : importOptionsLocked
      ? "Queste impostazioni appartengono alla run e non sono modificabili."
    : "L'import scrive davvero nel gestionale.";
  document.querySelector('[data-import-dialog="confirm"]').textContent = inProgress
    ? "Riprendi dal punto salvato"
    : "Importa adesso";
  const luogo = [job?.municipality, job?.street, job?.civic_number].filter(Boolean).join(" · ");
  const tipo = ACQUISIZIONE_TIPO[job?.acquisition?.kind] ?? null;
  $("importDialogTitle").textContent = luogo || tipo || "Acquisizione conservata";
  const fattori = riassuntoAcquisizione(job?.acquisition);
  $("importDialogMeta").textContent = [
    tipo && luogo ? tipo : null,
    job?.saved_at ? `raccolta il ${fmtDate(job.saved_at)}` : null,
    fattori,
  ].filter(Boolean).join(" · ");
  $("importDialogContent").innerHTML = `<p class="empty-message">Rileggo i dati…</p>`;
  $("importDialog").showModal();

  const detail = await window.propertyWorker.getJobDetails(jobId);
  if (importJobId !== jobId) return;
  const { peopleById, ownershipsByPropertyId } = relationshipIndex(detail.people, detail.ownerships);
  const progress = detail.progress,
    progressCopy = importProgressPresentation(progress, detail.properties);
  const ledgerById = new Map((detail.ledger?.rows ?? []).map((row) => [row.recordId, row]));
  $("importDialogContent").innerHTML = `<div class="import-progress-summary"><b>${esc(progressCopy.headline)}</b><small>${esc(progressCopy.detail)}</small>${progressCopy.note ? `<p>${esc(progressCopy.note)}</p>` : ""}</div><p class="review-count"><b>${fmtCount(detail.properties.length)}</b> ${detail.properties.length === 1 ? "immobile" : "immobili"} · <b>${fmtCount(detail.people.length)}</b> ${detail.people.length === 1 ? "proprietario" : "proprietari"} · <b>${fmtCount(detail.ownerships.length)}</b> ${detail.ownerships.length === 1 ? "quota" : "quote"}</p>${detail.properties
    .map((immobile, index) => {
      const quote = ownershipsByPropertyId.get(immobile.id) ?? [];
      const nomi = quote
        .map((quota) => peopleById.get(quota.person_id))
        .filter(Boolean)
        .map((persona) => esc(persona.full_name ?? "Senza nome"))
        .join(", ");
      const rowState = importPropertyRowState(immobile, index, progress, ledgerById.get(immobile.id));
      return `<div class="detail-group import-detail-row ${rowState.className}"><span class="detail-row-civic"><small>Civico</small>${esc(civicLabel(immobile))}</span><span><b>${esc(immobile.address ?? immobile.cadastral_key)}</b><small>${esc(immobile.cadastral_key)}${nomi ? ` · ${nomi}` : " · nessun proprietario collegato"}</small></span><span class="completion-label${rowState.tooltip ? " has-tooltip" : ""}"${rowState.tooltip ? ` tabindex="0" data-tooltip="${esc(rowState.tooltip)}" aria-label="${esc(`${rowState.label}: ${rowState.tooltip}`)}"` : ""}>${esc(rowState.label)}</span></div>`;
    })
    .join("")}`;
}

function jobDetailEditMarkup(detail) {
  const { peopleById, ownershipsByPropertyId } = relationshipIndex(detail.people, detail.ownerships);
  return `<form id="jobDetailEditForm" class="job-detail-edit"><header><div><p class="eyebrow">Modifica manuale</p><h3>Correggi i dati conservati</h3><small>Le modifiche restano nel record e saranno usate al prossimo import.</small></div></header><div class="job-detail-edit-list">${detail.properties.map((property) => {
    const owners = (ownershipsByPropertyId.get(property.id) ?? []).map((ownership) => ({ ownership, person: peopleById.get(ownership.person_id) })).filter(({ person }) => person);
    return `<article class="manual-property-card"><header><div><p class="eyebrow">Civico ${esc(civicLabel(property))}</p><h3>${esc(property.address ?? property.cadastral_key)}</h3></div><strong>${esc(property.cadastral_key)}</strong></header><div class="manual-property-columns"><section class="manual-property-column" data-property-id="${esc(property.id)}"><h4>Immobile</h4><div class="manual-grid">${input("sheet", "Foglio", property.sheet)}${input("parcel", "Particella", property.parcel)}${input("subaltern", "Subalterno", property.subaltern)}${input("category", "Categoria", property.category)}${input("address", "Indirizzo", property.address)}${input("class", "Classe", property.class)}${input("consistency", "Consistenza", property.consistency)}${input("cadastralIncome", "Rendita", property.cadastral_income, "number")}</div></section><section class="manual-owners-column"><h4>Proprietari e quote</h4>${owners.map(({ ownership, person }) => `<div class="manual-owner" data-person-id="${esc(person.id)}" data-ownership-id="${esc(ownership.id)}"><h5>${esc(person.full_name)}</h5><div class="manual-grid">${input("fullName", "Nome completo", person.full_name)}${input("taxCode", "Codice fiscale", person.tax_code)}${input("birthPlace", "Luogo di nascita", person.birth_place)}${input("birthProvince", "Provincia", person.birth_province)}${input("birthDate", "Data di nascita", person.birth_date, "date")}${input("sharePercentage", "Quota (%)", ownership.share_percentage ?? person.share_percentage, "number")}<input name="shareOriginal" type="hidden" value="${esc(person.share_original || "1/1")}" /></div></div>`).join("") || `<p class="empty-message">Nessun proprietario modificabile per questo immobile.</p>`}</section></div></article>`;
  }).join("")}</div></form>`;
}

function correctionsPayload(form, jobId) {
  const properties = [...form.querySelectorAll("[data-property-id]")].map((section) => ({
    id: section.dataset.propertyId,
    sheet: section.querySelector('[name="sheet"]').value,
    parcel: section.querySelector('[name="parcel"]').value,
    subaltern: section.querySelector('[name="subaltern"]').value,
    category: section.querySelector('[name="category"]').value,
    address: section.querySelector('[name="address"]').value || null,
    class: section.querySelector('[name="class"]').value || null,
    consistency: section.querySelector('[name="consistency"]').value || null,
    cadastralIncome: nullableNumber(section.querySelector('[name="cadastralIncome"]').value),
  }));
  const people = [...form.querySelectorAll("[data-person-id]")].map((section) => ({
    id: section.dataset.personId,
    ownershipId: section.dataset.ownershipId,
    fullName: section.querySelector('[name="fullName"]').value,
    taxCode: section.querySelector('[name="taxCode"]').value || null,
    birthPlace: section.querySelector('[name="birthPlace"]').value || null,
    birthProvince: section.querySelector('[name="birthProvince"]').value || null,
    birthDate: section.querySelector('[name="birthDate"]').value || null,
    shareOriginal: section.querySelector('[name="shareOriginal"]').value,
    sharePercentage: nullableNumber(section.querySelector('[name="sharePercentage"]').value),
  }));
  return { jobId, properties, people };
}

async function openJobDetailDialog(jobId, refinementDetail = false) {
  const dialog = $("jobDetailDialog");
  const knownJob = allSavedJobs().find((job) => job.id === jobId);
  jobDetailJobId = jobId;
  jobDetailRefinement = refinementDetail;
  jobDetailEditing = false;
  jobDetailLoaded = null;
  $("jobDetailEyebrow").textContent = refinementDetail ? "Dettaglio Rifinitura" : "Dettaglio lavorazione";
  $("jobDetailTitle").textContent = [knownJob?.municipality, knownJob?.street, knownJob?.civic_number].filter(Boolean).join(" · ") || "Immobili e proprietari";
  $("jobDetailMeta").textContent = "Rileggo stato, checkpoint e anomalie registrate…";
  $("jobDetailContent").innerHTML = `<p class="empty-message">Carico il record…</p>`;
  const primary = $("jobDetailPrimary");
  const retry = $("jobDetailRetry");
  const edit = $("jobDetailEdit");
  edit.textContent = "Modifica dati";
  primary.classList.add("is-hidden");
  retry.classList.add("is-hidden");
  edit.classList.add("is-hidden");
  delete primary.dataset.resumeJob;
  delete primary.dataset.resumeAcquisition;
  delete retry.dataset.resumeAcquisition;
  if (!dialog.open) dialog.showModal();

  const detail = await window.propertyWorker.getJobDetails(jobId);
  if (jobDetailJobId !== jobId) return;
  jobDetailLoaded = detail;
  const job = { ...(knownJob ?? {}), ...(detail.job ?? {}) };
  const progress = detail.progress ?? { state: "not_started", handled: 0, total: detail.properties.length, nextRow: 1 };
  const progressCopy = importProgressPresentation(progress, detail.properties);
  const ledgerById = new Map((detail.ledger?.rows ?? []).map((row) => [row.recordId, row]));
  const engineLabel = detail.ledger?.engine === "rifinitura" ? "Rifinitura" : "Lavorazione";
  const settings = riassuntoAcquisizione(job.acquisition) || "Impostazioni storiche non disponibili";
  const acquisitionProgress = job.acquisition?.acquisitionProgress;
  const acquisitionRetryable = acquisitionHasRetryableAnomalies(job.acquisition);
  const acquisitionRunningIncomplete = jobAcquisitionIncomplete(job);
  const complete = job.status === "completed" || progress.state === "completed";
  jobDetailParallelCloud = job.acquisition?.importOptions?.parallelCrmWindows === true;
  const sortedRows = sortedDetailProperties(detail.properties, progress, ledgerById);
  const problems = (detail.ledger?.rows ?? []).filter((row) => row.anomalies?.length || row.state === "skipped");
  const mergeCandidates = (appState?.completedImports ?? []).map((item) => item.job).filter((other) => other.id !== jobId && other.status === "completed" && String(other.street ?? "").trim().toUpperCase() === String(job.street ?? "").trim().toUpperCase() && other.municipality === job.municipality);
  $("jobDetailTitle").textContent = [job.municipality, job.street, civicNumberFromJob(job)].filter(Boolean).join(" · ") || `${engineLabel} salvata`;
  $("jobDetailMeta").textContent = `${engineLabel} · ${progressCopy.headline} · ${fmtNamedCount(detail.properties.length, "immobile", "immobili")}`;
  $("jobDetailFooterNote").textContent = complete
    ? "La run è conclusa: il riepilogo resta consultabile e non modifica dati."
    : acquisitionRunningIncomplete
      ? "La ripresa continua l’acquisizione SISTER dal checkpoint salvato."
      : acquisitionRetryable
        ? "Puoi riprovare o escludere le anomalie, oppure importare subito i soli record completi."
      : "La ripresa usa le impostazioni fissate e salta ogni record già concluso.";
  if (!complete) {
    const hasImportableRecords = detail.properties.length > 0;
    primary.textContent = acquisitionRunningIncomplete || !hasImportableRecords
      ? acquisitionRetryable ? "Riprova anomalie SISTER" : "Continua acquisizione"
      : job.import_started_at ? "Riprendi dal punto salvato" : refinementDetail ? "Avvia rifinitura" : "Inizia import";
    if (acquisitionRunningIncomplete || !hasImportableRecords) primary.dataset.resumeAcquisition = jobId;
    else primary.dataset.resumeJob = jobId;
    primary.classList.remove("is-hidden");
    if (acquisitionRetryable && !acquisitionRunningIncomplete && hasImportableRecords) {
      retry.dataset.resumeAcquisition = jobId;
      retry.classList.remove("is-hidden");
    }
    if (detail.properties.length) edit.classList.remove("is-hidden");
  }
  $("jobDetailContent").innerHTML = `
    <section class="detail-overview">
      <div class="run-settings-snapshot"><span>Motore ${esc(engineLabel)}</span><b>Impostazioni fissate alla partenza</b><small>${esc(settings)}</small></div>
      ${complete && mergeCandidates.length && !refinementDetail ? `<div class="run-merge-control"><label for="mergeRunSource"><b>Unisci una lavorazione della stessa via</b><small>Immobili, quote, anomalie e filtri delle origini restano conservati.</small></label><select id="mergeRunSource">${mergeCandidates.map((other) => `<option value="${esc(other.id)}">${esc(filtriAcquisizione(other.acquisition).join(" · ") || "Via completa")} · ${esc(fmtDate(other.completed_at))}</option>`).join("")}</select><button class="button secondary" data-merge-run="${esc(jobId)}">Unisci record</button></div>` : ""}
      ${job.acquisition?.mergedRuns?.length ? `<details class="run-merged-origins"><summary>${job.acquisition.mergedRuns.length} lavorazioni unite · origini e filtri conservati</summary>${job.acquisition.mergedRuns.map((run) => `<p>${esc(fmtDate(run.completedAt))} · ${esc(filtriAcquisizione(run.acquisition).join(" · ") || "Via completa")} <button class="text-button" data-detail-job="${esc(run.id)}">Apri origine</button></p>`).join("")}</details>` : ""}
      ${problems.length ? `<details class="run-problems"><summary>${problems.length} immobili da rifinire${complete ? " · run conclusa" : ""}</summary><div class="run-problems-list">${problems.map((row) => `<p><b>${esc(row.label)}</b><small>${esc(row.anomalies.map((item) => item.message).join(" · ") || "Immobile saltato")}</small></p>`).join("")}</div></details>` : ""}
      ${renderCapabilities(job.acquisition)}
      ${!complete && !acquisitionRunningIncomplete ? `<label class="import-setting-row detail-parallel-setting" for="jobDetailParallelToggle"><span><b>Due finestre Cloud</b><small>È l’unica impostazione modificabile alla ripresa. Il conteggio resta unico e ogni riga conclusa viene registrata una sola volta.</small></span><input id="jobDetailParallelToggle" type="checkbox" ${jobDetailParallelCloud ? "checked" : ""}></label>` : ""}
    </section>
    <section class="detail-workspace-columns">
    <details class="detail-accordion" open>
      <summary><span><b>Acquisizione SISTER</b><small>${acquisitionProgress ? esc(acquisitionResultCopy(job.acquisition)) : `${fmtCount(detail.properties.length)} immobili conservati`}</small></span><i aria-hidden="true">⌄</i></summary>
      <div class="detail-accordion-body">${dettaglioAcquisizione(job.acquisition, detail, jobId) || `<p class="empty-message">Il record contiene i dati SISTER storici; non è disponibile un diario riga per riga per questa acquisizione.</p>`}</div>
    </details>
    <details class="detail-accordion" open>
      <summary><span><b>Import Cloud</b><small>${esc(progressCopy.headline)} · ${esc(progressCopy.detail)}</small></span><i aria-hidden="true">⌄</i></summary>
      <div class="detail-accordion-body"><div class="import-progress-summary"><b>${fmtNamedCount(detail.properties.length, "immobile", "immobili")}</b><small>${fmtNamedCount(detail.people.length, "proprietario", "proprietari")} · ${fmtNamedCount(detail.ownerships.length, "quota", "quote")}</small>${progressCopy.note ? `<p>${esc(progressCopy.note)}</p>` : ""}</div><section class="detail-property-list" aria-label="Immobili della run">${sortedRows.map(({ property, rowState }) => {
        return `<div class="detail-group import-detail-row ${rowState.className}"><span class="detail-row-civic"><small>Civico</small>${esc(civicLabel(property))}</span><span><b>${esc(property.address ?? property.cadastral_key)}</b><small>${esc(property.cadastral_key)}</small></span><span class="completion-label${rowState.tooltip ? " has-tooltip" : ""}"${rowState.tooltip ? ` tabindex="0" data-tooltip="${esc(rowState.tooltip)}" aria-label="${esc(`${rowState.label}: ${rowState.tooltip}`)}"` : ""}>${esc(rowState.label)}</span></div>`;
      }).join("")}</section></div>
    </details></section>`;
}

function relationshipIndex(people = [], ownerships = []) {
  const peopleById = new Map(people.map((person) => [person.id, person])),
    ownershipsByPropertyId = new Map();
  for (const ownership of ownerships) {
    const current = ownershipsByPropertyId.get(ownership.property_id);
    if (current) current.push(ownership);
    else ownershipsByPropertyId.set(ownership.property_id, [ownership]);
  }
  return { peopleById, ownershipsByPropertyId };
}
function importPropertyIsHandled(property) {
  const stage = property?.raw_payload?.property_flow?.stage;
  if (property?.processing_status === "quarantined" && ["transient_portal", "global_portal", "cloud_unavailable"].includes(property?.raw_payload?.import_v2?.failure?.kind)) return false;
  return ["completed", "synced", "dry_run", "quarantined", "skipped", "acquisition_skipped", "acquisition_failed"].includes(property?.processing_status)
    || stage === "completed"
    || stage === "skipped";
}
function importProgressPresentation(progress, properties = []) {
  const total = Number(progress?.total ?? properties.length ?? 0),
    handled = Math.min(total, Number(progress?.handled ?? 0)),
    remaining = Math.max(0, total - handled),
    nextRow = progress?.nextRow ?? (remaining ? 1 : null),
    laterRowsAlreadyDone = nextRow != null
      && properties.slice(nextRow).some((property) => importPropertyIsHandled(property));
  if (total === 0) {
    return {
      headline: "Nessun immobile pronto per il Cloud",
      detail: "L’acquisizione SISTER non ha ancora prodotto immobili completi",
      note: "Apri Acquisizione SISTER e riprova le righe con anomalia prima di avviare l’import.",
    };
  }
  const headline = progress?.state === "completed"
    ? "Importazione completata"
    : progress?.state === "running"
      ? `Riga in lavorazione: ${fmtCount(nextRow ?? total)} di ${fmtCount(total)}`
      : progress?.state === "stopped"
        ? `Prima riga aperta: ${fmtCount(nextRow ?? total)} di ${fmtCount(total)}`
        : `Prima riga da importare: 1 di ${fmtCount(total)}`;
  return {
    headline,
    detail: progress?.completed != null
      ? `${fmtNamedCount(progress.completed, "eseguita", "eseguite")} · ${fmtNamedCount(progress.completedWithAnomalies, "eseguita con anomalie", "eseguite con anomalie")} · ${fmtNamedCount(progress.skipped, "saltata", "saltate")} · ${fmtNamedCount(progress.pending, "aperta", "aperte")}`
      : `${fmtNamedCount(handled, "conclusa", "concluse")} · ${fmtNamedCount(remaining, "ancora aperta", "ancora aperte")}`,
    note: laterRowsAlreadyDone
      ? "Alcune righe successive sono già concluse perché le finestre Cloud lavorano in parallelo. Alla ripresa non verranno ripetute."
      : "",
  };
}
function importPropertyRowState(property, index, progress, ledgerRow = null) {
  const anomalyText = (ledgerRow?.anomalies ?? []).map((item) => item.message).join(" · ");
  if (property?.raw_payload?.import_v2?.failure?.details?.refinementNotPresent === true) {
    return { className: "is-skipped", label: "Non presente in Cloud", tooltip: "La rifinitura aggiorna soltanto immobili già esistenti nel Cloud." };
  }
  if (property?.processing_status === "quarantined" && ["transient_portal", "global_portal", "cloud_unavailable"].includes(property?.raw_payload?.import_v2?.failure?.kind)) {
    return { className: "is-anomaly", label: "Da riprovare", tooltip: property.raw_payload.import_v2.failure.message ?? anomalyText };
  }
  if (ledgerRow?.state === "completed_with_anomalies") return { className: "is-anomaly", label: "Eseguito con anomalie", tooltip: anomalyText };
  if (ledgerRow?.state === "skipped") return { className: "is-skipped", label: "Saltato", tooltip: anomalyText };
  if (ledgerRow?.state === "completed" || importPropertyIsHandled(property)) return { className: "is-done", label: "Eseguito", tooltip: "" };
  if (progress?.nextRow === index + 1 && progress.state !== "not_started") {
    return { className: "is-current", label: progress.state === "running" ? "In corso" : "Riparte da qui", tooltip: "" };
  }
  return { className: "is-pending", label: "Da eseguire", tooltip: "" };
}
function renderCompletedImports() {
  const imports = appState?.completedImports ?? [];
  $("completedImportCount").textContent = imports.length;
  updateHistoryNavHint();
  const renderKey = imports
    .map((item) => [
      item.job.id,
      item.job.updated_at ?? item.job.completed_at ?? "",
      item.properties.length,
      item.people.length,
      item.ownerships.length,
    ].join(":"))
    .join("|");
  if (renderKey === completedImportsRenderKey) return;
  completedImportsRenderKey = renderKey;
  $("completedImportsList").innerHTML = imports.length
    ? imports
        .map((item) => {
          const job = item.job,
            { peopleById, ownershipsByPropertyId } = relationshipIndex(item.people, item.ownerships),
            place =
              [job.municipality, job.street, civicNumberFromJob(job)]
                .filter(Boolean)
                .join(" · ") || `Import ${job.id.slice(0, 8)}`;
          return `<section class="completed-import"><header><div><span class="completed-check">✓</span><div><h3>${esc(place)}</h3><p>Concluso ${fmtDate(job.completed_at ?? job.updated_at)} · ${item.properties.length} immobili · ${item.people.length} nominativi</p></div></div><button class="text-button" data-detail-job="${job.id}">Apri riepilogo</button></header><div class="completed-property-list">${item.properties
            .map((property, index) => {
              const related = (ownershipsByPropertyId.get(property.id) ?? [])
                .map((owner) => ({
                  owner,
                  person: peopleById.get(owner.person_id),
                }))
                .filter((entry) => entry.person);
              const activity = property.raw_payload?.worker_activity?.state;
              return `<article class="completed-property-card"><div class="completed-owners"><p class="eyebrow">Nominativi · ${related.length}</p>${related.map(({ owner, person }) => `<div class="completed-owner"><div><strong>${esc(person.full_name)}</strong><span>${owner.share_percentage == null ? "Quota non disponibile" : `${new Intl.NumberFormat("it-IT").format(owner.share_percentage)}%`}</span></div><small>${esc(person.tax_code ?? "Codice fiscale non disponibile")}</small><small>${esc([person.birth_place, person.birth_date].filter(Boolean).join(" · ") || "Dati di nascita non disponibili")}</small><small>${esc([...(person.mobiles ?? []), ...(person.landlines ?? []), ...(person.emails ?? [])].join(" · ") || "Nessun recapito trovato")}</small></div>`).join("") || `<p class="empty-message">Nessun nominativo collegato.</p>`}</div><div class="completed-property-data"><div class="completed-property-heading"><p class="eyebrow">Immobile ${index + 1}</p><span class="completion-label">Completato</span></div><h3>${esc(property.address ?? "Indirizzo non disponibile")}</h3><p class="cadastral-key">${esc(property.cadastral_key)}</p><dl><div><dt>Categoria</dt><dd>${esc(property.category ?? "—")}</dd></div><div><dt>Consistenza</dt><dd>${esc(property.consistency ?? "—")}</dd></div><div><dt>Rendita</dt><dd>${property.cadastral_income == null ? "—" : new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" }).format(property.cadastral_income)}</dd></div><div><dt>Attività</dt><dd>${activity === "created" ? "Creata" : activity === "existing" ? "Già presente" : "Verificata"}</dd></div></dl></div></article>`;
            })
            .join("")}</div></section>`;
        })
        .join("")
    : `<div class="completed-empty"><span>✓</span><div><b>Nessun import concluso</b><p>Quando una lavorazione termina correttamente, troverai qui immobili, nominativi e quote.</p></div></div>`;
}
function isSkippedProperty(property) {
  return (
    ["skipped", "acquisition_skipped", "acquisition_failed", "quarantined"].includes(
      property?.processing_status,
    ) || property?.raw_payload?.property_flow?.stage === "skipped"
  );
}
function completedSessionStats(item) {
  if (
    Number.isFinite(item?.completedProperties) &&
    Number.isFinite(item?.skippedProperties) &&
    Number.isFinite(item?.skippedPeople)
  ) {
    return {
      completedProperties: item.completedProperties,
      skippedProperties: item.skippedProperties,
      skippedPeople: item.skippedPeople,
    };
  }
  const skippedProperties = (item.properties ?? []).filter(isSkippedProperty),
    skippedIds = new Set(skippedProperties.map((property) => property.id)),
    skippedPeople = new Set(
      (item.ownerships ?? [])
        .filter((owner) => skippedIds.has(owner.property_id))
        .map((owner) => owner.person_id),
    );
  return {
    completedProperties:
      (item.properties ?? []).length - skippedProperties.length,
    skippedProperties: skippedProperties.length,
    skippedPeople: skippedPeople.size,
  };
}
function renderCompletedSessions() {
  const imports = appState?.completedImports ?? [];
  $("completedImportCount").textContent = imports.length;
  updateHistoryNavHint();
  const renderKey = [
    appState?.completedImportsHasMore ? "more" : "end",
    ...imports.map((item) => [
      item.job.id,
      item.job.updated_at ?? item.job.completed_at ?? "",
      item.propertyCount ?? item.properties?.length ?? 0,
      item.peopleCount ?? item.people?.length ?? 0,
      item.skippedProperties ?? "",
      item.skippedPeople ?? "",
    ].join(":")),
  ].join("|");
  if (renderKey === completedImportsRenderKey) {
    enhanceActionPanel();
    return;
  }
  completedImportsRenderKey = renderKey;
  $("completedImportsList").innerHTML = imports.length
    ? imports
        .map((item) => {
          const job = item.job,
            place =
              [job.municipality, job.street, civicNumberFromJob(job)]
                .filter(Boolean)
                .join(" · ") || `Import ${job.id.slice(0, 8)}`,
            stats = completedSessionStats(item),
            peopleCount = item.peopleCount ?? item.people?.length ?? 0,
            skipText = stats.skippedProperties
              ? ` · ${stats.skippedProperties} immobili e ${stats.skippedPeople} nominativi saltati`
              : "";
          return `<article class="ledger-row completed-session ${stats.skippedProperties ? "has-skipped" : ""}"><span class="ledger-mark">✓</span><span class="ledger-place"><b>${esc(place)}</b><small>${esc(fmtDate(job.completed_at ?? job.updated_at))} · ${esc(riassuntoAcquisizione(job.acquisition))}</small></span><span class="ledger-figure">${fmtCount(stats.completedProperties)}</span><span class="ledger-figure">${fmtCount(peopleCount)}</span><span class="ledger-state">${stats.skippedProperties ? `${fmtCount(stats.completedProperties)} importati · ${fmtCount(stats.skippedProperties)} da rifinire · run conclusa` : `${fmtCount(stats.completedProperties)} importati · run conclusa senza anomalie`}</span><span class="ledger-actions"><button class="text-button" data-detail-job="${job.id}">Apri riepilogo</button><button class="text-button" data-completed-session="${job.id}">Dati immobili</button></span></article>`;
        })
        .join("")
    : `<div class="completed-empty"><span>✓</span><div><b>Nessun import concluso</b><p>Le sessioni completate compariranno qui.</p></div></div>`;
  const more = $("completedImportsLoadMore");
  more.classList.toggle("is-hidden", !appState?.completedImportsHasMore);
  enhanceActionPanel();
}
function completedPropertyCards(detail) {
  const { peopleById, ownershipsByPropertyId } = relationshipIndex(detail.people, detail.ownerships);
  const duplicateContacts = (detail.people ?? []).filter((person) => {
    const duplicates = person.raw_payload?.contacts_flow?.duplicatePhoneAssignments
      ?? person.raw_payload?.contact_assignments_detected
      ?? [];
    return Array.isArray(duplicates) && duplicates.length;
  });
  const duplicateNote = duplicateContacts.length
    ? `<div class="skip-summary"><b>Nota recapiti</b><p>${duplicateContacts.length} nominativo/i hanno numeri già presenti su altre schede: sono stati mantenuti anche qui come da Excel.</p></div>`
    : "";
  return `${duplicateNote}${(detail.properties ?? [])
    .map((property, index) => {
      const related = (ownershipsByPropertyId.get(property.id) ?? [])
          .map((owner) => ({
            owner,
            person: peopleById.get(owner.person_id),
          }))
          .filter((entry) => entry.person),
        activity = property.raw_payload?.worker_activity?.state,
        skipped = isSkippedProperty(property),
        skip = property.raw_payload?.skip_details ?? {},
        attempts = Number(skip.attempts ?? 0),
        automatic = skip.source === "automatic",
        statusLabel = skipped
          ? automatic
            ? `Saltato dopo ${attempts} tentativi`
            : "Saltato manualmente"
          : "Completato",
        reason = String(skip.reason ?? "Caso non completato");
      return `<article class="completed-property-card ${skipped ? "is-skipped" : ""}"><div class="completed-owners"><p class="eyebrow">${skipped ? "Nominativi saltati" : "Nominativi"} · ${related.length}</p>${related.map(({ owner, person }) => `<div class="completed-owner"><div><strong>${esc(person.full_name)}</strong><span>${owner.share_percentage == null ? "Quota non disponibile" : `${new Intl.NumberFormat("it-IT").format(owner.share_percentage)}%`}</span></div><small>${esc(person.tax_code ?? "Codice fiscale non disponibile")}</small><small>${esc([...(person.mobiles ?? []), ...(person.landlines ?? []), ...(person.emails ?? [])].join(" · ") || "Nessun recapito trovato")}</small>${skipped ? `<small class="skipped-person-note">Non completato in questa importazione</small>` : ""}</div>`).join("") || `<p class="empty-message">Nessun nominativo collegato.</p>`}</div><div class="completed-property-data"><div class="completed-property-heading"><p class="eyebrow">Immobile ${index + 1}</p><span class="completion-label ${skipped ? "is-skipped" : ""}">${esc(statusLabel)}</span></div><h3>${esc(property.address ?? "Indirizzo non disponibile")}</h3><p class="cadastral-key">${esc(property.cadastral_key)}</p>${skipped ? `<div class="skip-summary"><b>Perché è stato saltato</b><p>${esc(reason)}</p>${automatic ? `<small>Tre tentativi automatici eseguiti in circa 180 secondi.</small>` : ""}</div>` : ""}<dl><div><dt>Sezione urbana</dt><dd>BA</dd></div><div><dt>Foglio</dt><dd>${esc(property.sheet)}</dd></div><div><dt>Particella</dt><dd>${esc(property.parcel)}</dd></div><div><dt>Subalterno</dt><dd>${esc(property.subaltern)}</dd></div><div><dt>Categoria</dt><dd>${esc(property.category ?? "—")}</dd></div><div><dt>Rendita</dt><dd>${property.cadastral_income == null ? "—" : new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" }).format(property.cadastral_income)}</dd></div><div><dt>Attività</dt><dd>${skipped ? "Non completata" : activity === "created" ? "Creata" : activity === "existing" ? "Già presente" : "Verificata"}</dd></div></dl></div></article>`;
    })
    .join("")}`;
}
function enhanceActionPanel() {
  const actions = $("actionPanel")?.querySelector(".now-actions");
  if (!actions) return;
  const progress = appState?.propertyProgress,
    jobId = appState?.activeJobId,
    isAcquisition = appState?.currentStep === "owners_extracted",
    skipPending =
      progress && appState?.skippingPropertyId === progress.propertyId;
  if (progress && jobId && !actions.querySelector("[data-skip-property]"))
    actions.insertAdjacentHTML(
      "beforeend",
      `<button class="button danger" data-skip-property="${esc(progress.propertyId)}" data-job-id="${esc(jobId)}" ${skipPending ? "disabled" : ""}>${skipPending ? "Skip acquisito…" : isAcquisition ? "Salta riga corrente" : "Salta immobile"}</button>`,
    );
  const side = $("actionPanel")?.querySelector(".now-side");
  if (
    appState?.active &&
    progress &&
    !isAcquisition &&
    side &&
    !side.querySelector(".automation-plan")
  )
    side.insertAdjacentHTML(
      "beforeend",
      `<div class="automation-plan"><b>Controlli automatici inclusi</b><p>Verifico e, se necessario, sposto i recapiti dal vecchio nominativo a quello corretto. Compilo anche sezione urbana BA, foglio, particella, subalterno e rendita.</p></div>`,
    );
  if (
    hasVisibleForegroundError() &&
    !actions.querySelector('[data-action="toggle-auto-retry"]')
  )
    actions.insertAdjacentHTML(
      "beforeend",
      `<button class="button secondary" data-action="toggle-auto-retry">${appState.autoRetryEnabled === false ? "Riattiva riprova automatico" : "Ferma riprova automatico"}</button>`,
    );
  if (hasVisibleForegroundError() && !$("#autoRetryCountdown")) {
    const details = $("actionPanel").querySelector(".technical-details");
    const notice = document.createElement("p");
    notice.id = "autoRetryCountdown";
    notice.className = "auto-retry-notice";
    (details ?? actions).insertAdjacentElement(
      details ? "beforebegin" : "afterend",
      notice,
    );
    updateAutoRetryCountdown();
  }
}
function updateAutoRetryCountdown() {
  const el = $("autoRetryCountdown");
  if (!el) return;
  if (appState?.autoRetryEnabled === false) {
    el.textContent =
      "Riprova automatico fermato. Il lavoro ripartirà soltanto quando premi tu “Riprova questo passaggio” oppure lo riattivi.";
    return;
  }
  const due = appState?.autoRetry?.dueAt;
  if (!due) {
    el.textContent =
      "Riprova automatico attivo: il prossimo tentativo verrà programmato se il passaggio resta fermo.";
    return;
  }
  const seconds = Math.max(
      0,
      Math.ceil((new Date(due).getTime() - Date.now()) / 1000),
    ),
    attempt = appState.autoRetry?.attempt ?? 1;
  el.textContent = seconds
    ? `Tentativo automatico ${attempt} di 3 tra ${seconds} secondi. Se anche il terzo fallisce, salto questo immobile e i suoi nominativi e continuo.`
    : "Riprova automatica in avvio…";
}
setInterval(() => {
  updateAutoRetryCountdown();
  renderRetryMonitor();
}, 1000);
renderCompletedImports = renderCompletedSessions;
function renderRequestArchive() {
  const state = appState?.requestArchive ?? {},
    run = state.latestRun,
    progress = state.progress,
    active = Boolean(state.active),
    schemaError = state.schemaError,
    error = state.lastError || run?.error_message;
  const done = run?.status === "completed",
    partial = ["failed", "cancelled", "completed_with_errors"].includes(
      run?.status,
    );
  let title = "Pronto per la prima sincronizzazione",
    message = "La scheda dell’archivio deve rimanere aperta e autenticata.",
    badge = "Mai eseguita",
    tone = "is-idle";
  if (schemaError) {
    title = "Aggiornamento archivio dati necessario";
    message = schemaError;
    badge = "Da configurare";
    tone = "is-error";
  } else if (active && progress?.phase === "index") {
    title = "Sto leggendo tutte le pagine dell’archivio";
    message = progress.title;
    badge = "Indicizzazione";
    tone = "is-running";
  } else if (active && progress) {
    title = progress.title;
    message = `Richiesta ${progress.index} di ${progress.total}${progress.failed ? ` · ${progress.failed} da riprovare` : ""}`;
    badge = state.cancelling ? "Interruzione…" : "Sincronizzazione";
    tone = state.cancelling ? "is-error" : "is-running";
  } else if (done) {
    title = `${run.processed_requests} richieste sincronizzate`;
    message = `Ultimo aggiornamento ${fmtDate(run.completed_at ?? run.updated_at)}`;
    badge = "Completata";
    tone = "is-complete";
  } else if (partial) {
    title = `${run?.processed_requests ?? 0} richieste già acquisite`;
    message =
      error || `${run?.failed_requests ?? 0} richieste restano da riprovare`;
    badge = "Riprendibile";
    tone = "is-resumable";
  } else if (error) {
    title = "La sincronizzazione richiede attenzione";
    message = error;
    badge = "Errore";
    tone = "is-error";
  }
  $("requestArchiveTitle").textContent = title;
  $("requestArchiveMessage").textContent = message;
  $("requestArchiveBadge").className = `status-pill ${tone}`;
  $("requestArchiveBadge").innerHTML = `<span></span>${badge}`;
  const start = $("requestArchiveStart"),
    cancel = $("requestArchiveCancel"),
    fresh = $("requestArchiveNew"),
    resume = partial && run?.id;
  start.textContent = resume
    ? "Riprendi sincronizzazione"
    : done
      ? "Aggiorna archivio"
      : "Sincronizza richieste";
  start.dataset.resumeRun = resume ? run.id : "";
  start.disabled = active || Boolean(appState?.active) || Boolean(schemaError);
  cancel.classList.toggle("is-hidden", !active);
  cancel.disabled = Boolean(state.cancelling);
  fresh.classList.toggle("is-hidden", !partial || active);
  fresh.disabled = Boolean(appState?.active) || Boolean(schemaError);
  const bar = $("requestArchiveProgress"),
    percent = progress?.total
      ? Math.round(Math.min(100, (progress.index / progress.total) * 100))
      : done
        ? 100
        : 0;
  bar.classList.toggle("is-hidden", !active && !done);
  bar.querySelector("span").style.width = `${percent}%`;
}
function renderMandateArchive() {
  const state = appState?.mandateArchive ?? {},
    run = state.latestRun,
    progress = state.progress,
    active = Boolean(state.active),
    schemaError = state.schemaError,
    error = state.lastError || run?.error_message;
  const done = run?.status === "completed",
    partial = ["failed", "cancelled", "completed_with_errors"].includes(
      run?.status,
    );
  let title = "Pronto per la prima sincronizzazione",
    message =
      "La scheda “Incarichi aperti” deve rimanere aperta e autenticata.",
    badge = "Mai eseguita",
    tone = "is-idle";
  if (schemaError) {
    title = "Aggiornamento archivio dati necessario";
    message = schemaError;
    badge = "Da configurare";
    tone = "is-error";
  } else if (active && progress?.phase === "index") {
    title = "Sto leggendo tutte le pagine dell’archivio";
    message = progress.title;
    badge = "Indicizzazione";
    tone = "is-running";
  } else if (active && progress) {
    title = progress.title;
    message = `Incarico ${progress.index} di ${progress.total}${progress.failed ? ` · ${progress.failed} da riprovare` : ""}`;
    badge = state.cancelling ? "Interruzione…" : "Sincronizzazione";
    tone = state.cancelling ? "is-error" : "is-running";
  } else if (done) {
    title = `${run.processed_mandates} immobili sincronizzati`;
    message = `Ultimo aggiornamento ${fmtDate(run.completed_at ?? run.updated_at)}`;
    badge = "Completata";
    tone = "is-complete";
  } else if (partial) {
    title = `${run?.processed_mandates ?? 0} immobili già acquisiti`;
    message =
      error || `${run?.failed_mandates ?? 0} incarichi restano da riprovare`;
    badge = "Riprendibile";
    tone = "is-resumable";
  } else if (error) {
    title = "La sincronizzazione richiede attenzione";
    message = error;
    badge = "Errore";
    tone = "is-error";
  }
  $("mandateArchiveTitle").textContent = title;
  $("mandateArchiveMessage").textContent = message;
  $("mandateArchiveBadge").className = `status-pill ${tone}`;
  $("mandateArchiveBadge").innerHTML = `<span></span>${badge}`;
  const start = $("mandateArchiveStart"),
    cancel = $("mandateArchiveCancel"),
    fresh = $("mandateArchiveNew"),
    resume = partial && run?.id;
  start.textContent = resume
    ? "Riprendi sincronizzazione"
    : done
      ? "Aggiorna portafoglio"
      : "Sincronizza incarichi";
  start.dataset.resumeRun = resume ? run.id : "";
  start.disabled =
    active ||
    Boolean(appState?.active) ||
    Boolean(appState?.requestArchive?.active) ||
    Boolean(schemaError);
  cancel.classList.toggle("is-hidden", !active);
  cancel.disabled = Boolean(state.cancelling);
  fresh.classList.toggle("is-hidden", !partial || active);
  fresh.disabled =
    Boolean(appState?.active) ||
    Boolean(appState?.requestArchive?.active) ||
    Boolean(schemaError);
  const bar = $("mandateArchiveProgress"),
    percent = progress?.total
      ? Math.round(Math.min(100, (progress.index / progress.total) * 100))
      : done
        ? 100
        : 0;
  bar.classList.toggle("is-hidden", !active && !done);
  bar.querySelector("span").style.width = `${percent}%`;
}
function renderStreetRun() {
  const state = appState?.streetRun ?? {},
    checkpoint = state.checkpoint,
    active = Boolean(state.active),
    resumable = Boolean(!active && checkpoint && ["paused", "failed", "running"].includes(checkpoint.status)),
    error = state.lastError || checkpoint?.lastError;
  const start = $("streetRunStart"),
    cancel = $("streetRunCancel"),
    abandon = $("streetRunAbandon"),
    input = $("streetRunInput"),
    importName = $("streetImportName"),
    dryToggle = $("dryRunToggle"),
    streetFilterInputs = ["streetFloorMode", "streetFloorValue", "streetMinCivic", "streetMaxCivic", "streetResidentialOnly"]
      .map((id) => $(id));
  if (resumable) {
    input.value = checkpoint.requestedStreet ?? input.value;
    importName.value = checkpoint.runSettings?.importStreet ?? "";
    dryToggle.checked = checkpoint.runSettings?.keepAcquisition ?? checkpoint.mode !== "live";
  }
  dryToggle.disabled = active || resumable;
  input.disabled = active || resumable;
  importName.disabled = active || resumable;
  for (const control of streetFilterInputs) control.disabled = active || resumable;
  $("streetFloorValue").disabled = active || resumable || $("streetFloorMode").value === "any";
  $("streetRunStartLabel").textContent = resumable ? "Riprendi dal punto salvato" : dryToggle.checked ? "Acquisisci e conserva" : "Acquisisci e importa";
  start.disabled =
    Boolean(appState?.active) ||
    Boolean(appState?.requestArchive?.active) ||
    Boolean(appState?.mandateArchive?.active);
  start.classList.toggle("is-hidden", active);
  cancel.classList.toggle("is-hidden", !active);
  cancel.disabled = Boolean(state.cancelling);
  abandon.classList.toggle("is-hidden", !active && !resumable);
  abandon.classList.toggle("danger", active);
  abandon.classList.toggle("secondary", !active);
  abandon.textContent = active ? "Interrompi" : "Nuova acquisizione";
  abandon.disabled = Boolean(appState?.stoppingAll);
  if (!checkpoint || (!active && !resumable)) {
    $("streetRunSummary").classList.add("is-hidden");
    $("streetRunSummary").innerHTML = "";
    $("streetRunProgress").classList.add("is-hidden");
    return;
  }
  $("streetRunSummary").classList.remove("is-hidden");
  const variants = checkpoint.variants ?? [],
    completedVariants = Math.min(
      checkpoint.currentVariantIndex ?? 0,
      variants.length,
    ),
    percent = variants.length
      ? Math.round((completedVariants / variants.length) * 100)
      : 0,
    failed = (checkpoint.results ?? []).filter(
      (result) => result.outcome === "failed",
    ).length,
    occurrences =
      checkpoint.totalAcceptedOccurrences ??
      checkpoint.totalAcceptedProperties ??
      0,
    filterSkips = (checkpoint.results ?? []).reduce((total, result) =>
      total + Object.values(result.filterSkips ?? {}).reduce((sum, count) => sum + Number(count ?? 0), 0), 0),
    activeFilters = [
      checkpoint.filters?.residentialOnly !== false ? "solo abitazioni" : null,
      checkpoint.filters?.floorMode !== "any" && checkpoint.filters?.floorValue != null
        ? `piano ${checkpoint.filters.floorMode === "exact" ? "=" : checkpoint.filters.floorMode === "minimum" ? "≥" : "≤"} ${checkpoint.filters.floorValue}` : null,
      checkpoint.filters?.minCivicNumber != null || checkpoint.filters?.maxCivicNumber != null
        ? `civici ${checkpoint.filters.minCivicNumber ?? "inizio"}–${checkpoint.filters.maxCivicNumber ?? "fine"}` : null,
    ].filter(Boolean).join(" · ");
  $("streetRunSummary").innerHTML =
    `<div class="street-run-current"><div><small>Varianti esatte</small><strong>${completedVariants}/${variants.length}</strong><span>Acquisizione di ogni variante in corso</span></div><dl><div><dt>Righe lette</dt><dd>${checkpoint.totalRawRecords ?? 0}</dd></div><div><dt>Case distinte</dt><dd>${checkpoint.totalAcceptedProperties ?? 0}</dd></div><div><dt>Righe tenute</dt><dd>${occurrences}</dd></div><div><dt>Escluse dai filtri</dt><dd>${filterSkips}</dd></div><div><dt>Interrogazioni fallite</dt><dd>${failed}</dd></div></dl></div><p class="street-run-variants"><b>${esc(checkpoint.requestedStreet)}</b> · ${esc(checkpoint.runSettings?.keepAcquisition ? "acquisizione da conservare" : checkpoint.mode === "live" ? "acquisizione con import" : "dry-run storico")}${activeFilters ? ` · ${esc(activeFilters)}` : ""} · ${variants.map((v, index) => `variante ${esc(v.sourceId)}: ${index < completedVariants ? "completata" : index === completedVariants && active ? "in corso" : "in attesa"}`).join(" · ")}${checkpoint.totalOwnersRead ? `<br>Proprietari letti: <b>${checkpoint.totalOwnersRead}</b>` : ""}${error ? `<br><b>Errore della run corrente:</b> ${esc(error)}` : ""}</p>`;
  const progress = $("streetRunProgress");
  progress.classList.remove("is-hidden");
  progress.querySelector("span").style.width = `${percent}%`;
}
/* La coda del registro e' un dato del database, non una preferenza locale:
 * qui si mostra soltanto, l'ordine e la presa in carico li decide il server. */
function renderStreetRegistry() {
  const registry = appState?.streetRegistry ?? {},
    claim = registry.claim ?? null,
    queue = Array.isArray(registry.queue) ? registry.queue : [],
    streetActive = Boolean(appState?.streetRun?.active),
    network = registry.network ?? {},
    start = $("networkRegistryStart"),
    pause = $("networkRegistryPause"),
    refresh = $("networkRegistryRefresh"),
    zone = $("networkRegistryZone"),
    next = $("networkRegistryNext"),
    meta = $("networkRegistryMeta"),
    list = $("networkRegistryQueue"),
    errore = $("networkRegistryError");

  const zones = Array.isArray(registry.zones) ? registry.zones : [],
    selectedZoneId = registry.selectedZoneId ?? "",
    zoneOptionsKey = zones.map((item) => `${item.id}:${item.zone_number}:${item.name}`).join("|");
  if (zone.dataset.optionsKey !== zoneOptionsKey) {
    zone.innerHTML = '<option value="">Tutta Bitonto · dal centro città</option>'
      + zones.map((item) => `<option value="${esc(item.id)}">${item.zone_number == null ? "" : `${esc(String(item.zone_number))} · `}${esc(item.name)}</option>`).join("");
    zone.dataset.optionsKey = zoneOptionsKey;
  }
  zone.value = selectedZoneId;

  start.disabled = streetActive
    || Boolean(network.active)
    || Boolean(registry.loading)
    || Boolean(appState?.active)
    || Boolean(appState?.requestArchive?.active)
    || Boolean(appState?.mandateArchive?.active);
  start.classList.toggle("is-hidden", Boolean(network.active));
  pause.classList.toggle("is-hidden", !network.active);
  pause.disabled = Boolean(network.stopping);
  refresh.disabled = Boolean(registry.loading) || Boolean(network.active);
  zone.disabled = Boolean(registry.loading) || Boolean(network.active) || Boolean(claim);

  if (claim) {
    next.textContent = network.active
      ? `In lavorazione: ${claim.canonical_name}`
      : `Da riprendere: ${claim.canonical_name}`;
    meta.textContent = descriviPosizioneVia(claim);
  } else if (registry.loading) {
    next.textContent = "Carico la coda…";
    meta.textContent = "";
  } else if (queue.length) {
    next.textContent = `Prossima via: ${queue[0].canonical_name}`;
    meta.textContent = descriviPosizioneVia(queue[0]);
  } else {
    next.textContent = "Nessuna via in attesa nel registro.";
    meta.textContent = registry.lastError ? "" : "La coda è esaurita oppure le lavorazioni sono già prese in carico.";
  }

  list.innerHTML = queue.slice(0, 10).map((item) => {
    const zoneScope = Boolean(selectedZoneId),
      rank = zoneScope ? item.zone_rank : item.city_rank,
      senzaRank = rank == null;
    return `<li class="${senzaRank ? "is-unranked" : ""}">`
      + `<span class="srq-rank">${senzaRank ? "—" : esc(String(rank))}</span>`
      + `<span class="srq-name">${esc(item.canonical_name)}</span>`
      + `<span class="srq-zone">${esc(senzaRank ? "senza posizione" : item.zone_name || "zona non assegnata")}</span>`
      + "</li>";
  }).join("");

  errore.classList.toggle("is-hidden", !registry.lastError);
  errore.textContent = registry.lastError ?? "";
}

function descriviPosizioneVia(item) {
  if (!item) return "";
  const zoneScope = Boolean(appState?.streetRegistry?.selectedZoneId);
  if (zoneScope && item.zone_rank != null) {
    const distanzaZona = item.zone_distance_m == null ? null : `${Math.round(Number(item.zone_distance_m))} m dal centro zona`;
    return [`${item.zone_rank}ª nella zona`, distanzaZona, item.zone_name].filter(Boolean).join(" · ");
  }
  if (item.city_rank == null) {
    return "Senza geometria: nessuna posizione dal centro, resta in fondo alla coda in ordine di Codvia.";
  }
  const distanza = item.city_distance_m == null ? null : `${Math.round(Number(item.city_distance_m))} m dal centro`;
  return [`${item.city_rank}ª dal centro`, distanza, item.zone_name].filter(Boolean).join(" · ");
}

function renderStreetRunInternalProgress(progress) {
  if (!progress) return;
  const summary = $("streetRunSummary"),
    checkpoint = appState?.streetRun?.checkpoint,
    variants = checkpoint?.variants ?? [];
  let line = $("streetRunInternalProgress");
  if (!line) {
    line = document.createElement("p");
    line.id = "streetRunInternalProgress";
    line.className = "street-run-internal-progress";
    summary.appendChild(line);
  }
  const labels = {
      preparing: "Preparo la scansione",
      "loading-results": "Attendo l'elenco completo da SISTER",
      "parsing-properties": "Leggo la tabella immobili",
      "reading-owners": "Leggo gli intestatari",
      returning: "Ritorno all'elenco indirizzi",
    },
    position = progress.total
      ? ` ${progress.current} di ${progress.total}`
      : "",
    address = progress.address ? ` · ${progress.address}` : "";
  line.textContent = `${labels[progress.phase] ?? "Scansione in corso"}${position}${address}`;
  const completed = Math.min(
      checkpoint?.currentVariantIndex ?? 0,
      variants.length,
    ),
    fraction = progress.total
      ? Math.min(1, progress.current / progress.total)
      : 0,
    percent = variants.length
      ? Math.round(((completed + fraction) / variants.length) * 100)
      : 0;
  $("streetRunProgress").classList.remove("is-hidden");
  $("streetRunProgress").querySelector("span").style.width = `${percent}%`;
}
function renderNetworkCounters(checkpoint, state) {
  const counters = $("networkRunCounters");
  if (!counters) return;
  if (!checkpoint) {
    counters.classList.add("is-hidden");
    counters.innerHTML = "";
    return;
  }
  const skipped = checkpoint.skipped ?? {},
    skipTotal = Object.values(skipped).reduce((sum, value) => sum + Number(value || 0), 0),
    depth = state?.progress?.depth ?? checkpoint.pending?.[0]?.depth ?? null,
    rows = [
      // «CF in coda», non «in coda»: qui il numero conta persone da visitare,
      // e «in coda» in questa app ha sempre voluto dire immobili.
      ["CF in coda", `${checkpoint.pending?.length ?? 0}`, "Codici fiscali ancora da visitare"],
      ["Ottenuti", `${checkpoint.acceptedProperties ?? 0}/${checkpoint.settings.targetProperties}`, "Immobili accettati sul totale richiesto"],
      ["Livello", depth == null ? "—" : `${depth}/${checkpoint.settings.maxDepth}`, "Distanza dai codici fiscali di partenza"],
      ["Scartati", `${skipTotal}`, "Candidati esclusi dai filtri o dal controllo catastale"],
    ];
  counters.classList.remove("is-hidden");
  counters.innerHTML = rows.map(([name, value, hint]) => `<div title="${esc(hint)}"><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`).join("");
}
function renderNetworkRun() {
  const registry = appState?.streetRegistry ?? {},
    network = registry.network ?? {},
    progress = network.progress ?? null,
    active = Boolean(network.active),
    ids = ["networkStreetFloorMode", "networkStreetFloorValue", "networkStreetMinCivic", "networkStreetMaxCivic", "networkStreetResidentialOnly"];
  ids.forEach((id) => { $(id).disabled = active; });
  $("networkStreetFloorValue").disabled = active || $("networkStreetFloorMode").value === "any";
  const summary = $("networkRegistrySummary");
  if (!active && !progress) {
    summary.classList.add("is-hidden");
    summary.innerHTML = "";
    return;
  }
  summary.classList.remove("is-hidden");
  const completed = progress?.completedStreets ?? 0,
    processed = progress?.processedStreets ?? 0,
    recheck = progress?.recheckStreets ?? 0,
    failed = progress?.failedStreets ?? 0,
    current = progress?.currentStreet ?? registry.claim?.canonical_name ?? null;
  const error = network.lastError ?? registry.lastError;
  summary.innerHTML = `<div class="street-run-current network-run-current"><div><small>Vie completate</small><strong>${completed}</strong><span>${current ? `Ora: ${esc(current)}` : active ? "Cerco la prossima via" : "Sessione terminata"}</span></div><dl><div><dt>Lavorate</dt><dd>${processed}</dd></div><div><dt>Da controllare</dt><dd>${recheck}</dd></div><div><dt>Fallite</dt><dd>${failed}</dd></div></dl></div>${error ? `<p class="street-run-variants"><b>Attenzione:</b> ${esc(error)}</p>` : ""}`;
}
function rigaDiario(x) {
  return `<div class="activity-item is-${x.tone}"><time>${fmtTime(x.at)}</time><i></i><p>${esc(x.message)}</p></div>`;
}

function firmaRigaDiario(x) {
  return x ? `${x.at}${x.message}` : "";
}

/**
 * Il diario delle operazioni, scritto una riga alla volta.
 *
 * Ogni riga di diario ridisegnava tutte e trecento le righe — e con loro i due
 * pannelli degli archivi, che con il diario non c'entrano niente. Durante una
 * run il diario scrive di continuo: era l'interfaccia che si inchiodava mentre
 * il worker lavorava, cioè esattamente quando serviva poterla guardare.
 *
 * Adesso le righe nuove si aggiungono in cima e quelle in fondo cadono: si
 * ridisegna tutto solo quando il diario è cambiato in un modo che non è
 * «sono arrivate delle righe nuove».
 */
function renderActivity() {
  const items = appState?.activity ?? [];
  const lista = $("activityList");
  const cima = firmaRigaDiario(items[0]);

  if (cima === attivitaCimaDisegnata && items.length === attivitaRigheDisegnate) return;

  if (!items.length) {
    lista.innerHTML = `<p class="empty-message">Qui compariranno le operazioni svolte.</p>`;
    attivitaCimaDisegnata = "";
    attivitaRigheDisegnate = 0;
    return;
  }

  /* Quante righe sono comparse in cima rispetto all'ultimo disegno. -1 vuol
   * dire «non lo so»: si ridisegna tutto. */
  let nuove = -1;
  if (attivitaCimaDisegnata && attivitaRigheDisegnate) {
    const limite = Math.min(items.length, 32);
    for (let indice = 0; indice < limite; indice += 1) {
      if (firmaRigaDiario(items[indice]) === attivitaCimaDisegnata) {
        nuove = indice;
        break;
      }
    }
  }

  if (nuove > 0 && lista.firstElementChild && !lista.querySelector(".empty-message")) {
    lista.insertAdjacentHTML("afterbegin", items.slice(0, nuove).map(rigaDiario).join(""));
    while (lista.childElementCount > MAX_RIGHE_DIARIO) lista.lastElementChild.remove();
  } else if (nuove !== 0) {
    lista.innerHTML = items.slice(0, MAX_RIGHE_DIARIO).map(rigaDiario).join("");
  }

  attivitaCimaDisegnata = cima;
  attivitaRigheDisegnate = items.length;
}
function renderDiagnosticErrors() {
  const items = appState?.diagnosticErrors ?? [];
  $("diagnosticErrorCount").textContent = items.length;
  /* Ogni arresto porta con sé il suo dettaglio tecnico in JSON indentato:
   * riscriverli tutti a ogni disegno costa, e cambiano solo quando il worker
   * si ferma. */
  const renderKey = items.map((item) => `${item.at}${item.jobId ?? ""}`).join("|");
  if (renderKey === diagnosticiRenderKey) return;
  diagnosticiRenderKey = renderKey;
  $("diagnosticErrorList").innerHTML = items.length
    ? items
        .map((item) => {
          const action =
              item.details?.action ??
              item.details?.operationLabel ??
              "Operazione non identificata",
            property =
              item.details?.propertyAddress ?? item.details?.cadastralKey,
            technical = JSON.stringify(item.details ?? {}, null, 2),
            source = item.source === "run-auditor" ? "Sorveglianza automatica" : item.source === "street-run" ? "Acquisizione SISTER" : item.source === "worker" ? "Import Cloud" : item.source,
            status = item.status === "needs_review" ? "Da verificare" : item.status === "failed" ? "Errore" : item.status;
          return `<article class="diagnostic-error-item"><header><div><b>${esc(item.message)}</b><small>${fmtDate(item.at)} · ${esc(source)} · ${esc(status)}</small></div><span>${esc(item.jobId?.slice(0, 8) ?? "—")}</span></header><p><b>Passaggio:</b> ${esc(action)}${property ? ` · <b>Immobile:</b> ${esc(property)}` : ""}</p><details><summary>Dettagli tecnici</summary><pre>${esc(technical)}</pre></details></article>`;
        })
        .join("")
    : `<p class="empty-message">Nessuna anomalia rilevata.</p>`;
}
function renderSoftwareUpdate() {
  const state = appState?.softwareUpdate ?? {
    status: "unavailable",
    currentVersion: appState?.version,
    message: "Controllo non disponibile",
    percent: null,
  };
  const active = Boolean(appState?.active);
  let action = "check",
    label = "Controlla adesso",
    disabled = false;
  if (state.status === "checking") {
    label = "Controllo in corso…";
    disabled = true;
  } else if (state.status === "available") {
    action = "download";
    label = active
      ? "Termina prima il lavoro"
      : `Scarica v${state.availableVersion}`;
    disabled = active;
  } else if (state.status === "downloading") {
    action = "download";
    label = `Scaricamento ${Math.round(state.percent ?? 0)}%`;
    disabled = true;
  } else if (state.status === "downloaded") {
    action = "install";
    label = active ? "Termina prima il lavoro" : "Installa e riavvia";
    disabled = active;
  } else if (state.status === "unavailable") {
    label = "Solo nell’app installata";
    disabled = true;
  } else if (state.status === "up_to_date") {
    label = "Controlla di nuovo";
  } else if (state.status === "error") {
    label = "Riprova il controllo";
  }
  const title =
    state.status === "available"
      ? `Versione ${state.availableVersion} disponibile`
      : state.status === "downloaded"
        ? "Aggiornamento pronto"
        : state.status === "up_to_date"
          ? `Versione ${state.currentVersion} aggiornata`
          : "Aggiornamenti del programma";
  $("softwareUpdateTitle").textContent = title;
  $("softwareUpdateMessage").textContent = state.message;
  const progress = $("softwareUpdateProgress");
  progress.classList.toggle("is-hidden", state.status !== "downloading");
  progress.querySelector("span").style.width =
    `${Math.max(0, Math.min(100, state.percent ?? 0))}%`;
  const settingsButton = $("softwareUpdateAction");
  const cancelButton = $("softwareUpdateCancel");
  cancelButton.classList.toggle("is-hidden", state.status !== "downloading");
  cancelButton.disabled = Boolean(appState?.stoppingAll);
  settingsButton.dataset.updateAction = action;
  settingsButton.textContent = label;
  settingsButton.disabled = disabled;
  settingsButton.className = `button ${["available", "downloaded"].includes(state.status) ? "primary" : "secondary"}`;
  const headerButton = $("updateButton");
  headerButton.dataset.updateAction = action;
  headerButton.textContent =
    state.status === "available"
      ? `Aggiorna a v${state.availableVersion}`
      : state.status === "downloaded"
        ? "Installa aggiornamento"
        : state.status === "downloading"
          ? `${Math.round(state.percent ?? 0)}% scaricato`
          : state.status === "up_to_date"
            ? "Programma aggiornato"
            : "Controlla aggiornamenti";
  headerButton.disabled = disabled;
  headerButton.className = `button ${["available", "downloaded"].includes(state.status) ? "primary" : "secondary"}`;
}

function renderStopAll() {
  const canStop =
    Boolean(appState?.workerV2Active) ||
    Boolean(appState?.active) ||
    Boolean(appState?.requestArchive?.active) ||
    Boolean(appState?.mandateArchive?.active) ||
    Boolean(appState?.streetRun?.active) ||
    Boolean(appState?.networkRun?.active) ||
    appState?.softwareUpdate?.status === "downloading";
  const button = $("stopAllButton");
  button.classList.toggle("is-hidden", !canStop);
  button.disabled = Boolean(appState?.stoppingAll);
  button.textContent = appState?.stoppingAll ? "Arresto in corso…" : "Arresta processo";
}
function renderReview() {
  const dialog = $("acquisitionReviewDialog"),
    review =
      appState?.prompt?.kind === "acquisition-review"
        ? appState.prompt.review
        : null;
  if (!review) {
    if (dialog.open) dialog.close();
    return;
  }
  const issues = review.acquisitionIssues ?? [];
  $("acquisitionReviewContext").textContent =
    [review.municipality, review.street, review.civicNumber]
      .filter(Boolean)
      .join(" · ") || "Risultati acquisiti";
  $("acquisitionReviewCount").textContent =
    `${review.properties.length} immobili acquisiti${issues.length ? ` · ${issues.length} righe escluse` : ""}`;
  const issueCards = issues
    .map(
      (issue) =>
        `<article class="review-property is-warning"><section class="review-owners"><p class="eyebrow">Riga esclusa dal paracadute</p><strong>${esc(issue.status === "acquisition_skipped" ? "Saltata manualmente" : "Non acquisibile dopo i tentativi")}</strong><p>${esc(issue.reason)}</p></section><section class="review-property-data"><h3>${esc(issue.address ?? "Indirizzo non disponibile")}</h3><p>${esc(issue.cadastralKey)}</p></section></article>`,
    )
    .join("");
  $("acquisitionReviewContent").innerHTML =
    issueCards +
    review.properties
      .map(
        (p, i) =>
          `<article class="review-property"><section class="review-owners"><p class="eyebrow">Proprietari · ${p.owners.length}</p>${p.owners.map((o) => `<div class="review-owner"><div><strong>${esc(o.fullName)}</strong><small>${esc(o.taxCode ?? "CF mancante")}</small></div><div><span>${esc([o.birthPlace, o.birthDate].filter(Boolean).join(" · ") || "Nascita non disponibile")}</span><b>${o.sharePercentage == null ? "Quota n/d" : `${new Intl.NumberFormat("it-IT").format(o.sharePercentage)}%`}</b></div></div>`).join("") || "Nessun proprietario"}</section><section class="review-property-data"><p class="eyebrow">Immobile ${i + 1}</p><h3>${esc(p.address ?? "Indirizzo non disponibile")}</h3><p>${esc(p.cadastralKey)}</p><dl><div><dt>Categoria</dt><dd>${esc(p.category ?? "—")}</dd></div><div><dt>Classe</dt><dd>${esc(p.class ?? "—")}</dd></div><div><dt>Consistenza</dt><dd>${esc(p.consistency ?? "—")}</dd></div><div><dt>Rendita</dt><dd>${p.cadastralIncome == null ? "—" : new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" }).format(p.cadastralIncome)}</dd></div></dl></section></article>`,
      )
      .join("");
  if (!dialog.open) dialog.showModal();
}

function input(name, label, value, type = "text") {
  return `<label class="manual-field">${esc(label)}<input name="${esc(name)}" type="${type}" value="${esc(value ?? "")}" /></label>`;
}
function renderCorrections() {
  const panel = $("manualCorrectionPanel"),
    container = $("manualCorrectionFields");
  if (!resolutionDetail) {
    container.innerHTML = `<p class="empty-message">Apri una lavorazione per vedere i dati correggibili.</p>`;
    return;
  }
  const props = resolutionDetail.properties ?? [],
    people = resolutionDetail.people ?? [],
    ownerships = resolutionDetail.ownerships ?? [];
  container.innerHTML = props.length
    ? props
        .map((p, index) => {
          const related = ownerships
            .filter((o) => o.property_id === p.id)
            .map((o) => ({
              ownership: o,
              person: people.find((person) => person.id === o.person_id),
            }))
            .filter((item) => item.person);
          const confirming = pendingPropertyRemovalId === p.id;
          return `<article class="manual-property-card${confirming ? " is-removal-pending" : ""}" data-property-card-id="${p.id}"><header><div><p class="eyebrow">Immobile ${index + 1} di ${props.length}</p><h3>${esc(p.address ?? "Immobile senza indirizzo")}</h3></div><div class="manual-card-actions"><strong>${esc([p.sheet, p.parcel, p.subaltern].join(" · "))}</strong><button type="button" class="manual-remove-button" data-remove-property="${p.id}" aria-label="Rimuovi questo immobile dalla lavorazione" title="Rimuovi dalla lavorazione">×</button></div></header>${confirming ? `<div class="manual-removal-confirmation" role="alert"><div><strong>Rimuovere questo immobile dalla lavorazione?</strong><p>Verranno eliminati anche i nominativi collegati soltanto a questo immobile. Quelli presenti su altri immobili resteranno al sicuro.</p></div><div><button type="button" class="button secondary" data-cancel-property-removal>Annulla</button><button type="button" class="button danger solid" data-confirm-property-removal="${p.id}" ${propertyRemovalInFlight ? "disabled" : ""}>${propertyRemovalInFlight ? "Rimozione…" : "Rimuovi"}</button></div></div>` : ""}<div class="manual-property-columns"><section class="manual-owners-column"><h4>Dati dei proprietari</h4><p>Controlla anagrafica e quota riferita a questo immobile.</p>${related.map(({ ownership, person }) => `<div class="manual-owner" data-person-id="${person.id}" data-ownership-id="${ownership.id}"><h5>${esc(person.full_name)}</h5><div class="manual-grid">${input("fullName", "Nome completo", person.full_name)}${input("taxCode", "Codice fiscale", person.tax_code)}${input("birthPlace", "Luogo di nascita", person.birth_place)}${input("birthProvince", "Provincia", person.birth_province)}${input("birthDate", "Data di nascita", person.birth_date, "date")}${input("sharePercentage", "Quota su questo immobile (%)", ownership.share_percentage ?? person.share_percentage, "number")}<input name="shareOriginal" type="hidden" value="${esc(person.share_original || "1/1")}" /></div></div>`).join("") || `<p class="empty-message">Nessun proprietario collegato. Correggi i dati SISTER prima di riprendere.</p>`}</section><section class="manual-property-column" data-property-id="${p.id}"><h4>Dati dell'immobile</h4><p>Controlla identificativi catastali e indirizzo.</p><div class="manual-grid">${input("sheet", "Foglio", p.sheet)}${input("parcel", "Particella", p.parcel)}${input("subaltern", "Subalterno", p.subaltern)}${input("category", "Categoria", p.category)}${input("address", "Indirizzo", p.address)}${input("class", "Classe", p.class)}${input("consistency", "Consistenza", p.consistency)}${input("cadastralIncome", "Rendita", p.cadastral_income, "number")}</div></section></div></article>`;
        })
        .join("")
    : `<div class="manual-corrections-empty"><strong>Non ci sono più immobili in questa lavorazione.</strong><p>Puoi chiudere questa sezione oppure annullare definitivamente il lavoro.</p></div>`;
  const submit = $("manualCorrectionForm").querySelector(
    'button[type="submit"]',
  );
  submit.disabled = !props.length;
  panel.classList.remove("is-hidden");
}
async function loadResolution(jobId, show = true) {
  resolutionJobId = jobId;
  resolutionDetail = await window.propertyWorker.getJobDetails(jobId);
  if (show) {
    renderCorrections();
    goTo("manualCorrectionPanel");
  }
}
function nullableNumber(value) {
  return value.trim() === "" ? null : Number(value.replace(",", "."));
}

/**
 * Un campo vuoto vuol dire «usa il valore predefinito», non zero.
 *
 * `Number("")` restituisce 0, non `NaN`: mandando quello, il normalizzatore
 * della run lo prendeva per un numero valido e lo stringeva dentro l'intervallo
 * consentito. Lasciare vuoto «Persone da visitare» non dava il tetto di 80: ne
 * dava 1, e la run visitava una persona sola e si chiudeva dicendo che era
 * andata bene. Con `undefined` il predefinito documentato torna a valere.
 */
function numeroOMancante(value) {
  return String(value).trim() === "" ? undefined : Number(String(value).replace(",", "."));
}

/**
 * I filtri della rete proprietari.
 *
 * Ogni gruppo e' un bottone: si apre uno per volta, cosi' la scheda non
 * cresce mai in altezza e non nasce lo scorrimento interno. Un bottone acceso
 * dice che quel filtro ha un valore e restringera' la ricerca — si vede senza
 * doverlo aprire.
 *
 * Nessun campo e' obbligatorio: quello che lasci vuoto non limita niente, e
 * per l'estensione della rete vale il valore predefinito scritto nel
 * segnaposto.
 */
const FILTRI_RETE = {
  floor: ["networkFloorMode", "networkFloorValue"],
  age: ["networkMinOwnerAge", "networkMaxOwnerAge"],
  count: ["networkMinOwnerCount", "networkMaxOwnerCount"],
  civic: ["networkMinCivic", "networkMaxCivic"],
  share: ["networkMinShare"],
  reach: ["networkMaxDepth", "networkSeedCount", "networkMaxPeople"],
};

let filtroReteAperto = null;

/** Un filtro e' attivo quando almeno un suo campo dice qualcosa. */
function filtroReteAttivo(gruppo) {
  if (gruppo === "floor") {
    return $("networkFloorMode").value !== "any" && $("networkFloorValue").value.trim() !== "";
  }
  return (FILTRI_RETE[gruppo] ?? []).some((id) => $(id).value.trim() !== "");
}

function svuotaFiltroRete(gruppo) {
  for (const id of FILTRI_RETE[gruppo] ?? []) {
    if (id === "networkFloorMode") $(id).value = "any";
    else $(id).value = "";
  }
  if (gruppo === "floor") $("networkFloorValue").disabled = true;
}

function apriFiltroRete(gruppo) {
  filtroReteAperto = filtroReteAperto === gruppo ? null : gruppo;
  /* Aprendo un gruppo si chiude il precedente, spiegazione compresa: due
   * pannelli aperti riporterebbero lo scorrimento da cui siamo partiti. */
  for (const esistente of Object.keys(FILTRI_RETE)) {
    const spiegazione = document.querySelector(`[data-net-explain="${esistente}"]`);
    if (spiegazione && esistente !== filtroReteAperto) {
      spiegazione.hidden = true;
      document.querySelector(`[data-net-info="${esistente}"]`)?.setAttribute("aria-expanded", "false");
    }
  }
  renderFiltriRete();
  if (filtroReteAperto) {
    const pannello = document.querySelector(`[data-net-panel="${filtroReteAperto}"]`);
    pannello?.querySelector("input:not([disabled]), select")?.focus();
  }
}

/* La scheda si allarga quando una spiegazione e' aperta, invece di scorrere. */
function adeguaAltezzaCarosello() {
  const apertaUnaSpiegazione = Boolean(
    document.querySelector(".net-explain:not([hidden])"),
  );
  document.querySelector(".run-carousel")?.classList.toggle("is-tall", apertaUnaSpiegazione);
}

function renderFiltriRete() {
  const inCorso = Boolean(appState?.networkRun?.active);
  let almenoUnoAttivo = false;

  for (const gruppo of Object.keys(FILTRI_RETE)) {
    const attivo = filtroReteAttivo(gruppo);
    almenoUnoAttivo = almenoUnoAttivo || attivo;

    const chip = document.querySelector(`[data-net-chip="${gruppo}"]`);
    if (chip) {
      chip.classList.toggle("is-active", attivo);
      chip.classList.toggle("is-open", filtroReteAperto === gruppo);
      chip.setAttribute("aria-expanded", String(filtroReteAperto === gruppo));
      chip.disabled = inCorso;
    }

    const pannello = document.querySelector(`[data-net-panel="${gruppo}"]`);
    if (pannello) pannello.hidden = filtroReteAperto !== gruppo;

    const azzera = document.querySelector(`[data-net-clear="${gruppo}"]`);
    if (azzera) azzera.disabled = inCorso || !attivo;
  }

  const azzeraTutti = $("networkFilterReset");
  if (azzeraTutti) {
    azzeraTutti.hidden = !almenoUnoAttivo;
    azzeraTutti.disabled = inCorso;
  }

  adeguaAltezzaCarosello();
}

function portoniSheet() {
  const sheets = appState?.portoni?.sheets ?? [];
  return sheets.find((sheet) => sheet.id === selectedPortoniId) ?? sheets[0] ?? null;
}

function portoniRowsFromEditor() {
  const sheet = portoniSheet();
  if (!sheet) return [];
  return sheet.rows.map((row) => {
    const updated = { ...row };
    document.querySelectorAll(`[data-portoni-row="${CSS.escape(row.id)}"] [data-portoni-field]`).forEach((field) => {
      updated[field.dataset.portoniField] = field.value;
    });
    return updated;
  });
}

function portoniSettingsText(sheet) {
  const filters = sheet?.runSettings?.filters ?? sheet?.checkpoint?.filters ?? {};
  return [
    filters.residentialOnly !== false ? "solo abitazioni" : "categorie A e C",
    filters.floorMode && filters.floorMode !== "any" && filters.floorValue != null
      ? `piano ${filters.floorMode === "exact" ? "=" : filters.floorMode === "minimum" ? "≥" : "≤"} ${filters.floorValue}` : null,
    filters.minCivicNumber != null || filters.maxCivicNumber != null
      ? `civici ${filters.minCivicNumber ?? "inizio"}-${filters.maxCivicNumber ?? "fine"}` : null,
  ].filter(Boolean).join(" · ");
}

function progressoCheckpointSister(checkpoint) {
  if (!checkpoint) return null;
  const records = (checkpoint.results ?? []).flatMap((result) => result.recordLedger ?? []);
  const cursor = (checkpoint.results ?? []).find((result) => result.cursor)?.cursor ?? null;
  const total = (checkpoint.results ?? []).reduce((sum, result) => sum + Number(result.rawRecords || result.cursor?.total || 0), 0);
  const completed = records.filter((record) => record.status === "completed").length;
  const completedWithAnomalies = records.filter((record) => record.status === "completed_with_anomalies").length;
  const skipped = records.filter((record) => record.status === "skipped").length;
  return { state: checkpoint.status, position: cursor?.position ?? null, total, totalIsFinal: checkpoint.status === "completed", completed, completedWithAnomalies, skipped, remaining: Math.max(0, total - records.length), currentLabel: cursor?.label ?? null, currentOwnerNames: cursor?.ownerNames ?? [] };
}

function renderPortoni() {
  const state = appState?.portoni ?? { sheets: [] };
  const sheets = state.sheets ?? [];
  if (!selectedPortoniId || !sheets.some((sheet) => sheet.id === selectedPortoniId)) selectedPortoniId = sheets[0]?.id ?? null;
  const sheet = portoniSheet();
  $("portoniBadge").className = `status-pill ${state.active ? "is-running" : state.lastError ? "is-error" : "is-idle"}`;
  $("portoniBadge").innerHTML = `<span></span>${state.active ? "Acquisizione in corso" : "Pronto"}`;
  $("portoniStart").disabled = Boolean(state.active);
  for (const id of ["portoniStreet", "portoniBlank", "portoniResidentialOnly", "portoniFloorMode", "portoniFloorValue", "portoniMinCivic", "portoniMaxCivic"])
    $(id).disabled = Boolean(state.active) || (id === "portoniFloorValue" && $("portoniFloorMode").value === "any");
  $("portoniCancel").classList.toggle("is-hidden", !state.active);
  $("portoniError").classList.toggle("is-hidden", !state.lastError);
  $("portoniError").textContent = state.lastError ?? "";
  $("portoniProgress").classList.toggle("is-hidden", !state.active);
  if (state.progress) {
    const total = Math.max(1, Number(state.progress.total ?? 1));
    $("portoniProgress").querySelector("span").style.width = `${Math.min(100, Math.round(Number(state.progress.current ?? 0) / total * 100))}%`;
  }
  $("portoniCount").textContent = String(sheets.length);
  $("portoniHistory").innerHTML = sheets.length ? sheets.map((entry) => {
    const runStatus = entry.runStatus ?? "draft",
      resumable = ["paused", "failed", "running"].includes(runStatus),
      acquisitionState = statoAcquisizione(progressoCheckpointSister(entry.checkpoint)),
      statusLabel = acquisitionState?.title ?? (runStatus === "completed" ? "Acquisizione eseguita" : runStatus === "failed" ? "Interrotta con errore" : resumable ? "In pausa" : "Scheda manuale");
    return `<article class="portoni-history-row ${entry.id === selectedPortoniId ? "is-selected" : ""}">
    <button type="button" data-portoni-open="${esc(entry.id)}"><b>${esc(entry.street)}</b><small>${entry.rows.length} immobili conservati · ${esc(statusLabel)} · ${esc(portoniSettingsText(entry))} · ${fmtDate(entry.updatedAt)}${acquisitionState ? `<br>${esc(acquisitionState.detail)}` : ""}</small></button>
    ${resumable ? `<button type="button" class="button primary" data-portoni-resume="${esc(entry.id)}">Riprendi</button>` : entry.documentPath ? `<button type="button" class="button secondary" data-portoni-file="${esc(entry.documentPath)}">Apri PDF</button>` : `<span class="status-pill is-idle">${esc(statusLabel)}</span>`}
  </article>`;
  }).join("") : '<p class="empty-message">Le schede compariranno qui.</p>';
  $("portoniEditor").classList.toggle("is-hidden", !sheet);
  if (!sheet) return;
  const key = `${sheet.id}:${sheet.updatedAt}:${sheet.rows.length}`;
  if (portoniRenderKey === key) return;
  portoniRenderKey = key;
  $("portoniEditorTitle").textContent = `${sheet.street} · ${sheet.rows.length} immobili`;
  const completedRows = sheet.rows.filter((row) => (row.workState ?? "completed") === "completed").length,
    anomalyRows = sheet.rows.filter((row) => row.workState === "completed_with_anomalies").length,
    skippedRows = sheet.rows.filter((row) => row.workState === "skipped").length,
    pendingRows = sheet.rows.filter((row) => row.workState === "pending").length,
    checkpointProgress = progressoCheckpointSister(sheet.checkpoint),
    acquisitionState = statoAcquisizione(checkpointProgress),
    cursor = acquisitionState?.title
      ?? (sheet.checkpoint && sheet.runStatus !== "completed"
      ? `Riparte dalla variante ${fmtCount((sheet.checkpoint.currentVariantIndex ?? 0) + 1)} di ${fmtCount(sheet.checkpoint.variants?.length ?? 0)}`
      : sheet.runStatus === "draft" ? "Scheda manuale, nessuna acquisizione da riprendere" : "Acquisizione SISTER conclusa");
  $("portoniRunSummary").innerHTML = `<span>Motore Portoni</span><b>${esc(cursor)}</b><small>${sheet.runSettings ? `Impostazioni fissate alla partenza: ${esc(portoniSettingsText(sheet))}. ` : ""}${acquisitionState ? `${esc(acquisitionState.detail)}. ` : ""}${fmtNamedCount(completedRows, "eseguita", "eseguite")} · ${fmtNamedCount(anomalyRows, "con anomalie", "con anomalie")} · ${fmtNamedCount(skippedRows, "saltata", "saltate")} · ${fmtNamedCount(pendingRows, "da compilare", "da compilare")}</small>`;
  $("portoniRows").innerHTML = sheet.rows.map((row) => `<tr data-portoni-row="${esc(row.id)}">
    <td><b>${esc(row.sisterNames).replaceAll("\n", "<br>")}</b></td>
    <td><textarea data-portoni-field="actualNames" aria-label="Nominativi effettivi">${esc(row.actualNames)}</textarea></td>
    <td><input data-portoni-field="civicAndStair" value="${esc(row.civicAndStair)}" aria-label="Civico e scala"></td>
    <td><input data-portoni-field="floorAndInternal" value="${esc(row.floorAndInternal)}" aria-label="Piano e interno"></td>
    <td><textarea data-portoni-field="telephone" aria-label="Telefono">${esc(row.telephone)}</textarea></td>
    <td><select data-portoni-field="outcome" aria-label="Esito"><option value="">—</option>${[["assente","Assente"],["parlato","Parlato"],["interessato","Interessato"],["non_interessato","Non interessato"]].map(([value,label]) => `<option value="${value}" ${row.outcome === value ? "selected" : ""}>${label}</option>`).join("")}</select></td>
    <td><input type="date" data-portoni-field="visitedAt" value="${esc(row.visitedAt)}" aria-label="Data visita"></td>
    <td><textarea data-portoni-field="notes" aria-label="Note">${esc(row.notes)}</textarea></td>
    <td><span class="completion-label${row.workAnomalies?.length ? " has-tooltip" : ""}"${row.workAnomalies?.length ? ` tabindex="0" data-tooltip="${esc(row.workAnomalies.join(" · "))}"` : ""}>${row.workState === "skipped" ? "Saltato" : row.workState === "completed_with_anomalies" ? "Eseguito con anomalie" : "Eseguito"}</span></td>
  </tr>`).join("");
}

function refinementRunState(job) {
  const total = Number(job.import_progress?.total ?? job.total_properties ?? 0),
    handled = Math.min(total, Number(job.import_progress?.handled ?? job.processed_properties ?? 0)),
    anomalies = Math.min(handled, Number(job.import_progress?.completedWithAnomalies ?? 0)),
    skipped = Math.min(handled, Number(job.import_progress?.skipped ?? 0)),
    completed = Math.max(0, Number(job.import_progress?.completed ?? handled - skipped) - anomalies),
    started = Boolean(job.import_started_at),
    label = started
      ? `Interrotta · ${fmtNamedCount(completed, "eseguita", "eseguite")} · ${fmtNamedCount(anomalies, "con anomalia", "con anomalie")} · ${fmtNamedCount(skipped, "saltata", "saltate")} · ${fmtNamedCount(Math.max(0, total - handled), "aperta", "aperte")}`
      : `Mai avviata · ${fmtNamedCount(total, "riga da rifinire", "righe da rifinire")}`;
  return { total, started, label };
}

function isCompletedWorkRefinement(job) {
  return job?.acquisition?.refinementOrigin === "completed_lavorazione"
    && Boolean(job?.acquisition?.refinementSourceJobId);
}

function renderRefinementArchive() {
  const state = appState?.refinement ?? {},
    jobs = state.jobs ?? [],
    completed = state.completedImports ?? [],
    diagnostics = state.diagnosticErrors ?? [],
    renderKey = [state.active ? "active" : "idle", ...jobs.map((job) => `${job.id}:${job.updated_at}:${job.status}:${job.import_progress?.handled ?? 0}`), ...completed.map((item) => `${item.job.id}:${item.job.updated_at}`)].join("|");
  $("refinementJobCount").textContent = jobs.length;
  $("refinementCompletedCount").textContent = completed.length;
  $("refinementCompletedLoadMore").classList.toggle("is-hidden", !state.completedImportsHasMore);
  if (renderKey !== refinementJobsRenderKey) {
    refinementJobsRenderKey = renderKey;
    $("refinementJobsList").innerHTML = jobs.length ? jobs.map((job) => {
      const progress = refinementRunState(job),
        completedWorkSeed = isCompletedWorkRefinement(job),
        acquisitionProgress = job.acquisition?.acquisitionProgress,
        acquisitionState = statoAcquisizione(acquisitionProgress),
        acquisitionIncomplete = jobAcquisitionIncomplete(job),
        place = [job.municipality, job.street, civicNumberFromJob(job)].filter(Boolean).join(" · ") || `Rifinitura ${job.id.slice(0, 8)}`,
        settings = riassuntoAcquisizione(job.acquisition) || "Impostazioni storiche non disponibili",
        canResume = !state.active && job.status !== "completed" && !acquisitionIncomplete && Number(job.total_properties ?? 0) > 0,
        help = acquisitionState?.detail
          ?? (completedWorkSeed
            ? "Questa via proviene da una Lavorazione conclusa. La Rifinitura partirà con una nuova acquisizione SISTER indipendente."
            : progress.started ? "La ripresa parte dalla prima riga aperta e non ripete quelle concluse." : "");
      const primaryAction = completedWorkSeed && !state.active && !acquisitionProgress
        ? `<button class="row-primary" data-resume-acquisition="${job.id}">Avvia rifinitura</button>`
        : acquisitionIncomplete && !state.active
        ? `<button class="row-primary" data-resume-acquisition="${job.id}">Continua acquisizione</button>`
        : canResume
          ? `<button class="row-primary" data-resume-job="${job.id}">${progress.started ? "Riprendi rifinitura" : "Avvia rifinitura"}</button>`
          : `<button class="row-primary is-secondary" data-refinement-detail-job="${job.id}">Apri record</button>`;
      return `<article class="ledger-row job-item ${acquisitionIncomplete || progress.started ? "is-running" : "is-not-started"}" data-record-id="${job.id}"><span class="ledger-mark${help ? " has-tooltip" : ""}"${help ? ` tabindex="0" data-tooltip="${esc(help)}"` : ""}>${acquisitionIncomplete || progress.started ? "!" : ""}</span>${streetPreview(job.street ?? place)}<span class="ledger-place"><b>${esc(place)}</b>${completedWorkSeed ? '<span class="refinement-origin-badge">Lavorazione completata</span>' : ""}<small>${esc(fmtDate(job.saved_at ?? job.created_at))} · ${esc(settings)}</small>${renderCapabilities(job.acquisition, true)}</span><span class="ledger-figure">${fmtCount(acquisitionProgress?.total ?? progress.total)}</span><span class="ledger-figure">${fmtCount(job.total_people ?? 0)}</span><span class="ledger-state"><b>${esc(acquisitionState?.title ?? (completedWorkSeed && !acquisitionProgress ? "Pronta per la rifinitura" : progress.label))}</b>${acquisitionState ? `<small>${esc(acquisitionState.detail)}</small>` : ""}</span><span class="ledger-actions">${primaryAction}<details class="row-overflow"><summary aria-label="Altre azioni" title="Altre azioni">•••</summary><div><button class="text-button" data-refinement-detail-job="${job.id}">Apri dettagli</button><button class="text-button is-destructive" data-cancel-job="${job.id}">Elimina record</button></div></details></span></article>`;
    }).join("") : `<p class="empty-message">Nessuna rifinitura salvata. Le vie concluse in Lavorazioni compariranno automaticamente qui.</p>`;
    $("refinementCompletedList").innerHTML = completed.length ? completed.map((item) => {
      const job = item.job,
        place = [job.municipality, job.street, civicNumberFromJob(job)].filter(Boolean).join(" · ") || `Rifinitura ${job.id.slice(0, 8)}`,
        stats = completedSessionStats(item);
      return `<article class="ledger-row completed-session ${stats.skippedProperties ? "has-skipped" : ""}"><span class="ledger-mark">${stats.skippedProperties ? "!" : "✓"}</span><span class="ledger-place"><b>${esc(place)}</b><small>${esc(fmtDate(job.completed_at ?? job.updated_at))} · ${esc(riassuntoAcquisizione(job.acquisition))}</small></span><span class="ledger-figure">${fmtCount(stats.completedProperties)}</span><span class="ledger-figure">${fmtCount(item.peopleCount ?? item.people?.length ?? 0)}</span><span class="ledger-state">${stats.skippedProperties ? `${fmtCount(stats.skippedProperties)} saltati` : "Conclusa senza salti"}</span><span class="ledger-actions"><button class="text-button" data-refinement-detail-job="${job.id}">Apri sessione</button></span></article>`;
    }).join("") : `<p class="empty-message">Le rifiniture concluse compariranno qui, separate dagli import.</p>`;
  }
  $("refinementDiagnosticCount").textContent = diagnostics.length;
  const diagnosticKey = diagnostics.map((item) => `${item.at}:${item.jobId ?? ""}`).join("|");
  if (diagnosticKey !== refinementDiagnosticsRenderKey) {
    refinementDiagnosticsRenderKey = diagnosticKey;
    $("refinementDiagnosticList").innerHTML = diagnostics.length ? diagnostics.map((item) => {
      const action = item.details?.action ?? item.details?.operationLabel ?? "Passaggio non identificato",
        property = item.details?.propertyAddress ?? item.details?.cadastralKey;
      return `<article class="diagnostic-error-item"><header><div><b>${esc(item.message)}</b><small>${fmtDate(item.at)} · ${esc(item.status)}</small></div><span>${esc(item.jobId?.slice(0, 8) ?? "—")}</span></header><p><b>Passaggio:</b> ${esc(action)}${property ? ` · <b>Immobile:</b> ${esc(property)}` : ""}</p><details><summary>Dettagli tecnici</summary><pre>${esc(JSON.stringify(item.details ?? {}, null, 2))}</pre></details></article>`;
    }).join("") : `<p class="empty-message">Nessuna anomalia di rifinitura rilevata.</p>`;
  }
  const activity = state.activity ?? [];
  $("refinementActivityList").innerHTML = activity.length
    ? activity.slice(0, MAX_RIGHE_DIARIO).map(rigaDiario).join("")
    : `<p class="empty-message">Le operazioni della rifinitura compariranno qui.</p>`;
}

function renderRefinement() {
  const state = appState?.refinement ?? { active: false, phase: "idle", street: null, lastError: null };
  const running = Boolean(state.active),
    completion = state.operationCompletion,
    checkpoint = state.checkpoint,
    resumable = Boolean(!running && checkpoint && ["paused", "failed", "running"].includes(checkpoint.status));
  const phase = state.phase === "sister" ? "Lettura SISTER" : state.phase === "cloud" ? "Verifica Cloud" : "Pronto";
  $("refinementBadge").className = `status-pill ${running ? "is-running" : state.lastError ? "is-error" : completion ? "is-complete" : "is-idle"}`;
  $("refinementBadge").innerHTML = `<span></span>${running ? phase : state.lastError ? "Serve attenzione" : completion ? "Completata" : "Pronto"}`;
  if (resumable) {
    $("refinementSisterStreet").value = checkpoint.requestedStreet ?? "";
    $("refinementCloudStreet").value = checkpoint.runSettings?.refinementCloudStreet
      ?? checkpoint.runSettings?.refinementSecondaryStreet
      ?? checkpoint.requestedStreet
      ?? "";
  }
  $("refinementSisterStreet").disabled = running || resumable;
  $("refinementCloudStreet").disabled = running || resumable;
  $("refinementStart").disabled = running || Boolean(appState?.configError) || Boolean(appState?.cloudError);
  $("refinementStart").textContent = resumable ? "Riprendi rifinitura" : "Avvia rifinitura";
  $("refinementStop").classList.toggle("is-hidden", !running);
  $("refinementError").classList.toggle("is-hidden", !state.lastError);
  $("refinementError").textContent = state.lastError ?? "";
  const progress = state.progress;
  $("refinementProgress").classList.toggle("is-hidden", !running || !progress);
  if (running && progress) {
    const total = Math.max(1, Number(progress.total ?? 1));
    const current = Math.max(0, Number(progress.current ?? progress.index ?? 0));
    $("refinementProgress").querySelector("span").style.width = `${Math.min(100, Math.round(current / total * 100))}%`;
    $("refinementStatus").textContent = progress.message
      ?? (state.phase === "sister" ? `Acquisizione SISTER · ${current}/${total}` : `Rifinitura Cloud · ${current}/${total}`);
  } else {
    $("refinementStatus").textContent = resumable
      ? `Ripresa pronta dalla variante ${fmtCount((checkpoint.currentVariantIndex ?? 0) + 1)} di ${fmtCount(checkpoint.variants?.length ?? 0)}. Le impostazioni restano quelle della partenza.`
      : state.lastError
      ? "La lavorazione resta conservata: puoi riprenderla senza creare immobili mancanti."
      : completion?.summary
      ? completion.summary
      : "Gli immobili assenti o con catasto ambiguo vengono segnalati e non creati.";
  }
  renderRefinementArchive();
}

function renderOperationalFlow() {
  const acquisitionActive = Boolean(appState?.streetRun?.active || appState?.networkRun?.active),
    importStages = new Set([
      "properties_processed", "person_searched", "person_created_or_updated", "person_merge_reviewed",
      "property_searched", "property_created_or_updated", "activity_created", "contacts_matched", "owners_linked",
      "verified", "completed",
    ]),
    current = appState?.active
      ? (appState.currentStep === "acquisition_reviewed"
          ? "review"
          : importStages.has(appState.currentStep) ? "import" : "acquire")
      : acquisitionActive
        ? "acquire"
        : (appState?.jobs?.length ? "review" : "prepare"),
    order = ["prepare", "acquire", "review", "import"],
    currentIndex = order.indexOf(current);
  for (const item of document.querySelectorAll("[data-worker-flow]")) {
    const index = order.indexOf(item.dataset.workerFlow);
    item.classList.toggle("is-current", index === currentIndex);
    item.classList.toggle("is-complete", index < currentIndex);
    if (index === currentIndex) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
  }
}

function renderRunRulesSummary() {
  const activity = {
    direct_contact: "attività autocompilata",
    plain: "attività generica",
    killer: "attività killer",
    none: "nessuna attività",
  }[appState?.preferences?.propertyActivityMode] ?? "attività autocompilata";
  $("runRulesSummary").textContent = [
    appState?.preferences?.keepAcquisition !== false ? "conserva prima di importare" : "import immediato",
    appState?.preferences?.importCoOwners !== false ? "tutti i comproprietari" : "solo quota maggiore",
    appState?.preferences?.expandAllOwners === true ? "sviluppo proprietari" : null,
    appState?.preferences?.parallelCrmWindows === true ? "due finestre" : "una finestra",
    activity,
  ].filter(Boolean).join(" · ");
}

function render() {
  if (!appState) return;
  selectedMode = appState.preferences?.mode ?? selectedMode;
  const job = currentJob(),
    completed =
      job?.status === "completed" || appState.currentStep === "completed";
  document
    .querySelectorAll("[data-mode]")
    .forEach((b) =>
      b.classList.toggle("is-selected", b.dataset.mode === selectedMode),
    );
  $("modeHelp").textContent =
    selectedMode === "automatic"
      ? "Procede da solo e si ferma solo quando non può scegliere in sicurezza."
      : "Ti chiede conferma prima dei salvataggi.";
  $("dryRunToggle").checked = appState.preferences?.keepAcquisition !== false;
  $("coOwnersToggle").checked = appState.preferences?.importCoOwners !== false;
  $("expandAllOwnersToggle").checked = appState.preferences?.expandAllOwners === true;
  $("expandAllOwnersToggle").disabled = Boolean(appState.streetRun?.active);
  $("parallelCloudToggle").checked = appState.preferences?.parallelCrmWindows === true;
  $("parallelCloudToggle").disabled = Boolean(appState.active && appState.currentStep === "properties_processed");
  $("versionLabel").textContent = `v${appState.version}`;
  renderOperationalFlow();
  renderRunRulesSummary();
  $("excelPath").textContent =
    appState.config?.contactsExcelPath ??
    appState.preferences?.contactsExcelPath ??
    "Nessun file selezionato";
  $("screenshotPath").textContent =
    appState.config?.screenshotDirectory ?? "Gestito automaticamente";
  $("operationLogPath").textContent =
    appState.config?.operationLogPath ?? "Gestito automaticamente";
  $("keepAliveStatus").textContent =
    appState.sisterKeepAlive?.statusLabel === "active"
      ? `Attivo · ultimo controllo ${fmtTime(appState.sisterKeepAlive.checkedAt)}`
      : (appState.sisterKeepAlive?.message ?? "In attesa");
  $("configurationStatus").textContent = appState.configError
    ? "Da completare"
    : (appState.config?.configurationSource ?? "Pronta");
  $("configurationStatus").className =
    `status-pill ${appState.configError ? "is-error" : "is-complete"}`;
  $("startButton").disabled =
    appState.active ||
    Boolean(appState.streetRun?.active) ||
    Boolean(appState.configError) ||
    Boolean(appState.cloudError) ||
    Boolean(appState.lastError && appState.activeJobId && !completed);
  /* La fase decide cosa merita spazio: fermi si vede come partire, in
   * lavorazione si vede il lavoro. Il resto lo fa il foglio di stile. */
  const workOperationActive = Boolean(
    appState.active || appState.streetRun?.active || appState.networkRun?.active ||
    appState.stoppingAll,
  );
  const anyOperationActive = Boolean(
    appState.workerV2Active ||
    workOperationActive || appState.refinement?.active || appState.requestArchive?.active ||
    appState.mandateArchive?.active || appState.portoni?.active,
  );
  if (anyOperationActive && !workOperationActive) $("startButton").disabled = true;
  document.body.dataset.fase =
    workOperationActive
      ? "lavora"
      : appState.operationCompletion || completed
        ? "finita"
        : appState.lastError
          ? "attenzione"
          : "pronto";
  document.body.dataset.via =
    appState.streetRun?.active || appState.networkRun?.active ? "attiva" : "no";
  /* Il titolo della pagina dice in che momento sei: chiedere «cosa vuoi fare?»
   * mentre il programma sta già lavorando è la domanda sbagliata. */
  const intestazioni = {
    pronto: ["Cosa vuoi fare?", "Ti guiderò un passaggio alla volta. Se qualcosa non va, troverai qui la soluzione."],
    lavora: ["Sto lavorando", "Non serve che tu faccia niente: se avrò bisogno di te, te lo chiedo qui."],
    finita: ["Fatto", "L'import è andato a buon fine. Trovi tutto in Cronologia, oppure puoi iniziarne un altro."],
    attenzione: ["Serve una tua mano", "Mi sono fermato per non fare danni. Qui sotto c'è cosa è successo e come si riparte."],
  };
  const [titolo, sottotitolo] = intestazioni[document.body.dataset.fase] ?? intestazioni.pronto;
  $("workspaceTitle").textContent = titolo;
  $("workspaceSubtitle").textContent = sottotitolo;
  $("runBadge").className =
    `status-pill ${workOperationActive ? "is-running" : appState.operationCompletion || completed ? "is-complete" : appState.lastError ? "is-error" : "is-idle"}`;
  $("runBadge").innerHTML =
    `<span></span>${workOperationActive ? "In lavorazione" : appState.operationCompletion || completed ? "Completata" : appState.lastError ? "Serve attenzione" : "Pronto"}`;
  $("operationTitle").textContent = appState.active
    ? guide(appState.currentStep).label
    : appState.operationCompletion
      ? appState.operationCompletion.title
      : completed
      ? "Import completato"
      : "Percorso completo";
  if (Array.isArray(appState.connections?.checks)) checks = appState.connections.checks;
  $("lastCheckLabel").textContent = appState.connections?.checking
    ? "Aggiornamento…"
    : appState.connections?.checkedAt
      ? `Aggiornato alle ${fmtTime(appState.connections.checkedAt)}`
      : "Controllo automatico in attesa";
  renderChecks();
  renderSteps();
  renderActivityMode();
  renderAction();
  renderJobs();
  renderCompletedImports();
  renderRequestArchive();
  renderMandateArchive();
  renderLastRun();
  renderActivity();
  renderDiagnosticErrors();
  renderStreetRun();
  renderStreetRegistry();
  renderNetworkRun();
  renderRefinement();
  renderPortoni();
  renderWorkspaceInspector();
  renderFiltriRete();
  renderReview();
  renderSoftwareUpdate();
  renderStopAll();
  renderCommandMonitor();
  renderRetryMonitor();
  renderRunControls();
  renderOperationQueue();
  renderRunAlerts();
  lockSecondaryPageActions(anyOperationActive);
}
async function runChecks() {
  const button = $("checkButton");
  if (button) button.disabled = true;
  $("lastCheckLabel").textContent = "Sto controllando…";
  try {
    checks = await window.propertyWorker.runChecks();
    const ok = checks.every((x) => x.ok);
    $("lastCheckLabel").textContent = ok
      ? "Tutto pronto"
      : "Controlla gli elementi rossi";
    renderChecks();
    toast(
      ok ? "Tutto pronto per partire" : "Ci sono collegamenti da sistemare",
    );
    return checks;
  } finally {
    if (button) button.disabled = false;
  }
}
function openCancel(jobId) {
  if (!jobId) return;
  pendingCancelJobId = jobId;
  cancelInFlight = false;
  const d = $("cancelProcessDialog");
  d.querySelectorAll("button").forEach((b) => (b.disabled = false));
  d.showModal();
}

document.addEventListener("click", async (event) => {
  const recordRow = event.target.closest("[data-record-id]");
  if (recordRow && !event.target.closest("button, summary, a, input, select, textarea")) {
    selectedInspectorJobId = recordRow.dataset.recordId;
    document.body.classList.remove("inspector-closed");
    document.querySelectorAll("[data-record-id]").forEach((row) => row.classList.toggle("is-selected", row.dataset.recordId === selectedInspectorJobId));
    renderWorkspaceInspector();
    return;
  }
  const target = event.target.closest("button");
  if (!target || (target.form && target.type === "submit")) return;
  event.preventDefault();

  if (target.id === "agencyOpenChrome") {
    target.disabled = true;
    $('agencyChromeStatus').textContent = "Apertura del Chrome di lavoro…";
    try {
      await window.propertyWorker.openChrome();
      $('agencyChromeStatus').textContent = "Chrome di lavoro pronto.";
    } catch {
      $('agencyChromeStatus').textContent = "Impossibile aprire il Chrome di lavoro.";
    } finally {
      target.disabled = false;
    }
    return;
  }
  if (target.id === "agencyStop") {
    $('agencyProgress').textContent = "Interruzione in corso…";
    await window.propertyWorker.stopAgencyBrowse();
    return;
  }
  if (target.id === "openTabsAcquire") {
    if (agencyReadRunning || openTabsRunning) return;
    paintOpenTabs({running:true,results:[],message:"Collegamento al Chrome di lavoro…"});
    try { paintOpenTabs(await window.propertyWorker.acquireOpenTabs()); }
    catch { paintOpenTabs({running:false,results:[],message:"Impossibile avviare l’acquisizione."}); }
    return;
  }
  if (target.id === "openTabsStop") {
    $('openTabsProgress').textContent = "Interruzione in corso…";
    await window.propertyWorker.stopOpenTabs();
    return;
  }
  if (target.dataset.portalOpen) {
    const portal = desktopSources.find(source => source.id === target.dataset.portalOpen);
    target.disabled = true;
    try {
      await window.propertyWorker.browseAgency(target.dataset.portalOpen);
      $('portalFeedback').textContent = `${portal?.label ?? "Portale"} aperto nel Chrome di lavoro.`;
    } catch {
      $('portalFeedback').textContent = "Impossibile aprire il portale nel Chrome di lavoro.";
    } finally { target.disabled = false; }
    return;
  }
  if (target.dataset.agencyBrowse) {
    if (agencyReadRunning || openTabsRunning) return;
    const source = target.dataset.agencyBrowse;
    paintAgencyRead({source,phase:"catalog",message:"Collegamento al Chrome di lavoro…"});
    try { paintAgencyRead(await window.propertyWorker.browseAgency(source)); }
    catch { paintAgencyRead({source,phase:"partial",message:"Impossibile avviare la visita."}); }
    return;
  }

  if (target.id === "themeToggle") {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("property-worker-theme", next);
    renderThemeToggle();
    return;
  }
  if (target.id === "inspectorClose") {
    document.body.classList.add("inspector-closed");
    return;
  }
  if (target.dataset.jobDetail === "close") {
    jobDetailJobId = null;
    jobDetailLoaded = null;
    jobDetailEditing = false;
    $("jobDetailDialog").close();
    return;
  }

  /* I bottoni dei filtri non sono comandi: non chiedono niente al processo
   * principale, quindi non passano dal monitor delle operazioni. */
  if (target.dataset.netChip) {
    apriFiltroRete(target.dataset.netChip);
    return;
  }
  if (target.dataset.netClear) {
    svuotaFiltroRete(target.dataset.netClear);
    renderFiltriRete();
    return;
  }
  if (target.dataset.netInfo) {
    const spiegazione = document.querySelector(`[data-net-explain="${target.dataset.netInfo}"]`);
    if (spiegazione) {
      spiegazione.hidden = !spiegazione.hidden;
      target.setAttribute("aria-expanded", String(!spiegazione.hidden));
      adeguaAltezzaCarosello();
    }
    return;
  }

  const command = commandIdentity(target);
  try {
    await executeButtonCommand(target, command, async () => {
      if (target.id === "jobDetailEdit") {
        if (!jobDetailJobId || !jobDetailLoaded) throw new Error("Dettaglio della lavorazione non disponibile");
        if (!jobDetailEditing) {
          jobDetailEditing = true;
          $("jobDetailContent").innerHTML = jobDetailEditMarkup(jobDetailLoaded);
          target.textContent = "Salva modifiche";
          $("jobDetailFooterNote").textContent = "Controlla i campi modificati prima di salvare. Nessun dato Cloud viene scritto in questa fase.";
          $("jobDetailPrimary").classList.add("is-hidden");
          $("jobDetailRetry").classList.add("is-hidden");
          return true;
        }
        const form = $("jobDetailEditForm");
        await window.propertyWorker.saveManualCorrections(correctionsPayload(form, jobDetailJobId));
        const currentJobId = jobDetailJobId;
        const refinement = jobDetailRefinement;
        target.textContent = "Modifica dati";
        toast("Correzioni salvate nel record");
        await openJobDetailDialog(currentJobId, refinement);
        return true;
      }
      if (target.dataset.skipSisterRecord && target.dataset.jobId) {
        await window.propertyWorker.skipAcquisitionRecord({
          jobId: target.dataset.jobId,
          recordKey: target.dataset.skipSisterRecord,
        });
        toast("Riga SISTER esclusa. Gli altri immobili restano pronti.");
        await openJobDetailDialog(target.dataset.jobId, jobDetailRefinement);
        return true;
      }
      if (target.dataset.portoniOpen) {
        selectedPortoniId = target.dataset.portoniOpen;
        portoniRenderKey = null;
        renderPortoni();
        $("portoniEditor")?.scrollIntoView({ behavior: "smooth", block: "start" });
        return true;
      }
      if (target.dataset.portoniResume) {
        const sheet = (appState?.portoni?.sheets ?? []).find((entry) => entry.id === target.dataset.portoniResume);
        if (!sheet) throw new Error("Scheda Portoni da riprendere non trovata");
        return window.propertyWorker.startPortoni({ street: sheet.street, resumeSheetId: sheet.id });
      }
      if (target.id === "refinementStart") {
        const checkpoint = appState?.refinement?.checkpoint,
          resume = Boolean(checkpoint && ["paused", "failed", "running"].includes(checkpoint.status));
        return window.propertyWorker.startRefinement({
          sisterStreet: resume ? checkpoint.requestedStreet : $("refinementSisterStreet").value,
          cloudStreet: resume
            ? checkpoint.runSettings?.refinementCloudStreet ?? checkpoint.runSettings?.refinementSecondaryStreet ?? checkpoint.requestedStreet
            : $("refinementCloudStreet").value,
          resume,
        });
      }
      if (target.id === "refinementStop") {
        return appState?.refinement?.phase === "sister"
          ? window.propertyWorker.cancelStreetRun()
          : window.propertyWorker.pauseJob();
      }
      if (target.id === "refinementCompletedLoadMore") return window.propertyWorker.loadMoreCompleted();
      if (target.dataset.portoniFile) return window.propertyWorker.revealFile(target.dataset.portoniFile);
      if (target.id === "portoniStart") return window.propertyWorker.startPortoni({
        street: $("portoniStreet").value,
        filters: {
          residentialOnly: $("portoniResidentialOnly").checked,
          floorMode: $("portoniFloorMode").value,
          floorValue: nullableNumber($("portoniFloorValue").value),
          minCivicNumber: nullableNumber($("portoniMinCivic").value),
          maxCivicNumber: nullableNumber($("portoniMaxCivic").value),
        },
      });
      if (target.id === "portoniBlank") return window.propertyWorker.createBlankPortoni({ street: $("portoniStreet").value });
      if (target.id === "portoniCancel") return window.propertyWorker.cancelPortoni();
      if (target.id === "portoniToggle") {
        const collapsed = $("portoniEditor").classList.toggle("is-collapsed");
        target.setAttribute("aria-expanded", String(!collapsed));
        target.setAttribute("aria-label", collapsed ? "Espandi tabella" : "Comprimi tabella");
        return true;
      }
      if (target.id === "portoniSave" || target.id === "portoniGenerate") {
        const sheet = portoniSheet();
        if (!sheet) throw new Error("Nessuna scheda Portoni selezionata");
        const payload = { id: sheet.id, rows: portoniRowsFromEditor() };
        if (target.id === "portoniSave") return window.propertyWorker.savePortoni(payload);
        const pdfPath = await window.propertyWorker.generatePortoni(payload);
        await window.propertyWorker.revealFile(pdfPath);
        return pdfPath;
      }
      if (target.id === "stopAllButton") {
        if (
          !window.confirm(
            "Fermare tutte le operazioni? Le lavorazioni in corso verranno arrestate in sicurezza e potrai avviarne subito di nuove.",
          )
        )
          return COMMAND_CANCELLED;
        return window.propertyWorker.stopAll();
      }
      if (target.id === "stopAfterNextImportButton")
        return window.propertyWorker.setStopAfterNextImport(
          !appState?.stopAfterNextImport,
        );
      if (target.id === "softwareUpdateCancel")
        return window.propertyWorker.cancelUpdateDownload();
      if (target.dataset.updateAction === "check")
        return window.propertyWorker.checkUpdate();
      if (target.dataset.updateAction === "download")
        return window.propertyWorker.downloadUpdate();
      if (target.dataset.updateAction === "install")
        return window.propertyWorker.installUpdate();
      if (target.dataset.runSlideTarget) {
        setRunSlide(target.dataset.runSlideTarget);
        return true;
      }
      if (target.dataset.carouselDirection) {
        moveRunSlide(target.dataset.carouselDirection);
        return true;
      }
      if (target.dataset.scroll) {
        markActiveNav(target.dataset.scroll);
        goTo(target.dataset.scroll);
        return true;
      }
      if (target.id === 'workerV2Retry') return updateWorkerV2Viewport();
      if (target.dataset.action === "toggle-checks") {
        const grid = $("checksGrid");
        const aperto = grid.classList.toggle("is-hidden");
        target.setAttribute("aria-expanded", String(!aperto));
        target.textContent = aperto ? "Dettagli" : "Nascondi dettagli";
        return;
      }
      if (target.dataset.activityMode) {
        renderActivityModeOptimistic(target.dataset.activityMode);
        const saved = await window.propertyWorker.savePreferences({ propertyActivityMode: target.dataset.activityMode });
        if (saved?.propertyActivityMode && ACTIVITY_MODE_HELP[saved.propertyActivityMode]) {
          if (appState?.preferences) appState.preferences.propertyActivityMode = saved.propertyActivityMode;
          renderActivityMode();
        }
        toast(appState?.active ? "Modalità salvata: vale dal prossimo immobile" : "Modalità attività salvata");
        return saved;
      }
      if (target.dataset.mode) {
        selectedMode = target.dataset.mode;
        return window.propertyWorker.savePreferences({ mode: selectedMode });
      }
      if (target.id === "checkButton" || target.dataset.action === "checks")
        return runChecks();
      if (target.id === "chromeButton") {
        const result = await window.propertyWorker.openChrome();
        toast("Chrome di lavoro aperto");
        return result;
      }
      if (target.id === "chooseExcelButton") {
        const path = await window.propertyWorker.chooseExcel();
        if (path) toast("File Excel aggiornato");
        return path ?? COMMAND_CANCELLED;
      }
      if (target.id === "openOperationLogButton") {
        const filePath = appState?.config?.operationLogPath;
        if (!filePath)
          throw new Error("Percorso del registro operativo non disponibile");
        return window.propertyWorker.revealFile(filePath);
      }
      if (target.id === "importV2DiagnosticsButton") {
        const result = await window.propertyWorker.runImportV2Diagnostics();
        toast(`Diagnostica completata: ${result.snapshots} viste analizzate`);
        await window.propertyWorker.revealFile(result.path);
        return result;
      }
      if (target.id === "startButton")
        return window.propertyWorker.startJob({
          mode: selectedMode,
          dryRun: $("dryRunToggle").checked,
        });
      if (target.id === "streetRunStart") {
        const checkpoint = appState?.streetRun?.checkpoint,
          resume = Boolean(checkpoint && ["paused", "failed", "running"].includes(checkpoint.status)),
          street = resume ? checkpoint.requestedStreet : $("streetRunInput").value.trim(),
          dryRun = resume ? (checkpoint.runSettings?.keepAcquisition ?? checkpoint.mode !== "live") : $("dryRunToggle").checked;
        if (!street) throw new Error("Inserisci la via esatta");
        if (
          !dryRun &&
          !window.confirm(
            "La run reale interrogherà tutte le varianti esatte, applicando a ciascuna gli eventuali limiti civici; per ogni riga ricontrollerà il primo civico da Indirizzo e, al termine, importerà automaticamente immobili, proprietari e attività nel gestionale. Continuare?",
          )
        )
          return COMMAND_CANCELLED;
        return window.propertyWorker.startStreetRun({
          street,
          importStreet: resume ? checkpoint.runSettings?.importStreet ?? "" : $("streetImportName").value.trim(),
          resume,
          dryRun,
          filters: {
            residentialOnly: $("streetResidentialOnly").checked,
            floorMode: $("streetFloorMode").value,
            floorValue: nullableNumber($("streetFloorValue").value),
            minCivicNumber: nullableNumber($("streetMinCivic").value),
            maxCivicNumber: nullableNumber($("streetMaxCivic").value),
          },
        });
      }
      if (target.id === "streetRegistryRefresh")
        return window.propertyWorker.refreshStreetRegistry();
      if (target.id === "streetRegistryStart") {
        const prossima = appState?.streetRegistry?.queue?.[0];
        if (!prossima) throw new Error("Nessuna via in attesa nel registro");
        /* Il registro lavora solo run reali: la conferma dice cosa sta per
         * succedere davvero, compreso l'import automatico finale. */
        if (!window.confirm(
          `Il registro assegnerà ${prossima.canonical_name} a questo Worker e avvierà la run reale: `
          + "tutte le varianti esatte con gli eventuali limiti civici applicati a ciascuna, con import automatico nel gestionale al termine. Continuare?",
        )) return COMMAND_CANCELLED;
        return window.propertyWorker.startRegistryStreetRun({
          filters: {
            residentialOnly: $("streetResidentialOnly").checked,
            floorMode: $("streetFloorMode").value,
            floorValue: nullableNumber($("streetFloorValue").value),
            minCivicNumber: nullableNumber($("streetMinCivic").value),
            maxCivicNumber: nullableNumber($("streetMaxCivic").value),
          },
        });
      }
      if (target.id === "streetRunCancel")
        return window.propertyWorker.cancelStreetRun();
      if (target.id === "networkRegistryRefresh")
        return window.propertyWorker.refreshStreetRegistry({ zoneId: $("networkRegistryZone").value || null });
      if (target.id === "networkRegistryStart") {
        const claim = appState?.streetRegistry?.claim,
          next = claim ?? appState?.streetRegistry?.queue?.[0];
        if (!next) throw new Error("Nessuna via disponibile nel registro");
        if (!window.confirm(
          `${claim ? "Riprendere" : "Avviare"} Rete proprietari da ${next.canonical_name}? `
          + "Il Worker continuerà con le vie successive, dal centro verso l’esterno, e importerà ogni via nel CRM prima di passare alla prossima.",
        )) return COMMAND_CANCELLED;
        return window.propertyWorker.startNetworkRun({
          zoneId: $("networkRegistryZone").value || null,
          filters: {
            residentialOnly: $("networkStreetResidentialOnly").checked,
            floorMode: $("networkStreetFloorMode").value,
            floorValue: nullableNumber($("networkStreetFloorValue").value),
            minCivicNumber: nullableNumber($("networkStreetMinCivic").value),
            maxCivicNumber: nullableNumber($("networkStreetMaxCivic").value),
          },
        });
      }
      if (target.id === "networkRegistryPause")
        return window.propertyWorker.cancelNetworkRun();
      if (target.id === "networkFilterReset") {
        for (const gruppo of Object.keys(FILTRI_RETE)) svuotaFiltroRete(gruppo);
        renderFiltriRete();
        return true;
      }
      if (target.id === "networkRunStart") {
        const keepAcquisition = $("dryRunToggle").checked;
        if (
          !keepAcquisition &&
          !window.confirm(
            "La rete attraverserà nominativi, immobili e comproprietari fino all'obiettivo. Al termine importerà automaticamente solo gli immobili nuovi o verificati con identità completa; le schede già esistenti resteranno in sola lettura. Continuare?",
          )
        )
          return COMMAND_CANCELLED;
        return window.propertyWorker.startNetworkRun({
          resume: false,
          settings: {
            targetProperties: numeroOMancante($("networkTargetProperties").value),
            maxDepth: numeroOMancante($("networkMaxDepth").value),
            maxPeople: numeroOMancante($("networkMaxPeople").value),
            seedCount: numeroOMancante($("networkSeedCount").value),
            minSharePercentage: numeroOMancante($("networkMinShare").value),
            existingPropertyPolicy: $("networkIncludeExisting").checked ? "include_existing" : "new_only",
            residentialOnly: $("networkResidentialOnly").checked,
            floorMode: $("networkFloorMode").value,
            floorValue: nullableNumber($("networkFloorValue").value),
            minOwnerAge: nullableNumber($("networkMinOwnerAge").value),
            maxOwnerAge: nullableNumber($("networkMaxOwnerAge").value),
            minOwnerCount: nullableNumber($("networkMinOwnerCount").value),
            maxOwnerCount: nullableNumber($("networkMaxOwnerCount").value),
            minCivicNumber: nullableNumber($("networkMinCivic").value),
            maxCivicNumber: nullableNumber($("networkMaxCivic").value),
          },
        });
      }
      if (target.id === "networkRunCancel")
        return window.propertyWorker.cancelNetworkRun();
      if (target.id === "streetRunAbandon") {
        const activeStreetRun = Boolean(appState?.streetRun?.active);
        if (
          !window.confirm(
            activeStreetRun
              ? "Interrompere questa run via? L’operazione corrente verrà chiusa in sicurezza e potrai avviare subito una nuova acquisizione."
              : "Preparare una nuova acquisizione? La run in pausa resta nel Registro operativo e potrai riprenderla dal suo record.",
          )
        )
          return COMMAND_CANCELLED;
        return window.propertyWorker.abandonStreetRun();
      }
      if (target.id === "requestArchiveStart")
        return window.propertyWorker.startRequestArchiveImport(
          target.dataset.resumeRun || undefined,
        );
      if (target.id === "requestArchiveCancel")
        return window.propertyWorker.cancelRequestArchiveImport();
      if (target.id === "requestArchiveNew")
        return window.propertyWorker.startRequestArchiveImport();
      if (target.id === "mandateArchiveStart")
        return window.propertyWorker.startMandateArchiveImport(
          target.dataset.resumeRun || undefined,
        );
      if (target.id === "mandateArchiveCancel")
        return window.propertyWorker.cancelMandateArchiveImport();
      if (target.id === "mandateArchiveNew")
        return window.propertyWorker.startMandateArchiveImport();
      if (target.dataset.action === "toggle-auto-retry") {
        const enabling = appState.autoRetryEnabled === false,
          result = await window.propertyWorker.setAutoRetryEnabled(enabling);
        toast(
          enabling
            ? "Riprova automatico riattivato"
            : "Riprova automatico fermato",
        );
        return result;
      }
      if (target.dataset.action === "pause-street-run")
        return window.propertyWorker.cancelStreetRun();
      if (target.dataset.action === "pause-network-run")
        return window.propertyWorker.cancelNetworkRun();
      if (target.dataset.action === "cancel-request-sync")
        return window.propertyWorker.cancelRequestArchiveImport();
      if (target.dataset.action === "cancel-mandate-sync")
        return window.propertyWorker.cancelMandateArchiveImport();
      if (target.dataset.action === "pause")
        return window.propertyWorker.pauseJob();
      if (target.dataset.action === "reanalyze-current" && appState.activeJobId && target.dataset.propertyId) {
        if (!window.confirm("Rianalizzare l'immobile corrente? Controllerò nuovamente nominativi, immobile, attività e comproprietari, senza duplicare ciò che esiste già.")) return COMMAND_CANCELLED;
        return window.propertyWorker.reanalyzeProperty({
          jobId: appState.activeJobId,
          propertyId: target.dataset.propertyId,
        });
      }
      if (target.dataset.skipProperty && target.dataset.jobId) {
        const result = await window.propertyWorker.skipProperty({
          jobId: target.dataset.jobId,
          propertyId: target.dataset.skipProperty,
        });
        toast(
          result?.pending
            ? "Skip richiesto: concludo in sicurezza il passaggio corrente"
            : "Immobile saltato: continuo con il successivo",
        );
        return result;
      }
      if (target.id === "completedImportsLoadMore")
        return window.propertyWorker.loadMoreCompleted();
      if (target.dataset.completedSession) {
        const detail = await window.propertyWorker.getJobDetails(
            target.dataset.completedSession,
          ),
          job = detail.job,
          place =
            [job.municipality, job.street, civicNumberFromJob(job)]
              .filter(Boolean)
              .join(" · ") || `Import ${job.id.slice(0, 8)}`,
          stats = completedSessionStats(detail),
          skipText = stats.skippedProperties
            ? ` · ${stats.skippedProperties} immobili e ${stats.skippedPeople} nominativi saltati`
            : "";
        $("completedImportDialogTitle").textContent = place;
        $("completedImportDialogMeta").textContent =
          `Concluso ${fmtDate(job.completed_at ?? job.updated_at)} · ${stats.completedProperties} immobili completati${skipText}`;
        $("completedImportDialogContent").innerHTML =
          completedPropertyCards(detail);
        $("completedImportDialog").showModal();
        return true;
      }
      if (target.dataset.action === "close-completed-session") {
        $("completedImportDialog").close();
        return true;
      }
      if (target.dataset.action === "resume-current" && appState.activeJobId)
        return window.propertyWorker.resumeJob(appState.activeJobId);
      if (target.dataset.resumeJob) {
        const parallelOverride = target.id === "jobDetailPrimary"
          ? jobDetailParallelCloud
          : null;
        if ($("jobDetailDialog")?.open) {
          jobDetailJobId = null;
          $("jobDetailDialog").close();
        }
        await openImportDialog(target.dataset.resumeJob, parallelOverride);
        return true;
      }
      if (target.dataset.resumeAcquisition) {
        if ($("jobDetailDialog")?.open) {
          jobDetailJobId = null;
          $("jobDetailDialog").close();
        }
        return window.propertyWorker.resumeAcquisition(target.dataset.resumeAcquisition);
      }
      if (target.dataset.importActivity) {
        if (importOptionsLocked) return true;
        importActivityMode = target.dataset.importActivity;
        markImportActivity();
        return true;
      }
      if (target.dataset.importDialog === "close") {
        $("importDialog").close();
        importJobId = null;
        return true;
      }
      if (target.dataset.importDialog === "confirm") {
        const jobId = importJobId;
        if (!jobId) return true;
        importCoOwners = $("importCoOwnersToggle").checked;
        importParallelCloud = $("importParallelCloudToggle").checked;
        $("importDialog").close();
        importJobId = null;
        return window.propertyWorker.resumeJob({
          jobId,
          activityMode: importActivityMode ?? undefined,
          importCoOwners,
          parallelCrmWindows: importParallelCloud,
        });
      }
      if (target.dataset.fixJob) return loadResolution(target.dataset.fixJob);
      if (target.dataset.action === "open-corrections" && appState.activeJobId)
        return loadResolution(appState.activeJobId);
      if (target.dataset.action === "close-corrections") {
        $("manualCorrectionPanel").classList.add("is-hidden");
        return true;
      }
      if (target.dataset.removeProperty) {
        pendingPropertyRemovalId = target.dataset.removeProperty;
        renderCorrections();
        target
          .closest(".manual-property-card")
          ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        return true;
      }
      if (target.hasAttribute("data-cancel-property-removal")) {
        pendingPropertyRemovalId = null;
        renderCorrections();
        return true;
      }
      if (
        target.dataset.confirmPropertyRemoval &&
        resolutionJobId &&
        !propertyRemovalInFlight
      ) {
        propertyRemovalInFlight = true;
        renderCorrections();
        try {
          await window.propertyWorker.removeJobProperty({
            jobId: resolutionJobId,
            propertyId: target.dataset.confirmPropertyRemoval,
          });
          pendingPropertyRemovalId = null;
          resolutionDetail =
            await window.propertyWorker.getJobDetails(resolutionJobId);
          toast("Immobile rimosso dalla lavorazione");
          return true;
        } finally {
          propertyRemovalInFlight = false;
          renderCorrections();
        }
      }
      if (target.dataset.action === "config") {
        goTo("settings");
        document.getElementById("advancedConfiguration").open = true;
        return true;
      }
      if (target.dataset.action === "open-review") {
        renderReview();
        return true;
      }
      if (target.dataset.reviewDecision && appState?.prompt) {
        $("acquisitionReviewDialog").close();
        return window.propertyWorker.answerPrompt({
          promptId: appState.prompt.id,
          decision: target.dataset.reviewDecision,
        });
      }
      if (target.dataset.prompt && appState?.prompt)
        return window.propertyWorker.answerPrompt({
          promptId: appState.prompt.id,
          decision:
            target.dataset.prompt === "confirm" &&
            ["acquisition", "manual"].includes(appState.prompt.kind)
              ? undefined
              : target.dataset.prompt,
        });
      if (target.dataset.mergeRun) {
        const sourceId = $("mergeRunSource")?.value;
        if (!sourceId) return false;
        await window.propertyWorker.mergeCompletedRuns({ targetId: target.dataset.mergeRun, sourceId });
        appState = await window.propertyWorker.getState();
        render();
        await openJobDetailDialog(target.dataset.mergeRun);
        return true;
      }
      if (target.dataset.detailJob || target.dataset.refinementDetailJob) {
        const refinementDetail = Boolean(target.dataset.refinementDetailJob);
        selectedInspectorJobId = target.dataset.refinementDetailJob ?? target.dataset.detailJob;
        renderWorkspaceInspector();
        await openJobDetailDialog(selectedInspectorJobId, refinementDetail);
        return true;
      }
      if (target.dataset.action === "close-detail") {
        $("detailPanel").classList.add("is-hidden");
        return true;
      }
      if (target.dataset.action === "close-refinement-detail") {
        $("refinementDetailPanel").classList.add("is-hidden");
        return true;
      }
      if (target.dataset.cancelJob) {
        openCancel(target.dataset.cancelJob);
        return true;
      }
      if (target.dataset.action === "cancel-current") {
        openCancel(appState.activeJobId);
        return true;
      }
      if (target.dataset.cancelDialog === "close" && !cancelInFlight) {
        $("cancelProcessDialog").close();
        return true;
      }
      if (target.dataset.cancelDialog === "confirm" && pendingCancelJobId) {
        cancelInFlight = true;
        $("cancelProcessDialog")
          .querySelectorAll("button")
          .forEach((b) => (b.disabled = true));
        try {
          await window.propertyWorker.cancelJob(pendingCancelJobId);
          pendingCancelJobId = null;
          $("cancelProcessDialog").close();
          toast("Lavorazione annullata");
          return true;
        } finally {
          cancelInFlight = false;
          $("cancelProcessDialog")
            .querySelectorAll("button")
            .forEach((b) => (b.disabled = false));
        }
      }
      throw new Error(
        `Il pulsante “${command.label}” non ha un comando collegato`,
      );
    });
  } catch {}
});

$("manualCorrectionForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]'),
    command = {
      action: "save-manual-corrections",
      label: "Salva correzioni manuali",
    };
  try {
    await executeButtonCommand(button, command, async () => {
      if (!resolutionDetail || !resolutionJobId)
        throw new Error("Nessuna lavorazione disponibile da correggere");
      const properties = [
        ...event.currentTarget.querySelectorAll("[data-property-id]"),
      ].map((section) => ({
        id: section.dataset.propertyId,
        sheet: section.querySelector('[name="sheet"]').value,
        parcel: section.querySelector('[name="parcel"]').value,
        subaltern: section.querySelector('[name="subaltern"]').value,
        category: section.querySelector('[name="category"]').value,
        address: section.querySelector('[name="address"]').value || null,
        class: section.querySelector('[name="class"]').value || null,
        consistency:
          section.querySelector('[name="consistency"]').value || null,
        cadastralIncome: nullableNumber(
          section.querySelector('[name="cadastralIncome"]').value,
        ),
      }));
      const people = [
        ...event.currentTarget.querySelectorAll("[data-person-id]"),
      ].map((section) => ({
        id: section.dataset.personId,
        ownershipId: section.dataset.ownershipId,
        fullName: section.querySelector('[name="fullName"]').value,
        taxCode: section.querySelector('[name="taxCode"]').value || null,
        birthPlace: section.querySelector('[name="birthPlace"]').value || null,
        birthProvince:
          section.querySelector('[name="birthProvince"]').value || null,
        birthDate: section.querySelector('[name="birthDate"]').value || null,
        shareOriginal: section.querySelector('[name="shareOriginal"]').value,
        sharePercentage: nullableNumber(
          section.querySelector('[name="sharePercentage"]').value,
        ),
      }));
      await window.propertyWorker.saveManualCorrections({
        jobId: resolutionJobId,
        properties,
        people,
      });
      $("manualCorrectionPanel").classList.add("is-hidden");
      toast("Correzioni salvate. Ora puoi riprendere il lavoro.");
      return true;
    });
  } catch {}
});
document.addEventListener("change", (event) => {
  if (event.target?.id === "jobDetailParallelToggle") {
    jobDetailParallelCloud = event.target.checked;
  }
});
$("configurationForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  /* currentTarget viene azzerato dal browser appena l'handler cede il
   * controllo a una Promise. Conserviamo il form prima del primo await. */
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]'),
    command = { action: "save-configuration", label: "Salva configurazione" };
  try {
    await executeButtonCommand(button, command, async () => {
      const data = new FormData(form);
      await window.propertyWorker.saveInternalConfiguration(
        Object.fromEntries(data),
      );
      form.querySelector('[name="serviceRoleKey"]').value = "";
      toast("Configurazione salvata e protetta");
      return true;
    });
  } catch {}
});
/* La modalita di prova e una regola della run, non della tipologia: si salva
 * nelle preferenze e vale per quella che lanci. */
$("dryRunToggle").addEventListener("change", async (event) => {
  const toggle = event.currentTarget;
  renderStreetRun();
  try {
    await window.propertyWorker.savePreferences({ keepAcquisition: toggle.checked });
  } catch (error) {
    toggle.checked = !toggle.checked;
    renderStreetRun();
    toast(error?.message ?? String(error));
  }
});
$("coOwnersToggle").addEventListener("change", async (event) => {
  const toggle = event.currentTarget;
  try {
    await window.propertyWorker.savePreferences({ importCoOwners: toggle.checked });
    toast(
      toggle.checked
        ? "Import dei comproprietari attivo"
        : "Import fermo all'intestatario con la quota più alta",
    );
  } catch (error) {
    toggle.checked = !toggle.checked;
    toast(error?.message ?? String(error));
  }
});
$("expandAllOwnersToggle").addEventListener("change", async (event) => {
  const toggle = event.currentTarget;
  try {
    await window.propertyWorker.savePreferences({ expandAllOwners: toggle.checked });
    toast(toggle.checked
      ? "Espansione a un livello di tutti i proprietari attiva"
      : "Espansione degli immobili dei proprietari disattivata");
  } catch (error) {
    toggle.checked = !toggle.checked;
    toast(error?.message ?? String(error));
  }
});
$("parallelCloudToggle").addEventListener("change", async (event) => {
  const toggle = event.currentTarget;
  try {
    await window.propertyWorker.savePreferences({ parallelCrmWindows: toggle.checked });
    toast(toggle.checked ? "Import su due finestre Cloud attivo" : "Import su una finestra Cloud");
  } catch (error) {
    toggle.checked = !toggle.checked;
    toast(error?.message ?? String(error));
  }
});
$("networkFloorMode").addEventListener("change", () => {
  $("networkFloorValue").disabled = $("networkFloorMode").value === "any";
  if ($("networkFloorMode").value !== "any") $("networkFloorValue").focus();
  else $("networkFloorValue").value = "";
  renderFiltriRete();
});
$("portoniFloorMode").addEventListener("change", () => {
  $("portoniFloorValue").disabled = $("portoniFloorMode").value === "any";
  if ($("portoniFloorMode").value !== "any") $("portoniFloorValue").focus();
  else $("portoniFloorValue").value = "";
});
$("streetFloorMode").addEventListener("change", () => {
  $("streetFloorValue").disabled = $("streetFloorMode").value === "any";
  if ($("streetFloorMode").value !== "any") $("streetFloorValue").focus();
  else $("streetFloorValue").value = "";
});
$("networkStreetFloorMode").addEventListener("change", () => {
  $("networkStreetFloorValue").disabled = $("networkStreetFloorMode").value === "any";
  if ($("networkStreetFloorMode").value !== "any") $("networkStreetFloorValue").focus();
  else $("networkStreetFloorValue").value = "";
});
$("networkRegistryZone").addEventListener("change", async () => {
  await window.propertyWorker.refreshStreetRegistry({ zoneId: $("networkRegistryZone").value || null });
});

/* Il bottone si accende mentre scrivi, non al prossimo disegno della pagina:
 * e' il riscontro che dice «questo filtro adesso agisce». */
$("networkPanels").addEventListener("input", renderFiltriRete);
$("networkPanels").addEventListener("change", renderFiltriRete);

window.propertyWorker.onStreetRunProgress((progress) => {
  if (!appState) return;
  appState.streetRun = { ...(appState.streetRun ?? {}), progress };
  renderStreetRunInternalProgress(progress);
  if (appState.refinement?.active) renderRefinement();
  renderCommandMonitor();
  renderSteps();
  renderOperationQueue();
  renderRunAlerts();
});
window.propertyWorker.onTransientUpdate((update) => {
  if (!appState || !update) return;
  let renderOperation = false;
  if (Object.prototype.hasOwnProperty.call(update, "propertyProgress")) {
    if (appState.refinement?.active) {
      appState.refinement = { ...appState.refinement, progress: update.propertyProgress };
      renderRefinement();
    } else {
      appState.propertyProgress = update.propertyProgress;
      renderSteps();
      renderAction();
      enhanceActionPanel();
      void refreshOperationQueue();
      renderOperation = true;
    }
  }
  if (Object.prototype.hasOwnProperty.call(update, "retryMonitor")) {
    appState.retryMonitor = update.retryMonitor;
    renderRetryMonitor();
  }
  if (Object.prototype.hasOwnProperty.call(update, "requestImportProgress")) {
    appState.requestArchive = { ...(appState.requestArchive ?? {}), progress: update.requestImportProgress };
    renderRequestArchive();
    renderSteps();
    renderOperation = true;
  }
  if (Object.prototype.hasOwnProperty.call(update, "mandateImportProgress")) {
    appState.mandateArchive = { ...(appState.mandateArchive ?? {}), progress: update.mandateImportProgress };
    renderMandateArchive();
    renderSteps();
    renderOperation = true;
  }
  if (Object.prototype.hasOwnProperty.call(update, "networkRunProgress")) {
    appState.networkRun = { ...(appState.networkRun ?? {}), progress: update.networkRunProgress };
    renderNetworkRun();
    renderSteps();
    renderOperation = true;
  }
  if (Object.prototype.hasOwnProperty.call(update, "portoniProgress")) {
    appState.portoni = { ...(appState.portoni ?? {}), progress: update.portoniProgress };
    renderPortoni();
  }
  if (Object.prototype.hasOwnProperty.call(update, "streetRunCheckpoint")) {
    appState.streetRun = { ...(appState.streetRun ?? {}), checkpoint: update.streetRunCheckpoint };
    renderStreetRun();
    renderSteps();
    renderOperation = true;
  }
  if (Object.prototype.hasOwnProperty.call(update, "refinementRunCheckpoint")) {
    appState.refinement = { ...(appState.refinement ?? {}), checkpoint: update.refinementRunCheckpoint };
    renderRefinement();
    renderOperation = true;
  }
  if (Object.prototype.hasOwnProperty.call(update, "networkRunCheckpoint")) {
    appState.networkRun = { ...(appState.networkRun ?? {}), checkpoint: update.networkRunCheckpoint };
    renderNetworkRun();
    renderSteps();
    renderOperation = true;
  }
  if (Object.prototype.hasOwnProperty.call(update, "sisterKeepAlive")) {
    appState.sisterKeepAlive = update.sisterKeepAlive;
    $("keepAliveStatus").textContent = update.sisterKeepAlive?.statusLabel === "active"
      ? `Attivo · ultimo controllo ${fmtTime(update.sisterKeepAlive.checkedAt)}`
      : (update.sisterKeepAlive?.message ?? "In attesa");
    renderChecks();
  }
  if (Object.prototype.hasOwnProperty.call(update, "connections")) {
    appState.connections = update.connections;
    checks = Array.isArray(update.connections?.checks) ? update.connections.checks : [];
    $("lastCheckLabel").textContent = update.connections?.checking
      ? "Aggiornamento…"
      : update.connections?.checkedAt
        ? `Aggiornato alle ${fmtTime(update.connections.checkedAt)}`
        : "Controllo automatico in attesa";
    renderChecks();
  }
  if (update.activityItem) {
    if (update.activityItem.workspace === "rifinitura" && appState.refinement) {
      const items = appState.refinement.activity ?? [];
      if (items[0]?.at !== update.activityItem.at || items[0]?.message !== update.activityItem.message) {
        appState.refinement.activity = [update.activityItem, ...items].slice(0, 300);
      }
      renderRefinement();
    } else {
      const items = appState.activity ?? [];
      if (items[0]?.at !== update.activityItem.at || items[0]?.message !== update.activityItem.message) {
        appState.activity = [update.activityItem, ...items].slice(0, 300);
      }
      renderActivity();
    }
    renderRunAlerts();
  }
  if (renderOperation) renderCommandMonitor();
});
window.propertyWorker.onState(async (state) => {
  appState = state;
  render();
  await refreshOperationQueue(true);
  if (
    state.lastError &&
    state.activeJobId &&
    resolutionJobId !== state.activeJobId
  ) {
    try {
      await loadResolution(state.activeJobId, false);
    } catch {
      resolutionDetail = null;
    }
  }
});
// Il registro e' il punto di partenza del prodotto: le nuove acquisizioni
// vengono dopo, come azione secondaria. Spostarlo qui evita di duplicare o
// scollegare il markup e conserva tutti gli handler esistenti.
const acquisitionRegistry = $("jobs");
const newAcquisitionRules = $("runControls");
const runLauncher = document.querySelector(".run-launcher");
if (acquisitionRegistry && runLauncher) runLauncher.before(acquisitionRegistry);
if (newAcquisitionRules && runLauncher) runLauncher.prepend(newAcquisitionRules);
renderThemeToggle();
markActiveNav(document.body.dataset.workerView ?? "worker-v2");
setRunSlide(selectedRunSlide);
window.propertyWorker
  .getState()
  .then(async (state) => {
    appState = state;
    render();
    await refreshOperationQueue(true);
    if (state.lastError && state.activeJobId)
      try {
        await loadResolution(state.activeJobId, false);
      } catch {
        resolutionDetail = null;
      }
  })
  .catch((e) => toast(e.message ?? String(e)));
