import { createNewsMap } from "./news-map.js";
import {clipStreetToAreas} from './zone-geometry.js';
import { createSisterBulk } from "./sister-bulk.js";
import {createZoneDirectory} from './zone-directory.js';
import urbanPerimeters from './urban-perimeters.js';
import { activityLabel } from "./activity-modes.js";
import { quarantineHtml } from "./quarantine.js";
import { createStreetSearch } from "./street-search.js";
import { streetViewState } from "./street-state.js";
import { icon, labelIcons } from "./icons.js";
import { createToast, isBrowserWarning } from "./toast.js";
import { unitHeadingHtml, ownerListHtml, comparisonHtml, unitRecordHtml, unitImportTone } from "./unit-card.js";
import { unitTableHtml, sortUnits, nextUnitSort } from "./unit-table.js";
import { wireUnitEditors } from "./unit-editor.js";
import { createQueuePanel } from "./queue-panel.js";
import { createFilterPicker } from "./filter-picker.js";
import { matchesUnitFilters, emptyUnitFilters } from "./unit-filters.js";
import { createQueryPanel } from "./query-panel.js";
import { gradientStops, importGradientRenderer } from "./import-gradient.js";
/* The renderer receives data and explicit commands only, never filesystem or credentials. */
(() => {
  const api = window.territory;
  let viewVisible = true, appearanceDirty = false;
  api.onAppearance?.((value) => {
    const themeChanged = document.documentElement.dataset.theme !== value.theme;
    appearanceDirty ||= themeChanged;
    viewVisible = value.visible !== false;
    document.body.classList.toggle("integrated", value.integrated);
    document.documentElement.dataset.theme = value.theme;
    if (snapshot && appearanceDirty && viewVisible) { paint(); appearanceDirty = false; }
  });
  const $ = (id) => document.getElementById(id);
  const escape = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const dateFormatter = new Intl.DateTimeFormat("it-IT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Rome" });
  const date = (value) => {
    if (!value) return "Non ancora acquisita";
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? dateFormatter.format(parsed) : "Data non disponibile";
  };
  const qty = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const decisions = {
    unknown: "Confronto da eseguire o incompleto",
    create: "Da creare",
    update: "Da aggiornare",
    unchanged: "Già coerente",
    review: "Corrispondenza da chiarire",
    synced: "Allineato",
  };
  const operations = {
    scan: "Acquisizione della via",
    compare: "Confronto con il gestionale",
    apply: "Lavoro dalla coda",
  };
  const runStates = {
    running: "In corso",
    paused: "Da riprendere",
    completed: "Conclusa",
    failed: "Interrotta",
    stopped: "Terminata",
  };
  let snapshot = null,
    detail = null,
    selectedStreet = null,
    tab = "units",
    dirty = false,
    request = 0;
  const selected = new Set(),
    layers = new Map();
  const dirtyForms = new Set();
  const operationDrafts = new Map();
  let unitFilters = emptyUnitFilters();
  function optionsForStreet() {
    if (!operationDrafts.has(selectedStreet)) {
      const scan = [...detail.runs].reverse().find(r => r.operation === "scan" && r.settings)?.settings;
      operationDrafts.set(selectedStreet, {
        expandOwnerProperties: scan?.expandOwnerProperties ?? false,
        reuseAcquiredProperties: scan?.reuseAcquiredProperties ?? true,
        filters: { residentialOnly: false, floorMode: "any", floorValue: null, minCivicNumber: null, maxCivicNumber: null, ...scan?.filters },
      });
    }
    return operationDrafts.get(selectedStreet);
  }
  function optionsSummary(run) {
    const s = run.settings;
    if (!s) return "Opzioni originali conservate nel checkpoint";
    if (run.operation === "scan") {
      const f = s.filters;
      const floors = { exact: "piano", minimum: "dal piano", maximum: "fino al piano" };
      return `${f.residentialOnly ? "Categorie A" : "Categorie A e C"}${f.floorMode !== "any" ? ` · ${floors[f.floorMode]} ${f.floorValue}` : " · tutti i piani"}${f.minCivicNumber !== null || f.maxCivicNumber !== null ? ` · civici ${f.minCivicNumber ?? "inizio"}–${f.maxCivicNumber ?? "fine"}` : " · tutti i civici"}${s.expandOwnerProperties ? ' · portafogli degli intestatari' : ''}${s.reuseAcquiredProperties ? ' · riuso memoria' : ' · rilettura completa'}`;
    }
    if (run.operation === "compare") return "Sola lettura del gestionale";
    return `${s.importPolicy === "existing_only" ? "Solo schede esistenti" : "Creazioni e aggiornamenti"} · ${s.includeCoOwners ? "tutti gli intestatari" : "solo principale"} · ${activityLabel(s.activityMode)}`;
  }
  function operationOptions(operation, disabled) {
    const f = optionsForStreet().filters;
    const option = (value, label, current) => `<option value="${value}" ${value === current ? "selected" : ""}>${label}</option>`;
    const number = (id, label, value, min, max) => `<label for="${id}">${label}<input id="${id}" type="number" step="1" min="${min}" max="${max}" value="${value ?? ""}"></label>`;
    return `<details class="operation-options" data-disclosure="options-scan"><summary>Filtri della prossima acquisizione</summary><form id="options-scan"><fieldset ${disabled}><legend class="sr-only">Filtri SISTER</legend><div class="operation-fields"><label for="scan-category">Categorie<select id="scan-category">${option("all", "Abitazioni e categoria C (box, locali…)", f.residentialOnly ? "homes" : "all")}${option("homes", "Solo categoria A", f.residentialOnly ? "homes" : "all")}</select></label><label for="scan-floor-mode">Piano<select id="scan-floor-mode">${Object.entries({ any: "Tutti i piani", exact: "Piano esatto", minimum: "Da questo piano", maximum: "Fino a questo piano" }).map(([v,l])=>option(v,l,f.floorMode)).join("")}</select></label>${number("scan-floor", "Numero piano (0 = terra)", f.floorValue, -10, 100)}${number("scan-min-civic", "Civico iniziale (facoltativo)", f.minCivicNumber, 0, 999999)}${number("scan-max-civic", "Civico finale (facoltativo)", f.maxCivicNumber, 0, 999999)}</div>
      <label class="check"><input id="scan-portfolios" type="checkbox" ${optionsForStreet().expandOwnerProperties ? 'checked' : ''}>Acquisisci tutte le proprietà degli intestatari</label><p class="meta">Conserva anche gli immobili su altre vie di Bitonto, Palombaio e Mariotto, con tutti gli intestatari. L’import in Tecnocloud parte soltanto dalla coda.</p>
      <label class="check"><input id="scan-reuse" type="checkbox" ${optionsForStreet().reuseAcquiredProperties ? 'checked' : ''}>Riusa gli immobili completi già in memoria</label><p class="meta">Salta la lettura degli intestatari se la riga SISTER coincide con i dati conservati. Disattiva per rileggere anche quelli già acquisiti.</p>
      <p class="explanation">Piano e civici filtrano solo la via scelta; le categorie valgono anche per i portafogli. Il totale della via usa l’inventario SISTER prima dei filtri. Riprendi conserva le scelte iniziali.</p></fieldset></form></details>`;
  }
  function bindOperationOptions() {
    const form = $("options-scan"); if (!form) return;
    const settings = optionsForStreet();
    form.onsubmit = event => event.preventDefault();
    const numberValue = id => $(id).value === "" ? null : Number($(id).value);
    const update = () => {
      settings.filters = { residentialOnly: $("scan-category").value === "homes", floorMode: $("scan-floor-mode").value, floorValue: numberValue("scan-floor"), minCivicNumber: numberValue("scan-min-civic"), maxCivicNumber: numberValue("scan-max-civic") };
      settings.expandOwnerProperties = $("scan-portfolios").checked;
      settings.reuseAcquiredProperties = $("scan-reuse").checked;
      $("scan-floor").disabled = settings.filters.floorMode === "any" || Boolean(snapshot.activeRun);
      $("scan-floor").required = settings.filters.floorMode !== "any";
      const f = settings.filters;
      $("scan-max-civic").setCustomValidity(f.minCivicNumber !== null && f.maxCivicNumber !== null && f.minCivicNumber > f.maxCivicNumber ? "Il civico finale deve essere maggiore o uguale a quello iniziale" : "");
    };
    form.oninput = update; form.onchange = update; update();
  }
  let hoverId = null;
  let hoverPoint = null;
  let highlightedId = null,
    highlightSource = null;
  const stroke = { weight: 4, opacity: 0.9 },
    hoverStroke = { weight: 8, opacity: 1 };
  let quarantineView = false;
  let historyView = false,
    historyRows = [],
    historyFilter = "";
  let testsView = false,
    testConfig = null,
    testFilter = "";
  let networkView = false,
    dialogOpener = null;
  const testSelected = new Set();
  let syncBusy = false,
    testLimit = 30,
    historyLimit = 50;
  let unitSearch = "",
    unitFilter = "",
    renderedContext = null, unitPage = 0, expandedUnitKey = null, unitSort={key:"civic",direction:"asc"};
  // Restore reading and keyboard context across data refreshes, by record identity.
  function remember(root) {
    const active = document.activeElement;
    const locate = (element) =>
      element.id
        ? `#${CSS.escape(element.id)}`
        : element.closest('[data-unit-editor]') && element.name
          ? `[data-unit-editor="${CSS.escape(element.closest('[data-unit-editor]').dataset.unitEditor)}"] [name="${CSS.escape(element.name)}"]`
        : element.dataset.testKey
          ? `[data-test-key="${CSS.escape(element.dataset.testKey)}"]`
          : element.closest("[data-unit]")
            ? `[data-unit="${CSS.escape(element.closest("[data-unit]").dataset.unit)}"] ${element.tagName.toLowerCase()}${element.name ? `[name="${CSS.escape(element.name)}"]` : ""}`
            : element.dataset.tab
              ? `[data-tab="${element.dataset.tab}"]`
              : null;
    const open = [...root.querySelectorAll("details[open]")]
      .map((d) => d.dataset.disclosure)
      .filter(Boolean);
    const focus = root.contains(active)
      ? active.tagName === "SUMMARY" && active.parentElement.dataset.disclosure
        ? `[data-disclosure="${CSS.escape(active.parentElement.dataset.disclosure)}"]>summary`
        : locate(active)
      : null;
    return {
      open,
      focus,
      scroll: root.scrollTop,
      dialogScroll: $("detail-dialog").scrollTop,
      bodyScroll: root.querySelector("#detail-body")?.scrollTop || 0,
      tableScroll: root.querySelector('.unit-table-scroll')?.scrollTop || 0,
      tableLeft: root.querySelector('.unit-table-scroll')?.scrollLeft || 0,
      start: active.selectionStart,
      end: active.selectionEnd,
    };
  }
  function restore(root, state) {
    for (const key of state.open)
      root
        .querySelector(`[data-disclosure="${CSS.escape(key)}"]`)
        ?.setAttribute("open", "");
    const focus = state.focus ? root.querySelector(state.focus) : null;
    focus?.focus({ preventScroll: true });
    if (
      focus?.setSelectionRange &&
      typeof state.start === "number" &&
      ["text", "search"].includes(focus.type)
    )
      focus.setSelectionRange(state.start, state.end);
    root.scrollTop = state.scroll;
    $("detail-dialog").scrollTop = state.dialogScroll;
    if (root.querySelector("#detail-body"))
      root.querySelector("#detail-body").scrollTop = state.bodyScroll;
    if(root.querySelector('.unit-table-scroll')) {
      root.querySelector('.unit-table-scroll').scrollTop=state.tableScroll||0;
      root.querySelector('.unit-table-scroll').scrollLeft=state.tableLeft||0;
    }
  }
  function draftStatus() {
    $("draft-status").hidden = !dirty;
  }
  const ready = (u) =>
    u.canWrite && (!u.recentActivity || u.writePending) && !snapshot.queueKeys.includes(u.key);
  function unitRows() {
    const needle = unitSearch.trim().toLocaleLowerCase("it");
    return sortUnits(detail.units.filter(
      (u) => matchesUnitFilters(u, unitFilters) &&
        (!needle ||
          `${u.source.fullAddress} ${u.source.cadastral.sheet} ${u.source.cadastral.parcel} ${u.source.cadastral.subaltern} ${u.source.owners.map((o) => `${o.fullName} ${o.taxCode}`).join(" ")}`
            .toLocaleLowerCase("it")
            .includes(needle)) &&
        (!unitFilter ||
          (unitFilter === "never"
            ? !u.lastActivityDay && !u.memory?.statistics.verifiedImports
            : ["recent", "aging", "older", "stale"].includes(unitFilter)
              ? unitImportTone(u) === unitFilter
              : unitFilter === "ready"
            ? ready(u)
            : unitFilter === "selected"
              ? selected.has(u.key)
              : unitFilter === "aligned"
                ? ["synced", "unchanged"].includes(u.assessment?.kind)
                : (u.assessment?.kind || "unknown") === unitFilter)),
    ), unitSort);
  }
  function unitFiltersHtml() {
    const active=[unitFilters.floors.length,unitFilters.categories.length,unitFilters.owners.length,unitFilters.imports!=='any',unitFilters.age!==null,unitFilters.minCivic!==null||unitFilters.maxCivic!==null].filter(Boolean).length;
    return `<details class="unit-filter-panel operation-options" data-disclosure="unit-filters"><summary>${icon("filter")}Filtri${active?` (${active})`:""}</summary><div class="unit-filter-popover"><div class="unit-filter-fields"><div id="unit-floors"></div><div id="unit-categories"></div><div id="unit-owners"></div><label>Import Cloud<select id="unit-imports"><option value="any">Tutti</option><option value="never">Mai lavorati</option><option value="imported">Con import verificato</option></select></label><label>Ultimo import più vecchio di (giorni)<input id="unit-age" type="number" min="0" max="36500" value="${unitFilters.age ?? ''}" placeholder="Nessun limite"></label><div class="unit-civic-range"><label>Dal civico<input id="unit-min-civic" type="number" min="0" max="999999" value="${unitFilters.minCivic ?? ''}" placeholder="Inizio"></label><label>Al civico<input id="unit-max-civic" type="number" min="0" max="999999" value="${unitFilters.maxCivic ?? ''}" placeholder="Fine"></label></div></div><div class="actions"><button id="unit-reset-filters" class="quiet">Azzera filtri immobili</button></div><p class="meta">I filtri si combinano. Piani e civici non rilevati restano esclusi quando richiesti.</p></div></details>`;
  }
  function bindUnitFilters() {
    const units = detail.units, owners = new Map();
    for (const u of units) for (const o of u.source.owners) {
      const cf = o.taxCode.trim().toUpperCase(); if (!cf) continue;
      const names = owners.get(cf) ?? new Set(); names.add(o.fullName); owners.set(cf, names);
    }
    let pickers;
    const changed = () => {
      if (dirty) {
        for (const [field, picker] of Object.entries(pickers)) picker.fill(unitFilters[field]);
        return feedback('Salva o annulla le correzioni prima di filtrare gli immobili.', true);
      }
      unitFilters = { ...unitFilters, ...Object.fromEntries(Object.entries(pickers).map(([field, picker]) => [field, picker.values()])) };
      renderDetail();
    };
    const specs = [
      ['floors', 'unit-floors', 'Piani', [...new Set(units.flatMap(u => u.position.floors))].sort((a, b) => a - b).map(f => ({ value: String(f), label: f === 0 ? 'Piano terra' : f < 0 ? `Interrato ${Math.abs(f)}` : `Piano ${f}` }))],
      ['categories', 'unit-categories', 'Categorie', [...new Set(units.map(u => u.source.category.trim().toUpperCase()))].sort().map(c => ({ value: c, label: c }))],
      ['owners', 'unit-owners', 'Intestatari', [...owners].map(([cf, names]) => ({ value: cf, label: [...names].join(' / '), meta: cf, identity: cf })).sort((a, b) => a.label.localeCompare(b.label, 'it'))]
    ];
    pickers = Object.fromEntries(specs.map(([field, id, label, rows]) => {
      const picker = createFilterPicker($(id), { label, allLabel: `Tutti · ${rows.length} voci`, rows, escape, onChange: changed });
      $(id).querySelector('details').dataset.disclosure = `unit-picker-${field}`;
      picker.fill(unitFilters[field]); return [field, picker];
    }));
    const restoreInputs = () => {
      $('unit-imports').value = unitFilters.imports;
      $('unit-age').value = unitFilters.age ?? '';
      $('unit-min-civic').value = unitFilters.minCivic ?? '';
      $('unit-max-civic').value = unitFilters.maxCivic ?? '';
    };
    restoreInputs();
    for (const id of ['unit-imports', 'unit-age', 'unit-min-civic', 'unit-max-civic']) $(id).onchange = () => {
      if (dirty) { restoreInputs(); return feedback('Salva o annulla le correzioni prima di filtrare gli immobili.', true); }
      const number = id => $(id).value === '' ? null : Number($(id).value);
      const next = { ...unitFilters, imports: $('unit-imports').value, age: number('unit-age'), minCivic: number('unit-min-civic'), maxCivic: number('unit-max-civic') };
      if (['unit-age', 'unit-min-civic', 'unit-max-civic'].some(id => !$(id).checkValidity()) || next.minCivic !== null && next.maxCivic !== null && next.minCivic > next.maxCivic) { restoreInputs(); return feedback('Controlla giorni e intervallo dei civici.', true); }
      unitFilters = next; renderDetail();
    };
    $('unit-reset-filters').onclick = () => { if (dirty) return feedback('Salva o annulla le correzioni prima di azzerare i filtri.', true); unitFilters = emptyUnitFilters(); unitSearch = unitFilter = ''; renderDetail(); };
  }
  function switchTab(next, focus = true) {
    if (dirty)
      return feedback(
        "Salva o annulla le modifiche prima di cambiare scheda.",
        true,
      );
    tab = next;
    renderDetail();
    $("detail-dialog").scrollTop = 0;
    if (focus) $(`tab-${tab}`).focus({ preventScroll: true });
  }
  function markDirty(form) {
    dirtyForms.add(form);
    dirty = true;
    draftStatus();
  }
  function saved(form) {
    dirtyForms.delete(form);
    dirty = Boolean(dirtyForms.size);
    draftStatus();
    for (const input of form.querySelectorAll("input,textarea")) {
      if (input.type === "checkbox") input.defaultChecked = input.checked;
      else input.defaultValue = input.value;
    }
  }
  const map = L.map("map", {
    zoomControl: false,
    preferCanvas: true,
    renderer: importGradientRenderer(L, { tolerance: 5 }),
  }).setView([41.11, 16.69], 15);
  const mapElement = map.getContainer();
  new ResizeObserver(() => {
    if (mapElement.clientWidth && mapElement.clientHeight) map.invalidateSize({ pan: false });
  }).observe(mapElement);
    L.geoJSON(urbanPerimeters,{style:{color:'#95aaa0',weight:1.5,dashArray:'5 5',fill:false},onEachFeature:(feature,layer)=>layer.bindTooltip(`${feature.properties.name} · centro abitato ISTAT 2021`)}).addTo(map);
  L.control.zoom({ position: "bottomright" }).addTo(map);
  const tiles = L.tileLayer(
    "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    {
      maxZoom: 19,
      attribution:
        '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    },
  ).addTo(map);
  map.attributionControl.addAttribution("Inventario Bitonto: CC BY 4.0 · Rete: ODbL 1.0");
  let mapOfflineNotified = false;
  tiles.on("tileerror", () => {
    if (!mapOfflineNotified) feedback("Cartografia non raggiungibile. Vie e archivio restano disponibili.", true);
    mapOfflineNotified = true;
  });
  tiles.on("tileload", () => {
    $("map-offline").hidden = true;
  });
  const colors = () => {
    const s = getComputedStyle(document.documentElement),
      token = (name) => s.getPropertyValue(name).trim();
    return {
      never: token("--lr-data-muted"),
      acquired: token("--lr-data-1"),
      recent: token("--lr-ok"),
      aging: token("--lr-warn"),
      older: token("--lr-data-4"),
      stale: token("--lr-danger"),
    };
  };
  const messageOf = (error) =>
    String(error?.message || "Operazione non riuscita").replace(
      /Error invoking remote method ['"][^'"]+['"]: (?:Error: )?/g,
      "",
    );
  const toast = createToast($("feedback"), {
    openBrowser: () => $("open-browser").onclick(),
    canOpenBrowser: () => Boolean(snapshot?.integrated && snapshot.origin === "live"),
  });
  function feedback(text, error = false, options) {
    if (error) text = messageOf({ message: text });
    toast.show(text, error, options);
  }
  const notifiedRunErrors = new Map();
  const sessionStartedAt = Date.now();
  function notifyRunIssue(run) {
    if (!run) return;
    if (run.state === "running" && run.waiting) {
      if (notifiedRunErrors.get(run.id) !== run.waiting) {
        notifiedRunErrors.set(run.id, run.waiting);
        feedback(`In attesa di recupero: ${run.waiting} Il lavoro riparte automaticamente appena disponibile.`, true, { runId: run.id });
      }
      return;
    }
    // Archived import attempts are history, not a new task or alert on reopening.
    if (run.state === "stopped" && Date.parse(run.startedAt) < sessionStartedAt) return;
    if (["running", "completed"].includes(run.state)) {
      if ($("feedback").dataset.run) toast.dismiss();
      notifiedRunErrors.delete(run.id); return;
    }
    if (!["paused", "failed", "stopped"].includes(run.state) || !run.error || notifiedRunErrors.get(run.id) === run.error) return;
    notifiedRunErrors.set(run.id, run.error);
    feedback(run.error, true, { runId: run.id });
  }
  const safe = (handler) => async (event) => {
    const trigger = event?.currentTarget,
      button =
        trigger?.tagName === "BUTTON"
          ? trigger
          : trigger?.tagName === "FORM"
            ? trigger.querySelector('button[type="submit"],button:not([type])')
            : null;
    if (trigger?.getAttribute("aria-busy") === "true") return;
    const disabled = button?.disabled;
    trigger?.setAttribute("aria-busy", "true");
    if (button) {
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
    }
    trigger?.querySelector(".local-error")?.remove();
    try {
      await handler(event);
    } catch (error) {
      const message = messageOf(error);
      feedback(message, true);
      if (!isBrowserWarning(message) && trigger?.isConnected && $("detail-dialog").contains(trigger)) {
        const node = document.createElement("p");
        node.className = "local-error";
        node.setAttribute("role", "alert");
        node.textContent = message;
        (trigger.tagName === "FORM" ? trigger : trigger.parentElement).append(
          node,
        );
      }
    } finally {
      trigger?.removeAttribute("aria-busy");
      if (button?.isConnected) {
        button.disabled = disabled;
        button.removeAttribute("aria-busy");
      }
    }
  };
  const streetIdentity = (street) => {
    const place = ["Bitonto", "Palombaio", "Mariotto"].includes(street.locality) ? street.locality : "Comune di Bitonto";
    return street.catalogKind === "network" ? `${escape(place)} · Tracciato della mappa` : `${escape(place)} · Codvia ${escape(street.id)}`;
  };
  const acquisitionLabel = street => street.acquisitionState === "completed" || street.progress?.complete ? "Acquisizione conclusa" : street.progress?.acquiredAt ? "Lettura da riprendere" : "Nessuna acquisizione";
  function statusHtml(street) { return `<span class="status icon-label">${icon(street.progress.complete ? "check" : "download")}${acquisitionLabel(street)}</span>`; }
  function progressHtml(street, compact = false) {
    if (!street.count && !street.progress.complete) return "";
    const p = street.progress, d = p.activities;
    const denominator = d.total ?? (d.imported > 0 && d.observed > d.imported ? d.observed : null);
    const coverage =
      d.percent !== null
        ? `${d.percent}% · ${d.imported}/${d.total} con attività verificata`
        : !p.acquisitionRunId && !d.observed
          ? "Da acquisire"
          : p.total === 0
            ? "Nessun immobile nell’ultima acquisizione"
            : `${d.imported} con attività verificata · ${d.observed} immobili noti`;
    const age =
      d.ageDays !== null
        ? `Ultima attività: ${d.ageDays === 0 ? "oggi" : d.ageDays === 1 ? "1 giorno fa" : `${d.ageDays} giorni fa`}`
        : d.imported
          ? "Data attività non disponibile"
          : "Nessuna attività verificata";
    const buckets = [["recent", "Entro 30 giorni", d.recent], ["aging", "Da 31 a 60 giorni", d.aging], ["older", "Da 61 a 90 giorni", d.older], ["stale", "Oltre 90 giorni", d.stale], ["acquired", "SISTER acquisito · attività non verificata", d.acquired], ["never", "Attività e acquisizione non verificate", d.unacquired]].filter(([, , count]) => count > 0);
    const percentage = count => `${Number((count / denominator * 100).toFixed(1)).toLocaleString("it-IT")}%`;
    const distribution = denominator ? `<span class="import-distribution" role="img" aria-label="${escape(buckets.map(([, label, count]) => `${label}: ${count} immobili`).join(", "))}">${buckets.map(([tone, , count]) => `<span class="import-band ${tone}" style="flex-grow:${count}"></span>`).join("")}</span>` : "";
    const breakdown = denominator ? `<span class="import-breakdown">${buckets.map(([tone, label, count]) => `<span><span class="dot ${tone}" aria-hidden="true"></span>${label}<strong>${percentage(count)} · ${count}</strong></span>`).join("")}</span>` : "";
    const sister = `<span class="meta">SISTER · ${p.sister.acquired} acquisiti${p.sister.lastAcquiredAt ? ` · ultimo il ${date(p.sister.lastAcquiredAt)}` : ""}</span>`;
    const details = compact ? "" : `<details data-disclosure="import-evidence"><summary>Distribuzione e acquisizione</summary>${breakdown}<span class="meta">${d.total === null ? "Inventario incompleto. Le quote si riferiscono ai soli immobili noti." : "Colori proporzionali sul totale dell’inventario."}</span></details>`;
    return `<${compact ? "span" : "div"} class="import-summary ${compact ? "meta" : ""}" data-import-tone="${d.tone}"><strong>${coverage}</strong>${distribution}<span>${age}</span>${sister}${details}</${compact ? "span" : "div"}>`;
  }
  const streetSearch = createStreetSearch({
    root: $("street-search"), getStreets: () => snapshot?.streets ?? [], escape,
    onSelect: street => {
      if ($("detail-dialog").open) { void choose(street.id); return; }
      hidePreview(); selectedStreet = street.id;
      const layer = layers.get(street.id);
      if (layer) {
        map.stop();
        map.fitBounds(layer.getBounds(), { paddingTopLeft: [30, 90], paddingBottomRight: [30, 70], maxZoom: 18, animate: false });
        showPreview(street, map.latLngToContainerPoint(layer.getBounds().getCenter()), false);
      } else showPreview(street, L.point(20, document.querySelector(".map-toolbar").offsetHeight + 36), false);
    },
  });
  L.DomEvent.disableClickPropagation($("street-search"));
  L.DomEvent.disableScrollPropagation($("street-search"));
  let zoneStreetFilter=null,zoneShapes=[],zoneRevision=0;
  function paint() {
    const c = colors();
    for (const street of snapshot.streets) {
      const layer = layers.get(street.id);
      if (!layer) continue;
      if(zoneStreetFilter&&!zoneStreetFilter.has(street.id)){layer.remove();continue;}
      const zoneKey=layer.geometryKey+'|'+zoneRevision;
      if(layer.zoneGeometryKey!==zoneKey){
        const geometry=zoneShapes.length?clipStreetToAreas(street.geometry,zoneShapes):street.geometry;
        layer.clearLayers();if(geometry)layer.addData(geometry);
        layer.zoneGeometryKey=zoneKey;layer.zoneEmpty=!geometry;
        layer.paintKey = undefined;
      }
      if(layer.zoneEmpty){layer.remove();continue;}
      if(!map.hasLayer(layer)) { layer.addTo(map); layer.paintKey = undefined; }
      const stops = gradientStops(street.progress.activities, c);
      const paintKey = JSON.stringify(stops);
      if (layer.paintKey !== paintKey) {
        layer.setStyle({
          color: stops[0].color,
          importGradient: stops,
          ...(street.id === highlightedId ? hoverStroke : stroke),
        });
        // Neutral tracks stay below acquisition and work evidence.
        if (stops.some(stop => stop.color !== c.never)) layer.bringToFront();
        else layer.bringToBack();
        layer.paintKey = paintKey;
      }
      const label =
        map.getZoom() >= 16 && street.progress.activities.percent != null
          ? `${street.progress.activities.percent}%`
          : null;
      if (layer.percentLabel !== label) {
        layer.unbindTooltip();
        if (label)
          layer.bindTooltip(label, {
            permanent: true,
            direction: "center",
            className: "street-percent-label",
            opacity: 1,
          });
        layer.percentLabel = label;
      }
    }
  }
  map.on("zoomend", () => {
    if (snapshot) paint();
  });
  function highlight(id, enabled, source = "map") {
    if (enabled) {
      if (highlightedId && highlightedId !== id)
        layers.get(highlightedId)?.setStyle(stroke);
      highlightedId = id;
      highlightSource = source;
    } else if (highlightedId === id) {
      highlightedId = null;
      highlightSource = null;
    }
    layers.get(id)?.setStyle(enabled ? hoverStroke : stroke);
  }
  function hidePreview() {
    highlight(highlightedId, false);
    hoverId = null;
    $("hover").hidden = true;
  }
  function showPreview(street, point, activate = true) {
    if (!street) return;
    if (activate) {
      // A map preview must not change the street whose units are selected in the open inspector.
      if (!$("detail-dialog").open) {
        selectedStreet = street.id;
        streetSearch.setValue(street.name);
      }
      highlight(street.id, true);
    }
    hoverId = street.id;
    hoverPoint = point;
    $("hover").innerHTML =
      `<button class="preview-close quiet" aria-label="Chiudi riepilogo">×</button><span class="eyebrow">${streetIdentity(street)}</span><h3>${escape(street.name)}</h3>${progressHtml(street)}${street.geometry ? "" : '<p class="meta">Tracciato non disponibile. La scheda della via è comunque accessibile.</p>'}<p>${statusHtml(street)}<br>${street.count || street.progress.complete ? `${street.count} immobili conservati · ${street.unresolved} da gestire` : ""}</p><div class="actions"><button class="primary" data-open="${escape(street.id)}">Apri scheda</button></div>`;
    const width = $("map").clientWidth,
      height = $("map").clientHeight;
    $("hover").hidden = false;
    $("hover").style.left =
      `${Math.max(10, Math.min(point.x + 14, width - $("hover").offsetWidth - 10))}px`;
    $("hover").style.top =
      `${Math.max(10, Math.min(point.y + 14, height - $("hover").offsetHeight - 10))}px`;
    $("hover").querySelector("[data-open]").onclick = safe(() =>
      choose(street.id),
    );
    $("hover").querySelector(".preview-close").onclick = hidePreview;
  }
  $("hover").addEventListener("mouseenter", () => {
    highlight(highlightedId, false);
  });
  L.DomEvent.disableClickPropagation($("hover"));
  L.DomEvent.disableScrollPropagation($("hover"));
  $("map").addEventListener("mouseleave", () => {
    highlight(highlightedId, false);
  });
  // Canvas throttles hover events. Check the active trace on every pointer move
  // so a fast exit followed by a stationary cursor cannot leave a wide stroke.
  $("map").addEventListener(
    "mousemove",
    (event) => {
      if (!highlightedId || highlightSource !== "map") return;
      const geometry = snapshot.streets.find(
        (s) => s.id === highlightedId,
      )?.geometry;
      const lines =
        geometry?.type === "LineString"
          ? [geometry.coordinates]
          : geometry?.coordinates || [];
      const rect = $("map").getBoundingClientRect(),
        point = L.point(event.clientX - rect.left, event.clientY - rect.top);
      const onTrace = lines.some((line) => {
        let previous = null;
        return line.some(([lon, lat]) => {
          const next = map.latLngToContainerPoint([lat, lon]);
          const close =
            previous &&
            L.LineUtil.pointToSegmentDistance(point, previous, next) <= 8;
          previous = next;
          return close;
        });
      });
      if (!onTrace) {
        highlight(highlightedId, false);
      }
    },
    { capture: true, passive: true },
  );
  map.on("resize", () => {
    if (hoverId && hoverPoint && !$("hover").hidden) showPreview(snapshot?.streets.find(street => street.id === hoverId), hoverPoint, false);
  });
  map.on("dragstart zoomstart", hidePreview);
  map.on("click", hidePreview);
  window.addEventListener("blur", hidePreview);
  let dialogCloseTimer;
  function openDialog(title) {
    clearTimeout(dialogCloseTimer);$("detail-dialog").classList.remove('is-closing');
    if(title!=='Coda immobili')delete $("detail-dialog").dataset.panel;
    if (title !== "Scheda della via") delete $("detail-dialog").dataset.streetPhase;
    $("dialog-title").textContent = title;
    if (!$("detail-dialog").open) {
      dialogOpener = document.activeElement;
      hidePreview();
      $("detail-dialog").append($("feedback"));
      // Modeless overlay: keep the full-width Leaflet canvas interactive.
      $("detail-dialog").show();
      $("dialog-title").focus({ preventScroll: true });
    }
  }
  function closeDialog() {
    if (dirty) {
      feedback(
        "Salva le modifiche aperte o premi Annulla prima di chiudere la scheda.",
        true,
      );
      return;
    }
    const dialog=$("detail-dialog");
    if(!dialog.open)return;
    dialog.classList.add('is-closing');
    clearTimeout(dialogCloseTimer);
    dialogCloseTimer=setTimeout(()=>{dialog.close();dialog.classList.remove('is-closing');},matchMedia('(prefers-reduced-motion: reduce)').matches?0:160);
  }
  document.addEventListener('pointerdown',event=>{
    const dialogs=[...document.querySelectorAll('dialog[open]')];
    const dialog=dialogs.at(-1);if(!dialog)return;
    const bounds=dialog.getBoundingClientRect();
    if(event.clientX>=bounds.left&&event.clientX<=bounds.right&&event.clientY>=bounds.top&&event.clientY<=bounds.bottom)return;
    if(dialog===$("detail-dialog"))closeDialog();
    else {dialog.classList.add('is-closing');setTimeout(()=>{dialog.close();dialog.classList.remove('is-closing');},matchMedia('(prefers-reduced-motion: reduce)').matches?0:160);}
  });
  $("detail-close").onclick = closeDialog;
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && $("detail-dialog").open) {
      event.preventDefault();
      const popup=$("inspector").querySelector('.street-settings[open],.unit-filter-panel[open],.queue-tools[open]');
      if(popup){popup.open=false;popup.querySelector(':scope > summary')?.focus();return;}
      closeDialog();
    }
  });
  $("detail-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    closeDialog();
  });
  $("detail-dialog").addEventListener("click", (event) => {
    const rect = $("detail-dialog").getBoundingClientRect();
    if (
      event.target === $("detail-dialog") &&
      (event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom)
    )
      closeDialog();
  });
  $("detail-dialog").addEventListener("close", () => {
    quarantineView = networkView = testsView = historyView = false;
    document.body.append($("feedback"));
    if (dialogOpener?.isConnected && dialogOpener.getClientRects().length) dialogOpener.focus({ preventScroll: true });
    else streetSearch.focus();
  });
  const streetPageSize = 50;
  async function choose(id) {
    if (dirty) {
      feedback(
        "Salva le modifiche aperte o premi Annulla prima di cambiare via.",
        true,
      );
      return;
    }
    if (id !== selectedStreet) { unitPage = 0; expandedUnitKey = null; }
    const chosen = await api.detail(id);
    streetSearch.setValue(chosen.street.name);
    quarantineView = false;
    historyView = false;
    testsView = false;
    networkView = false;
    selectedStreet = chosen.street.id;
    selected.clear();
    tab = "units";
    unitSearch = "";
    unitFilter = "";
    unitFilters = emptyUnitFilters();
    renderedContext = null;
    hidePreview();
    $("detail-dialog").scrollTop = 0;
    detail = chosen;
    renderDetail();
    openDialog("Scheda della via");
    await refresh();
    $("inspector").scrollTop = 0;
    const layer = layers.get(selectedStreet);
    if (layer) {
      const canvas=map.getContainer().getBoundingClientRect();
      const visibleWidth=$("detail-dialog").getBoundingClientRect().left-canvas.left;
      // Pan within the full-width canvas; the inspector never resizes the map.
      const padding=visibleWidth>=220
        ? {paddingTopLeft:[32,170],paddingBottomRight:[canvas.width-visibleWidth+32,80]}
        : {padding:[45,45]};
      map.fitBounds(layer.getBounds(), { ...padding, maxZoom:17, animate:false });
    }
    else
      feedback(
        "Questa via è censita ma non ha ancora una geometria. La scheda e i processi sono disponibili.",
      );
  }
  function renderProgress() {
    const run = snapshot.activeRun;
    $("run-progress").hidden = !run;
    if (!run) return;
    const street = snapshot.streets.find((s) => s.id === run.streetId);
    progressContent($("run-progress"), run, street, "pause");
  }
  function renderDetail() {
    if (!detail) return;
    const s = detail.street, view = streetViewState(detail, snapshot.activeRun);
    $("detail-dialog").dataset.streetPhase = view.phase;
    const context = `${s.id}:${view.hasInventory ? tab : view.phase}`,
      state = renderedContext === context ? remember($("inspector")) : null;
    const sameContext = renderedContext === context && $("detail-body");
    renderedContext = context;
    $("inspector").classList.add("street-inspector");
    const badge = view.hasInventory ? statusHtml(s) : `<span class="status acquisition-state" data-phase="${view.phase}">${{ unacquired: "Mai acquisita", acquiring: "Acquisizione in corso", interrupted: "Acquisizione da riprendere" }[view.phase]}</span>`;
    const header = `<div class="street-context"><span class="eyebrow">${streetIdentity(s)}</span>${view.hasInventory ? "" : badge}</div><h2>${escape(s.name)}</h2>`;
    if (!view.hasInventory) {
      const title = s.needsReview ? "Associa il tracciato a una via" : view.phase === "acquiring" ? "Acquisizione da SISTER in corso" : view.phase === "interrupted" ? "Riprendi la prima acquisizione" : "Acquisisci i dati di questa via";
      const description = s.needsReview ? "Scegli la via ufficiale per leggere i suoi dati catastali." : view.phase === "interrupted" ? "Il lavoro già svolto è conservato. Riprendi dallo stesso punto." : "Leggi immobili e intestatari da SISTER e conservali nella memoria del Worker.";
      const button = view.phase === "acquiring" ? "" : s.needsReview ? '<button id="first-associate" class="primary">Associa via ufficiale</button>' : view.phase === "interrupted" ? '<button id="resume" class="primary">Riprendi acquisizione</button>' : '<button class="primary" data-operation="scan">Acquisisci via</button>';
      $("inspector").innerHTML = `<header class="detail-header">${header}</header><section class="street-before-acquisition"><div class="acquisition-heading">${icon("download")}<h3>${title}</h3></div><p>${description}</p><div id="detail-run" class="run-inline" hidden></div><div class="actions">${button}</div>${s.needsReview ? "" : '<p class="acquisition-caption">Seleziona gli immobili acquisiti e aggiungili alla coda per importarli in Tecnocloud.</p>'}</section><details class="street-settings" data-disclosure="street-settings"><summary>${icon("settings")}Gestisci via</summary><div id="street-tools" class="street-tools"></div></details>`;
    } else if (sameContext) {
      $("inspector").querySelector(".detail-header").innerHTML = header;
      $("tab-units").innerHTML = `${icon("building")}Immobili ${s.count}`;
      $("tab-quarantine").innerHTML = `Da verificare ${detail.quarantine?.length || 0}`;
    } else
      $("inspector").innerHTML =
        `<div id="detail-run" class="run-inline" hidden></div><header class="detail-header">${header}</header><div id="street-actionbar" class="street-actionbar"></div><details class="street-settings" data-disclosure="street-settings"><summary>${icon("settings")}Gestisci via</summary><div id="street-tools" class="street-tools"></div></details><nav class="tabs" role="tablist" aria-label="Dettaglio della via">${[
                    ["units", `Immobili ${s.count}`],
          ["quarantine", `Da verificare ${detail.quarantine?.length || 0}`],
          ["history", "Storico"],
        ]
          .map(
            ([key, label]) =>
              `<button role="tab" id="tab-${key}" data-tab="${key}" aria-controls="detail-body" tabindex="${tab === key ? "0" : "-1"}" aria-selected="${tab === key}">${label}</button>`,
          )
          .join(
            "",
          )}</nav><div class="detail-content" id="detail-body" role="tabpanel" aria-labelledby="tab-${tab}" tabindex="0"></div>`;
    $("inspector")
      .querySelectorAll("[data-tab]")
      .forEach((button) => {
        button.onclick = () => switchTab(button.dataset.tab);
        button.onkeydown = (event) => {
          const keys = ["units", "quarantine", "history"],
            i = keys.indexOf(tab);
          if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key))
            return;
          event.preventDefault();
          switchTab(
            keys[
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? keys.length - 1
                  : (i + (event.key === "ArrowLeft" ? keys.length - 1 : 1)) % keys.length
            ],
          );
        };
      });
    const disabled = snapshot.activeRun ? "disabled" : "";
    const latest = detail.runs.at(-1),
      paused =
        latest && latest.operation !== "apply" && ["paused", "failed"].includes(latest.state) ? latest : null;
    const resume = paused
      ? `<section class="run-item"><strong>${escape(operations[paused.operation])}: da riprendere</strong><p class="explanation">${escape(isBrowserWarning(paused.error || "") ? "Avanzamento conservato. Riprendi dopo aver aperto il browser di lavoro." : paused.error || "L’avanzamento è conservato.")}</p><button id="resume" class="primary" ${disabled}>Riprendi operazione</button></section>`
      : "";
    const counts = { unknown: 0, ready: 0, planned: 0, review: 0, aligned: 0 };
    for (const u of detail.units) {
      if (ready(u)) counts.ready++;
      if (["create", "update"].includes(u.assessment?.kind)) counts.planned++;
      if (!u.assessment || u.assessment.kind === "unknown") counts.unknown++;
      if (u.assessment?.kind === "review") counts.review++;
      if (["synced", "unchanged"].includes(u.assessment?.kind))
        counts.aligned++;
    }

    {
      if (view.hasInventory) $("street-actionbar").innerHTML = resume;
      $("street-tools").innerHTML =
        `<div class="street-secondary">${view.hasInventory ? `<details data-disclosure="street-progress"><summary>Stato delle acquisizioni</summary>${badge}${progressHtml(s)}</details>` : ""}${view.hasInventory ? `<div class="actions"><button data-operation="scan" ${disabled || s.needsReview ? "disabled" : ""}>Aggiorna da SISTER</button><button class="quiet" data-operation="compare" ${disabled || !s.count ? "disabled" : ""}>Consulta corrispondenze CRM</button></div><p class="meta">La coda confronta automaticamente ogni immobile prima di scrivere.</p>` : ""}${operationOptions("scan", disabled)}<details class="street-notes" data-disclosure="notes"><summary>Annotazioni della via</summary><form id="memory-form"><label for="street-note">Note operative</label><textarea id="street-note" rows="3" placeholder="Indicazioni utili…">${escape(detail.memory.note)}</textarea><div class="form-actions"><button>Salva note</button><button type="button" data-cancel>Annulla</button></div></form></details></div>`;
      if ($("open-units")) $("open-units").onclick = () => switchTab("units");
      $("street-tools").insertAdjacentHTML("afterbegin", `<details class="operation-options" data-disclosure="sister-street-names"><summary>Come cercare questa via in SISTER</summary><form id="sister-street-form"><fieldset ${disabled}><legend class="sr-only">Nomi della via in SISTER</legend><p class="meta">Nome della scheda: <strong>${escape(s.name)}</strong></p><div class="operation-fields"><label for="sister-search-text">Parte di parola<input id="sister-search-text" maxlength="200" value="${escape(detail.memory.sisterSearch?.searchText ?? "")}" placeholder="Es. LILLO" aria-describedby="sister-names-help"></label><label for="sister-result-name">Voce esatta nell’elenco SISTER<input id="sister-result-name" maxlength="200" value="${escape(detail.memory.sisterSearch?.resultName ?? "")}" placeholder="${escape(s.sisterName)}" aria-describedby="sister-names-help"></label></div><p class="meta" id="sister-names-help">Copia la voce completa, incluso VIA o PIAZZA. I campi vuoti usano la ricerca automatica. Il nome della scheda resta invariato; le acquisizioni da riprendere conservano la ricerca iniziale.</p><div class="form-actions"><button>Salva ricerca SISTER</button><button type="button" data-cancel>Annulla</button></div></fieldset></form></details>`);
      $("sister-street-form").oninput = event => markDirty(event.currentTarget);
      $("sister-street-form").onsubmit = safe(async event => {
        event.preventDefault();
        const form = event.currentTarget;
        await api.configureSisterStreet({ streetId: selectedStreet, settings: { searchText: $("sister-search-text").value, resultName: $("sister-result-name").value } });
        saved(form);
        await refresh();
        feedback("Ricerca SISTER conservata per questa via");
      });
      $("memory-form").oninput = (event) => markDirty(event.currentTarget);
      $("memory-form").onsubmit = safe(async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        await api.annotate({
          streetId: selectedStreet,
          note: $("street-note").value,
          attention: false,
        });
        saved(form);
        await refresh();
        feedback("Annotazioni conservate");
      });
      if (s.catalogKind === "network") {
        $("street-tools").insertAdjacentHTML(
          "afterbegin",
          `<details class="network-link" data-disclosure="network-link"><summary>Collega il tracciato alla via ufficiale</summary><p class="explanation">Questa scheda appartiene alla rete propria e può conservare note e lavoro già da ora. Scegli un Codvia solo dopo aver verificato che il tracciato corrisponde alla via ufficiale. ${s.needsReview ? "Per un tratto senza nome, questa associazione abilita anche l’acquisizione." : ""}</p><form id="network-link-form"><label for="network-official">Via dell'inventario ufficiale</label><input id="network-official" list="network-official-options" required placeholder="Nome della via e Codvia"><datalist id="network-official-options">${snapshot.streets
            .filter((s) => s.catalogKind !== "network" && !s.needsReview)
            .map(
              (s) =>
                `<option value="${escape(`${s.name} · Codvia ${s.id}`)}"></option>`,
            )
            .join(
              "",
            )}</datalist><div class="actions"><button type="submit" ${disabled}>Conferma associazione</button><button type="button" data-cancel>Annulla</button></div></form><p class="explanation">L'associazione aggiunge il tracciato alla via. Letture, operazioni e annotazioni precedenti restano conservate.</p></details>`,
        );
        $("network-link-form").oninput = (event) =>
          markDirty(event.currentTarget);
        $("network-link-form").onsubmit = safe(async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          if (dirtyForms.size > 1)
            return feedback(
              "Salva o annulla le altre modifiche prima di associare il tracciato.",
              true,
            );
          const official = snapshot.streets.find(
            (s) =>
              s.catalogKind !== "network" &&
              `${s.name} · Codvia ${s.id}` === $("network-official").value,
          );
          if (!official)
            return feedback("Scegli una voce completa con Codvia.", true);
          await api.bindNetwork({ networkId: s.id, officialId: official.id });
          saved(form);
          await choose(official.id);
          feedback(
            "Tracciato associato. Lo storico precedente resta nella scheda.",
          );
        });
      }
      for (const memory of detail.linkedNotes || [])
        $("street-tools").insertAdjacentHTML(
          "beforeend",
          `<details data-disclosure="linked-note"><summary>Annotazioni precedenti sul tracciato</summary><p class="explanation">${escape(memory.note)}</p></details>`,
        );
    }
    if (!view.hasInventory) {
      if ($("first-associate")) $("first-associate").onclick = () => {
        $("inspector").querySelector(".street-settings").open = true;
        $("inspector").querySelector(".network-link").open = true;
        $("network-official").focus();
      };
    } else if (tab === "units") {
      const rows = unitRows();
      unitPage = Math.min(unitPage, Math.max(0, Math.ceil(rows.length / streetPageSize) - 1));
      const firstRow = unitPage * streetPageSize;
      const pageRows = rows.slice(firstRow, firstRow + streetPageSize);
      $("detail-body").innerHTML =
        `<div class="unit-toolbar" ${detail.units.length ? "" : "hidden"}><label class="unit-search-control" for="unit-search"><span class="sr-only">Cerca negli immobili</span>${icon("search")}<input id="unit-search" type="search" placeholder="Cerca civico, catasto o intestatario" value="${escape(unitSearch)}"></label><label class="unit-state-control" for="unit-filter"><span class="sr-only">Mostra immobili</span><select id="unit-filter" aria-label="Mostra immobili"><option value="">Tutti</option><option value="ready">Selezionabili (${counts.ready})</option><option value="never">Mai lavorati</option><option value="recent">Import entro 30 giorni</option><option value="aging">Lavorati da 31 a 60 giorni</option><option value="older">Lavorati da 61 a 90 giorni</option><option value="stale">Import oltre 90 giorni</option><option value="selected">Solo selezionati (${selected.size})</option></select></label>${detail.units.length ? unitFiltersHtml() : ""}</div>${rows.length ? unitTableHtml(pageRows,{escape,selected,disabled:Boolean(snapshot.activeRun),queued:new Set(snapshot.queueKeys),expandedKey:expandedUnitKey,renderDetails:unitHtml,sort:unitSort,rowMeta:u=>({disabled:!ready(u)})}) : `<div class="empty-state"><h3>${detail.units.length ? "Nessun immobile con questi filtri" : "Nessun immobile conservato"}</h3><p>${detail.units.length ? "Cambia ricerca o azzera i filtri." : "Aggiorna la lettura da SISTER."}</p>${detail.units.length ? '<button id="unit-empty-action">Azzera filtri immobili</button>' : ""}</div>`}<footer class="selection-bar" ${detail.units.length ? "" : "hidden"}><div><strong id="selection-count"></strong><span class="meta" id="selection-plan"></span></div><div class="actions"><button id="select-all" ${disabled}>Seleziona tutti</button><button id="clear-selection" class="quiet">Deseleziona</button><button id="enqueue" class="primary" ${disabled || !selected.size ? "disabled" : ""}>Aggiungi alla coda (${selected.size})</button><button id="street-open-queue" class="primary" data-open-queue hidden>Apri coda</button></div><p hidden id="selection-help"></p></footer>`;
      $("unit-filter").value = unitFilter;
      for (const id of ["unit-search", "unit-filter"])
        $(id).addEventListener(
          id === "unit-search" ? "input" : "change",
          (event) => {
            if (dirty) {
              event.target.value =
                id === "unit-search" ? unitSearch : unitFilter;
              return feedback(
                "Salva o annulla le correzioni prima di filtrare gli immobili.",
                true,
              );
            }
            if (id === "unit-search") unitSearch = event.target.value;
            else unitFilter = event.target.value;
            unitPage = 0;
            renderDetail();
          },
        );
      if ($("unit-empty-action"))
        $("unit-empty-action").onclick = () => {
          if (!detail.units.length) $("street-tools [data-operation='scan']")?.click();
          else {
            if (dirty) return feedback("Salva o annulla le correzioni prima di cambiare i filtri.", true);
            unitSearch = unitFilter = ""; unitFilters = emptyUnitFilters();
            renderDetail();
          }
        };
      $("select-all").onclick = () => {
        if (dirty)
          return feedback(
            "Salva o annulla le modifiche prima di cambiare selezione.",
            true,
          );
        for (const u of rows) if (ready(u)) selected.add(u.key);
        renderDetail();
      };
      $("clear-selection").onclick = () => {
        if (dirty)
          return feedback(
            "Salva o annulla le modifiche prima di cambiare selezione.",
            true,
          );
        selected.clear();
        renderDetail();
      };
      bindUnitFilters();
      if (rows.length > streetPageSize) {
        const pager = document.createElement("div");
        pager.className = "query-pagination";
        pager.innerHTML = '<button>Precedente</button><span class="meta" role="status"></span><button>Successiva</button>';
        pager.children[1].textContent = (firstRow + 1) + "–" + (firstRow + pageRows.length) + " di " + rows.length;
        pager.firstElementChild.disabled = unitPage === 0;
        pager.lastElementChild.disabled = firstRow + pageRows.length >= rows.length;
        [pager.firstElementChild, pager.lastElementChild].forEach((button, index) => {
          button.onclick = () => {
            if (dirty) return feedback("Salva o annulla le correzioni prima di cambiare pagina.", true);
            unitPage += index === 0 ? -1 : 1;
            renderDetail();
            $("detail-body").querySelector(".unit-table-scroll")?.scrollTo(0, 0);
            const controls = $("detail-body").querySelectorAll(".query-pagination button:not(:disabled)");
            controls[index === 0 ? 0 : controls.length - 1]?.focus();
          };
        });
        $("detail-body").querySelector(".selection-bar").before(pager);
      }
      $("enqueue").onclick = safe(async () => {
        if (dirty) return feedback("Salva o annulla le modifiche prima di aggiungere alla coda.", true);
        const count = await api.enqueue({ keys: detail.units.filter(u=>selected.has(u.key)&&ready(u)).map(u=>u.key), streetId: selectedStreet });
        selected.clear(); await refresh(); feedback(`${count} immobili aggiunti alla coda.`);
      });
      $("detail-body").querySelectorAll('[data-unit-sort]').forEach(button=>{button.onclick=()=>{
        if(dirty)return feedback('Salva o annulla le correzioni prima di ordinare.',true);
        const key=button.dataset.unitSort;unitSort=nextUnitSort(unitSort,key);unitPage=0;renderDetail();
        $("detail-body").querySelector('.unit-table-scroll').scrollTop=0;
        $("detail-body").querySelector(`[data-unit-sort="${key}"]`)?.focus({preventScroll:true});
      };});
      $("detail-body").querySelectorAll('[data-unit-open]').forEach(button => {
        button.onclick = () => {
          if(dirty)return feedback("Salva o annulla le correzioni prima di aprire un altro immobile.",true);
          const key=button.dataset.unitOpen;
          expandedUnitKey=expandedUnitKey===key?null:key;
          renderDetail();
          [...$("detail-body").querySelectorAll('[data-unit-open]')].find(b=>b.dataset.unitOpen===key)?.focus({preventScroll:true});
        };
      });
      $("detail-body").querySelectorAll('.unit-table-row').forEach(row=>{row.onclick=event=>{
        if(event.target.closest('input,label,button,a')||window.getSelection()?.toString())return;
        row.querySelector('[data-unit-open]').click();
      };});
      $("detail-body")
        .querySelectorAll("[data-unit-select]")
        .forEach((input) => {
          input.onchange = () => {
            if (dirty) {
              input.checked = selected.has(input.dataset.unitSelect);
              return feedback(
                "Salva o annulla le modifiche prima di cambiare selezione.",
                true,
              );
            }
            input.checked
              ? selected.add(input.dataset.unitSelect)
              : selected.delete(input.dataset.unitSelect);
            if (unitFilter === "selected") renderDetail();
            else updateSelection();
            input.closest(".unit").dataset.selected = String(input.checked);
          };
        });
      $("detail-body")
        .querySelectorAll("[data-authorize-key]")
        .forEach((button) => {
          button.onclick = () => {
            if (dirty)
              return feedback(
                "Salva o annulla le modifiche prima di scegliere il collaudo.",
                true,
              );
            testFilter = detail.units.find(
              (u) => u.key === button.dataset.authorizeKey,
            ).source.fullAddress;
            $("test-settings").click();
          };
        });
      updateSelection();
      wireUnitEditors($("detail-body"), detail.units, { api, safe, markDirty, saved, feedback,
        afterSave: async key => { selected.delete(key); await refresh(); },
        cancel: form => { dirtyForms.delete(form); dirty = Boolean(dirtyForms.size); draftStatus(); }
      });

    } else if (tab === "quarantine") {
      $("detail-body").innerHTML = quarantineHtml(detail.quarantine || [], escape, date);
      wireQuarantine($("detail-body"), detail.quarantine || []);
    } else {
      $("detail-body").innerHTML =
        `<h3>Operazioni della via</h3><ul class="runs-list">${
          [...detail.runs]
            .reverse()
            .map(
              (run) =>
                `<li class="run-item"><strong>${escape(operations[run.operation])}</strong><p>${escape(runStates[run.state])} · ${run.operation === "apply" ? Object.keys(run.imports || {}).length + " lavorazioni verificate su " + run.total : run.handled + " immobili"}</p>${run.operation === 'scan' && (run.reusedKeys?.length || run.portfolioKeys?.length) ? `<p class="meta">${run.reusedKeys?.length || 0} riutilizzati dalla memoria · ${run.portfolioKeys?.length || 0} trovati nei portafogli</p>` : ''}<p class="meta">${date(run.startedAt)}${run.endedAt ? ` → ${date(run.endedAt)}` : ""}</p><p class="meta">${escape(optionsSummary(run))}</p>${run.error ? `<p class="explanation">${escape(run.error)}</p>` : ""}</li>`,
            )
            .join("") ||
          '<li class="explanation">Nessuna operazione su questa via.</li>'
        }</ul><h3>Diario</h3><ul class="timeline">${
          [...detail.events]
            .reverse()
            .map(
              (e) =>
                `<li><p>${escape(e.text)}</p><span class="meta">${date(e.at)}</span></li>`,
            )
            .join("") ||
          '<li class="explanation">Il diario conserva operazioni e annotazioni.</li>'
        }</ul>`;
      if (detail.history?.length)
        $("detail-body").insertAdjacentHTML(
          "beforeend",
          `<details class="archive-details" data-disclosure="legacy-history"><summary>Lavorazioni precedenti (${detail.history.length})</summary><p class="explanation">Prove recuperate dal worker precedente. I vecchi checkpoint restano nel loro archivio; la presenza attuale richiede un nuovo confronto.</p><ul class="runs-list">${detail.history.map((h) => `<li class="run-item"><strong>${escape(h.street || "Acquisizione precedente")}</strong><p>${escape({ completed: "Conclusa", paused: "Sospesa", saved: "Acquisizione conservata", needs_review: "Da verificare" }[h.status] || "Stato precedente da verificare")}</p><p class="meta">${date(h.at)} · ${h.acquired} righe nella lavorazione<br>${h.imported} import precedenti conclusi · ${h.issues.length} righe da verificare</p></li>`).join("")}</ul></details>`,
        );
    }
    $("inspector").querySelectorAll("[data-cancel]")
      .forEach((button) => {
        button.onclick = () => {
          const form = button.closest("form");
          form.reset();
          form.querySelector(".local-error")?.remove();
          dirtyForms.delete(form);
          dirty = Boolean(dirtyForms.size);
          draftStatus();
          if (!dirty) renderDetail();
        };
      });
    $("inspector").querySelectorAll("[data-operation]")
      .forEach((button) => {
        button.onclick = safe(() => operate(button.dataset.operation));
      });
    if ($("resume"))
      $("resume").onclick = safe(async () => {
        if (dirty)
          return feedback(
            "Salva o annulla le modifiche prima di riprendere il processo.",
            true,
          );
        await api.start({
          streetId: selectedStreet,
          operation: paused.operation,
          selected: paused.itemKeys,
          resumeId: paused.id,
        });
        await refresh();
      });
    bindOperationOptions("scan");
    $("inspector").querySelectorAll("[data-open-queue]").forEach(button => { button.onclick = safe(() => queuePanel.open()); });
    modalProgress();
    draftStatus();
    labelIcons($("inspector"));
    notifyRunIssue(detail.runs.at(-1));
    if (state) restore($("inspector"), state);
  }
  function unitHtml(u) {
    return unitRecordHtml(u, { escape, date, detailsOnly: true, selected: selected.has(u.key), selectionDisabled: Boolean(snapshot.activeRun) || snapshot.queueKeys.includes(u.key), editDisabled: Boolean(snapshot.activeRun), allowTestChoice: !snapshot.operational, footer: snapshot.queueKeys.includes(u.key) ? '<span class="status icon-label">' + icon("layers") + 'In coda</span>' : "" });
  }

  function updateSelection() {
    if (!$("enqueue")) return;
    const records = detail.units.filter(u => selected.has(u.key)), visible = new Set(unitRows().map(u => u.key));
    const fresh = records.filter(ready), hidden = records.filter(u => !visible.has(u.key)).length;
    $("selection-count").textContent = `${unitRows().length !== detail.units.length ? `${unitRows().length} di ${detail.units.length} immobili · ` : ""}${selected.size} selezionati`;
    $("selection-plan").textContent = hidden ? `${hidden} selezionati fuori dai filtri` : "";
    $("enqueue").disabled = !fresh.length || Boolean(snapshot.activeRun);
    const queued = detail.units.filter(u => snapshot.queueKeys.includes(u.key)).length;
    $("enqueue").hidden = !fresh.length && queued > 0;
    $("street-open-queue").hidden = Boolean(fresh.length) || !queued;
    $("street-open-queue").innerHTML = `${icon("layers")}Apri coda (${snapshot.queueCount})`;
    const steps = $("street-actionbar").querySelectorAll(".workflow-steps li");
    const stage = queued && !fresh.length ? 2 : 1;
    steps.forEach((item, i) => { item.removeAttribute("aria-current"); item.dataset.done = String(i < stage); if (i === stage) item.setAttribute("aria-current", "step"); });
    $("enqueue").innerHTML = `${icon("layers")}Aggiungi alla coda (${fresh.length})`;
    $("clear-selection").disabled = !selected.size; $("clear-selection").hidden = !selected.size;
    $("unit-filter").querySelector('[value="selected"]').textContent = `Solo selezionati (${selected.size})`;
    $("selection-help").textContent = "L’aggiunta conserva la selezione nella coda. L’import si avvia dal pulsante Coda sulla mappa.";
  }

  function modalProgress() {
    if (!$("detail-run")) return;
    const run = snapshot.activeRun;
    $("detail-run").hidden = !run;
    if (!run) return;
    const street = snapshot.streets.find((s) => s.id === run.streetId);
    progressContent($("detail-run"), run, street, "detail-pause");
  }
  function progressContent(root, run, street, id) {
    if (root.dataset.run !== run.id) {
      root.dataset.run = run.id;
      root.innerHTML = `<div><strong></strong><p></p><progress aria-label="Avanzamento dell’operazione"></progress></div><button id="${id}">${run.operation === "apply" ? "Interrompi lavoro" : "Pausa"}</button>`;
      $(id).onclick = safe(async () => {
        await api.pause();
        feedback(
          run.operation === "apply" ? "Interruzione richiesta. Ogni successo resta registrato; gli altri immobili restano in coda." : "Pausa richiesta. L’avanzamento viene conservato al prossimo punto sicuro.",
        );
      });
    }
    root.querySelector("strong").textContent = run.waiting ? "In attesa di recupero" : operations[run.operation];
    root.querySelector("p").textContent =
      run.waiting ? `${run.waiting} Riprovo automaticamente; puoi interrompere il lavoro.` : `${street?.name || "Via in lavorazione"} · ${run.handled}${run.total === null ? "" : ` / ${run.total}`} immobili · ${Object.keys(run.skipped || {}).length} accantonati`;
    const progress = root.querySelector("progress");
    if (run.total) {
      progress.max = run.total;
      progress.value = run.handled;
    } else progress.removeAttribute("value");
  }
  async function operate(operation) {
    if (dirty)
      return feedback(
        "Salva o annulla le modifiche prima di avviare il processo.",
        true,
      );
    const form = $(`options-${operation}`);
    if (form && !form.checkValidity()) {
      form.closest("details").open = true;
      form.reportValidity();
      return;
    }
    await api.start({
      settings: operation === "scan" ? optionsForStreet() : undefined,
      streetId: selectedStreet,
      operation,
      selected: operation === "scan" ? [] : [...selected],
    });
    await refresh();
  }
  let refreshTask = null, refreshAgain = false;
  function refresh() {
    if (refreshTask) { refreshAgain = true; return refreshTask; }
    refreshTask = (async () => {
      do { refreshAgain = false; await refreshOnce(); } while (refreshAgain && viewVisible);
    })().finally(() => { refreshTask = null; });
    return refreshTask;
  }
  async function refreshOnce() {
    const currentRequest = ++request;
    const requestedStreet = selectedStreet;
    const [next, memory] = await Promise.all([api.snapshot(snapshot?.streetVersion), api.syncStatus()]);
    const mapChanged = Boolean(next.streets);
    next.streets ??= snapshot?.streets ?? [];
    const dataChanged = !snapshot || next.revision !== snapshot.revision || next.presentationRevision !== snapshot.presentationRevision || next.minute !== snapshot.minute;
    const runChanged = next.activeRun?.id !== snapshot?.activeRun?.id;
    const streetOpen = requestedStreet && $("detail-dialog").open && $("inspector").classList.contains("street-inspector");
    const nextDetail = streetOpen && (dataChanged || !detail || detail.street.id !== requestedStreet) ? await api.detail(requestedStreet) : detail;
    if (currentRequest !== request || requestedStreet !== selectedStreet) return;
    snapshot = next;
    detail = nextDetail;
    notifyRunIssue(detail?.runs.at(-1));
    $("archive-error").hidden = true;
    if (streetOpen && nextDetail && dataChanged && selected.size) {
      const available = new Set(nextDetail.units.map(unit => unit.key));
      for (const key of selected) if (!available.has(key)) selected.delete(key);
    }
    document.body.classList.toggle("integrated", Boolean(snapshot.integrated));
    $("open-browser").hidden =
      !snapshot.integrated || snapshot.origin !== "live";
    $("test-settings").hidden = snapshot.origin !== "live" || snapshot.operational;
    $("notice").hidden = Boolean(snapshot.operational);
    document.body.classList.toggle("operational", Boolean(snapshot.operational));
    $("cloud-memory").hidden = !memory.configured;
    $("sync-now").hidden = !memory.configured;
    const online = memory.environment === "online";
    const conflictCount = memory.conflicts?.length || 0;
    $("memory-review").hidden = !conflictCount;
    $("memory-review").textContent = `Rivedi modifiche concorrenti (${conflictCount})`;
    $("cloud-memory").textContent = online
      ? memory.error
        ? "Sincronizzazione da verificare"
        : conflictCount
          ? `Modifiche da confrontare (${conflictCount})`
        : memory.syncing
          ? "Salvataggio…"
          : memory.pending
            ? "Modifiche in attesa"
            : memory.checkedAt ? "Questa postazione è sincronizzata" : "Verifica sincronizzazione…"
      : "Sincronizzazione";
    $("cloud-memory").title =
      memory.error ||
      (online
        ? "Le modifiche di questa postazione sono confermate online. Un PC spento o senza rete invia le proprie modifiche quando il Worker torna aperto e connesso."
        : "Memoria condivisa locale");
    if (memory.error) feedback(memory.error, true, { deduplicate: true });
    $("memory-pull").textContent = online
      ? "Recupera archivio online"
      : "Recupera archivio condiviso";
    $("memory-pull").hidden = online;
    $("memory-push").textContent = online ? "Sincronizza ora" : "Invia modifiche locali";
    $("memory-title").textContent = online
      ? "Memoria online"
      : "Memoria condivisa di prova";
    $("memory-description").textContent = online
      ? "Un unico archivio per tutte le postazioni. Le modifiche vengono inviate dopo le azioni e durante le lavorazioni; ogni 15 secondi ricevi gli aggiornamenti degli altri PC. Le nuove lavorazioni richiedono una sincronizzazione riuscita e una sola postazione alla volta. Se la rete manca durante il lavoro, la lavorazione si mette in pausa e i dati locali restano conservati. Se lo stesso dato è stato modificato in due modi, entrambe le proposte sono conservate per il confronto."
      : "Archivio nell'ambiente locale separato. Un conflitto conserva le tue modifiche e richiede un confronto.";
    if (memory.configured)
      $("memory-date").textContent =
        memory.error ||
        (memory.syncing
          ? "Salvataggio in corso…"
          : memory.pending
            ? "Modifiche locali in attesa di sincronizzazione."
            : memory.checkedAt
              ? `Revisione condivisa: ${memory.revision ?? "—"} · Ultimo controllo online: ${date(memory.checkedAt)}${memory.syncedAt ? ` · Ultimo aggiornamento condiviso: ${date(memory.syncedAt)}` : ""}`
              : "Non ancora sincronizzata");
    $("quarantine-open").textContent = `Quarantena (${snapshot.quarantineCount || 0})`;
    $("history-review").hidden = !snapshot.historyIssues;
    $("history-review").textContent =
      `Storico da associare (${snapshot.historyIssues || 0})`;
    $("environment").textContent =
      snapshot.origin === "simulation"
        ? "Laboratorio locale · simulazione"
        : snapshot.operational
          ? "Worker V2"
          : "Worker V2 · collaudo reale";
    $("notice").textContent =
      snapshot.origin === "simulation"
        ? "Le vie sono reali. Immobili e gestionale sono simulati; il lavoro di prova resta conservato in questo laboratorio."
        : "Profilo di prova separato. Le scritture sono limitate alle identità catastali concordate; consulta il piano prima di applicare.";
    renderProgress();
    modalProgress();
    if (!dataChanged && !runChanged && !next.error) {
      if (queuePanel.active) queuePanel.refreshProgress();
      return;
    }
    if (mapChanged) {
      const present = new Set(
        snapshot.streets.filter((s) => s.geometry).map((s) => s.id),
      );
      for (const [id, layer] of layers)
        if (!present.has(id)) {
          layer.remove();
          layers.delete(id);
        }
      for (const street of snapshot.streets)
        if (street.geometry) {
          const geometryKey = JSON.stringify(street.geometry),
            previous = layers.get(street.id);
          if (previous) {
            if (previous.geometryKey !== geometryKey) {
              previous.clearLayers();
              previous.addData(street.geometry);
              previous.geometryKey = geometryKey;
              previous.percentLabel = undefined;
              previous.zoneGeometryKey = zoneShapes.length ? undefined : geometryKey + "|" + zoneRevision;
              previous.zoneEmpty = false;
              previous.paintKey = undefined;
            }
            continue;
          }
          const layer = L.geoJSON(street.geometry, {
            style: {
              color: colors().never,
              ...stroke,
              lineCap: "round",
            },
            bubblingMouseEvents: false,
          });
          layer.geometryKey = geometryKey;
          if (!zoneShapes.length) layer.zoneGeometryKey = geometryKey + "|" + zoneRevision;
          layer.on("mouseover", () => {
            highlight(street.id, true);
          });
          layer.on("mousemove", () => {
            if (highlightedId !== street.id)
              highlight(street.id, true);
          });
          layer.on("mouseout", () => {
            highlight(street.id, false);
          });
          layer.on("click", (event) =>
            showPreview(
              snapshot.streets.find((s) => s.id === street.id),
              map.latLngToContainerPoint(event.latlng),
            ),
          );
          layers.set(street.id, layer);
          layer.addTo(map);
        }
      streetSearch.refresh();
      paint();
    }
    $("queue-count").textContent = snapshot.queueCount;
    if (!dirty && $("detail-dialog").open) {
      if (quarantineView) await showQuarantine();
      else if (networkView) showNetworkSetup();
      else if (testsView) await showTestSettings();
      else if (historyView) await showHistoryReview();
      else if (queuePanel.active) await queuePanel.refresh();
      else if (queryPanel.active) await queryPanel.refresh();
      else renderDetail();
    }
    if (mapChanged && hoverId && hoverPoint && !$("hover").hidden) {
      const street = snapshot.streets.find((s) => s.id === hoverId);
      if (street) showPreview(street, hoverPoint, false);
      else hidePreview();
    }
    labelIcons(document);
    if (snapshot.error) feedback(snapshot.error, true, { deduplicate: true });
    else if (!memory.error) toast.reset();
  }
  $("refresh").onclick = safe(async () => {
    $("tools").open = false;
    await refresh();
  });
  $("open-browser").onclick = safe(async () => {
    const result = await api.openBrowser();
    feedback(
      result.alreadyOpen
        ? "Chrome di lavoro è già aperto. Verifica l’accesso a SISTER e Tecnocloud."
        : "Chrome di lavoro aperto. Accedi a SISTER e Tecnocloud prima di acquisire o confrontare.",
    );
  });
  $("detail-refresh").onclick = safe(refresh);
  function wireQuarantine(root, items) {
    root.querySelectorAll("[data-quarantine-street]").forEach(button => {
      button.onclick = safe(() => choose(button.dataset.quarantineStreet));
    });
    root.querySelectorAll("[data-quarantine-edit]").forEach(form => {
      form.oninput = () => markDirty(form);
      form.querySelector("[data-quarantine-cancel]").onclick = () => { form.reset(); saved(form); };
      form.onsubmit = safe(async event => {
        event.preventDefault();
        const item = items.find(q => q.id === form.dataset.quarantineEdit), data = new FormData(form);
        const owners = (item.editableSource || item.source).owners.map((owner, i) => ({ ...owner,
          fullName: String(data.get(`name-${i}`)), taxCode: String(data.get(`cf-${i}`)),
          sharePercentage: String(data.get(`share-${i}`)).trim() ? Number(data.get(`share-${i}`)) : null }));
        await api.correct({ key: item.unitKey, note: item.unitNote, correction: { address: String(data.get("address")), category: String(data.get("category")), owners } });
        saved(form); await refresh();
        feedback("Correzione conservata. L’immobile torna in lavorazione quando i dati sono validi.");
      });
    });
  }
  async function showQuarantine() {
    const items = await api.quarantine();
    if (!quarantineView || dirty) return;
    const state = remember($("inspector"));
    $("inspector").innerHTML = quarantineHtml(items, escape, date);
    wireQuarantine($("inspector"), items); restore($("inspector"), state); labelIcons($("inspector"));
  }
  $("quarantine-open").onclick = safe(async () => {
    if (dirty) return feedback("Salva o annulla le modifiche prima di aprire la quarantena", true);
    quarantineView = true; networkView = testsView = historyView = false;
    selectedStreet = null; detail = null; renderedContext = null;
    $("inspector").classList.remove("street-inspector");
    openDialog("Quarantena immobili"); await showQuarantine();
  });
  $("network-setup").onclick = () => {
    if (dirty)
      return feedback(
        "Salva o annulla le modifiche prima di aprire la rete.",
        true,
      );
    quarantineView = false;
    networkView = true;
    historyView = false;
    testsView = false;
    $("tools").open = false;
    openDialog("Rete del territorio");
    showNetworkSetup();
  };
  function showNetworkSetup() {
    $("inspector").classList.remove("street-inspector");
    renderedContext = null;
    const streets = snapshot.streets,
      paths = streets.filter((s) => s.geometry),
      unworked = paths.filter((s) => s.status === "unseen");
    $("inspector").innerHTML =
      `<header class="detail-header"><span class="eyebrow">Setup del territorio</span><h2>Rete delle vie</h2><p class="explanation">Le schede nascono dalla rete di vie, prima delle acquisizioni. Passa sul tracciato per illuminarlo, clicca e scegli Apri scheda per aprire il dossier e registra il lavoro da lì.</p></header><div class="detail-content"><dl class="network-summary"><dt>Vie ufficiali censite</dt><dd>${snapshot.network.official}</dd><dt>Tracciati apribili sulla mappa</dt><dd>${paths.length}</dd><dt>Tracciati ancora da lavorare</dt><dd>${unworked.length}</dd><dt>Associazioni alla via confermate</dt><dd>${snapshot.network.linked}</dd></dl><div class="actions"><button class="primary" data-network-scope="unseen">Apri vie da lavorare</button><button data-network-scope="network">Tracciati da associare</button><button data-network-scope="official">Inventario ufficiale</button><button data-network-scope="all">Tutta la rete</button></div><p class="explanation">Ogni voce ha già una scheda privata. I tratti senza nome conservano il proprio identificativo e possono essere collegati esplicitamente alla via ufficiale. Gli omonimi restano distinti.</p><p class="explanation">${streets.filter((s) => !s.geometry).length} voci ufficiali attendono ancora un tracciato verificato. La loro scheda si apre dalla ricerca anche senza geometria.</p></div>`;
    $("inspector")
      .querySelectorAll("[data-network-scope]")
      .forEach((button) => {
        button.onclick = () => {
          const scope = button.dataset.networkScope;
          closeDialog();
          streetSearch.showScope(scope);
        };
      });
  }
  $("sync-now").onclick = safe(async () => {
    if(dirty)throw new Error("Salva o annulla le modifiche prima di sincronizzare.");
    if(syncBusy || snapshot.activeRun)throw new Error("Attendi la fine della lavorazione: durante il lavoro la sincronizzazione è automatica.");
    syncBusy=true;$("sync-now").disabled=true;
    try{feedback("Sincronizzazione in corso…");const result=await api.sync("push");await refresh();feedback(`Archivio sincronizzato · revisione ${result.revision}`);}
    finally{syncBusy=false;$("sync-now").disabled=false;}
  });
  $("cloud-memory").onclick = () => {
    if (dirty)
      return feedback(
        "Salva o annulla le modifiche prima di sincronizzare.",
        true,
      );
    $("memory-result").textContent = "";
    $("memory-dialog").showModal();
  };
  $("memory-close").onclick = () => {
    if (!syncBusy) $("memory-dialog").close();
  };
  $("memory-review").onclick = safe(async () => { await api.syncReview(); await refresh(); });
  $("memory-dialog").addEventListener("cancel", (event) => {
    if (syncBusy) event.preventDefault();
  });
  for (const [id, direction] of [
    ["memory-push", "push"],
    ["memory-pull", "pull"],
  ])
    $(id).onclick = async () => {
      if (syncBusy || snapshot.activeRun) {
        $("memory-result").textContent =
          "Attendi la fine dell’operazione in corso prima di sincronizzare manualmente.";
        return;
      }
      syncBusy = true;
      $("memory-result").textContent = "Sincronizzazione in corso…";
      for (const button of $("memory-dialog").querySelectorAll("button"))
        button.disabled = true;
      try {
        const result = await api.sync(direction);
        $("memory-result").textContent = result.changed
          ? direction === "push"
            ? "Memoria condivisa aggiornata."
            : "Memoria recuperata. La copia locale precedente è conservata."
          : "Gli archivi coincidono già.";
        await refresh();
      } catch (error) {
        $("memory-result").textContent = messageOf(error);
      } finally {
        syncBusy = false;
        for (const button of $("memory-dialog").querySelectorAll("button"))
          button.disabled = false;
      }
    };
  $("test-settings").onclick = safe(async () => {
    if (dirty)
      return feedback(
        "Salva o annulla le modifiche prima di scegliere le prove.",
        true,
      );
    networkView = false;
    quarantineView = false;
    testsView = true;
    historyView = false;
    $("tools").open = false;
    openDialog("Schede di prova");
    await showTestSettings();
  });
  async function showTestSettings() {
    $("inspector").classList.remove("street-inspector");
    renderedContext = null;
    const next = await api.testSettings();
    if (!testsView || dirty || !next.live) return;
    const state = remember($("inspector"));
    testConfig = next;
    testSelected.clear();
    next.selected.forEach((key) => testSelected.add(key));
    $("inspector").innerHTML =
      `<header class="detail-header"><span class="eyebrow">Profilo separato</span><h2>Autorizzazioni al collaudo</h2><p class="explanation">Scegli gli immobili su cui autorizzi la prova. Solo questi immobili e i loro intestatari potranno essere scritti. Il salvataggio di questa scelta non modifica il gestionale.</p><label class="sr-only" for="test-search">Cerca schede di prova</label><input id="test-search" type="search" placeholder="Indirizzo, catasto o intestatario…" value="${escape(testFilter)}"></header><div class="detail-content tests-content"><form id="tests-form"><p id="test-count" class="meta"></p><div id="test-records"></div><div class="tests-controls"><label class="check-label"><input id="test-create" type="checkbox" ${next.allowCreate ? "checked" : ""}>Consenti anche nuove schede</label><p class="explanation">Se non selezionato, sono ammessi solo gli aggiornamenti di immobili già presenti. Ogni applicazione richiede un confronto nuovo e la conferma del piano.</p><label class="check-label"><input id="test-consent" type="checkbox">Autorizzo il collaudo sulle schede selezionate e sui loro intestatari.</label><div class="actions"><button id="test-save" class="primary">Salva scelta</button><button id="test-revoke" type="button">Disabilita scritture</button><button id="test-cancel" type="button">Annulla modifiche</button></div><p class="explanation">Per acquisire e confrontare, apri Chrome di lavoro e accedi a SISTER e Tecnocloud.</p></div></form></div>`;
    $("test-search").oninput = (event) => {
      testFilter = event.target.value;
      testLimit = 30;
      renderTestRecords();
    };
    $("tests-form").onchange = (event) => markDirty(event.currentTarget);
    $("test-cancel").onclick = safe(async () => {
      saved($("tests-form"));
      await showTestSettings();
    });
    $("test-revoke").onclick = safe(async () => {
      await api.configureTests({
        keys: [],
        allowCreate: false,
        confirmed: false,
      });
      saved($("tests-form"));
      await refresh();
      feedback("Scritture disabilitate nel profilo di prova");
    });
    $("tests-form").onsubmit = safe(async (event) => {
      event.preventDefault();
      if (testSelected.size && !$("test-consent").checked)
        return feedback("Conferma il collaudo sulle schede selezionate.", true);
      const result = await api.configureTests({
        keys: [...testSelected],
        allowCreate: $("test-create").checked,
        confirmed: $("test-consent").checked,
      });
      saved($("tests-form"));
      await refresh();
      feedback(
        result.selected
          ? `${result.selected} schede di prova autorizzate`
          : "Scritture disabilitate",
      );
    });
    renderTestRecords();
    restore($("inspector"), state);
  }
  function renderTestRecords() {
    const state = remember($("test-records"));
    const needle = testFilter.trim().toLocaleLowerCase("it");
    const rows = testConfig.records
      .filter(
        (r) =>
          testSelected.has(r.key) ||
          `${r.address} ${r.key} ${r.owners.map((o) => `${o.fullName} ${o.taxCode}`).join(" ")}`
            .toLocaleLowerCase("it")
            .includes(needle),
      )
      .sort(
        (a, b) =>
          Number(testSelected.has(b.key)) - Number(testSelected.has(a.key)),
      );
    $("test-count").textContent =
      `${qty(testSelected.size, "scheda selezionata", "schede selezionate")} · ${qty(testConfig.selected.length, "autorizzata", "autorizzate")} · ${Math.min(rows.length, testLimit)} visibili su ${rows.length} risultati · massimo 10 schede autorizzabili`;
    $("test-records").innerHTML =
      rows
        .slice(0, testLimit)
        .map(
          (r) =>
            `<article class="unit"><label class="check-label"><input type="checkbox" data-test-key="${escape(r.key)}" ${testSelected.has(r.key) ? "checked" : ""} ${r.eligible ? "" : "disabled"}><strong>${escape(r.address)}</strong></label><p class="identity">F ${escape(r.cadastral.sheet)} · P ${escape(r.cadastral.parcel)} · S ${escape(r.cadastral.subaltern)}</p>${r.reason ? `<p class="reason">${escape(r.reason)}</p>` : ""}<details data-disclosure="test:${escape(r.key)}"><summary>Intestatari autorizzati con questa scheda</summary>${r.owners.map((o) => `<p>${escape(o.fullName)}<br><span class="mono">${escape(o.taxCode)}</span></p>`).join("")}</details></article>`,
        )
        .join("") ||
      '<p class="explanation">Nessuna scheda con questa ricerca. Acquisisci una via o correggi i dati incompleti prima di sceglierla.</p>';
    if (rows.length > testLimit) {
      $("test-records").insertAdjacentHTML(
        "beforeend",
        '<button type="button" class="load-more" id="more-tests">Mostra altre schede</button>',
      );
      $("more-tests").onclick = () => {
        testLimit += 30;
        renderTestRecords();
      };
    }
    restore($("test-records"), state);
    $("test-records")
      .querySelectorAll("[data-test-key]")
      .forEach((input) => {
        input.onchange = () => {
          if (input.checked && testSelected.size >= 10) {
            input.checked = false;
            return feedback(
              "Scegli al massimo dieci schede per il collaudo.",
              true,
            );
          }
          if (input.checked) testSelected.add(input.dataset.testKey);
          else testSelected.delete(input.dataset.testKey);
          $("test-consent").checked = false;
          markDirty($("tests-form"));
          renderTestRecords();
        };
      });
  }
  $("history-review").onclick = safe(async () => {
    if (dirty)
      return feedback(
        "Salva o annulla le modifiche prima di aprire lo storico.",
        true,
      );
    networkView = false;
    testsView = false;
    quarantineView = false;
    historyView = true;
    $("tools").open = false;
    openDialog("Storico da associare");
    await showHistoryReview();
  });
  async function showHistoryReview() {
    $("inspector").classList.remove("street-inspector");
    renderedContext = null;
    const rows = await api.historyReview();
    if (!historyView) return;
    const state = remember($("inspector"));
    historyRows = rows;
    $("inspector").innerHTML =
      `<header class="detail-header"><span class="eyebrow">Recupero dello storico</span><h2>Associazioni dello storico</h2><p class="explanation">${rows.filter((r) => r.canAssociate).length} righe richiedono una via; ${rows.filter((r) => !r.canAssociate).length} restano escluse o incomplete. Nessuna scrittura nel gestionale.</p><label class="sr-only" for="history-search">Cerca nello storico</label><input id="history-search" type="search" placeholder="Cerca indirizzo o catasto…" value="${escape(historyFilter)}"></header><div class="detail-content" id="history-items"></div>`;
    $("history-search").oninput = (event) => {
      if (dirty) {
        event.target.value = historyFilter;
        return;
      }
      historyFilter = event.target.value;
      historyLimit = 50;
      renderHistoryRows();
    };
    renderHistoryRows();
    restore($("inspector"), state);
  }
  function renderHistoryRows() {
    const needle = historyFilter.trim().toLocaleLowerCase("it");
    const rows = historyRows.filter((r) =>
      `${r.address || ""} ${r.cadastral?.sheet || ""} ${r.cadastral?.parcel || ""} ${r.cadastral?.subaltern || ""}`
        .toLocaleLowerCase("it")
        .includes(needle),
    );
    $("history-items").innerHTML =
      `<p class="meta">${rows.length} righe da controllare</p>${
        rows
          .slice(0, historyLimit)
          .map(
            (r) =>
              `<article class="unit"><h3>${escape(r.address || "Indirizzo non disponibile")}</h3>${r.cadastral ? `<p class="identity">F ${escape(r.cadastral.sheet)} · P ${escape(r.cadastral.parcel)} · S ${escape(r.cadastral.subaltern)}</p>` : ""}<p class="reason">${escape(r.reason)}</p>${r.canAssociate ? `<button data-associate="${escape(r.propertyId)}">Associa a una via</button>` : '<p class="explanation">Conservata come evidenza della raccolta originale.</p>'}</article>`,
          )
          .join("") ||
        '<p class="explanation">Nessuna riga con questa ricerca.</p>'
      }`;
    if (rows.length > historyLimit) {
      $("history-items").insertAdjacentHTML(
        "beforeend",
        '<button class="load-more" id="more-history">Mostra altre righe</button>',
      );
      $("more-history").onclick = () => {
        if (dirty)
          return feedback("Salva o annulla l’associazione aperta.", true);
        historyLimit += 50;
        renderHistoryRows();
      };
    }
    $("history-items")
      .querySelectorAll("[data-associate]")
      .forEach((button) => {
        button.onclick = () => {
          if (dirty)
            return feedback("Salva o annulla l’associazione aperta.", true);
          const row = historyRows.find(
            (r) => r.propertyId === button.dataset.associate,
          );
          button.closest("article").insertAdjacentHTML(
            "beforeend",
            `<form id="association-form"><div class="field"><label for="history-street">Via dell'inventario<input id="history-street" list="history-street-options" required placeholder="Nome della via e Codvia"></label><datalist id="history-street-options">${snapshot.streets
              .filter((s) => s.catalogKind !== "network" && !s.needsReview)
              .map(
                (s) =>
                  `<option value="${escape(`${s.name} · Codvia ${s.id}`)}"></option>`,
              )
              .join(
                "",
              )}</datalist></div><p class="explanation">La scelta associa questa riga alla via selezionata. Controlla il Codvia quando più vie hanno lo stesso nome.</p><div class="actions"><button class="primary">Conferma associazione</button><button type="button" id="cancel-association">Annulla</button></div></form>`,
          );
          dirty = true;
          draftStatus();
          $("history-search").disabled = true;
          $("cancel-association").onclick = () => {
            dirty = false;
            draftStatus();
            $("history-search").disabled = false;
            renderHistoryRows();
          };
          $("association-form").onsubmit = safe(async (event) => {
            event.preventDefault();
            const chosen = snapshot.streets.find(
              (s) => `${s.name} · Codvia ${s.id}` === $("history-street").value,
            );
            if (!chosen)
              return feedback(
                "Scegli una voce completa dell’inventario, con Codvia.",
                true,
              );
            await api.associate({
              propertyId: row.propertyId,
              streetId: chosen.id,
            });
            dirty = false;
            draftStatus();
            await refresh();
            feedback("Associazione conservata nel laboratorio");
          });
          $("history-street").focus();
        };
      });
  }
  $("home").onclick = () => map.setView([41.11, 16.69], 15);
  let refreshTimer;
  api.onChange(() => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (viewVisible) refresh().catch((error) => feedback(error.message, true));
    }, 250);
  });
  setInterval(() => {
    if (viewVisible && document.visibilityState === "visible" && !syncBusy)
      refresh().catch((error) => feedback(error.message, true));
  }, 60000);
  window.addEventListener("focus", () => {
    if (viewVisible && snapshot && !syncBusy)
      refresh().catch((error) => feedback(error.message, true));
  });
  function archiveFailure(error) {
    streetSearch.fail(messageOf(error));
  }
  $("retry-archive").onclick = safe(async () => {
    try {
      await refresh();
    } catch (error) {
      archiveFailure(error);
    }
  });
  document.addEventListener("click", (event) => {
    if (!$("tools").contains(event.target)) $("tools").open = false;
    $("inspector").querySelectorAll('.street-settings[open],.unit-filter-panel[open],.queue-tools[open]').forEach(popup=>{
      if(!popup.contains(event.target))popup.open=false;
    });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && $("tools").open) {
      $("tools").open = false;
      $("tools").querySelector("summary").focus();
    }
  });
  const queryPanel = createQueryPanel({ api, escape, feedback, notifyRunIssue, snapshot: () => snapshot, refresh, openQueue: () => queuePanel.open(),
    open: async () => { if (dirty) { feedback("Salva o annulla le modifiche prima di aprire le query.", true); return false; } selectedStreet = null; detail = null; renderedContext = null; quarantineView = networkView = historyView = testsView = false; $("inspector").classList.remove("street-inspector"); $("inspector").innerHTML = ""; $("detail-dialog").scrollTop = 0; openDialog("Query immobili"); return true; },
    openUnit: async unit => { if (!unit.streetIds.length) return feedback("Associa questo immobile a una via dallo storico prima di lavorarlo.", true); await choose(unit.streetIds[0]); expandedUnitKey=unit.key; unitPage=Math.max(0,Math.floor(unitRows().findIndex(row=>row.key===unit.key)/streetPageSize)); renderDetail(); const panel=document.getElementById(`unit-panel-${unit.key}`); if(panel){panel.querySelector('[data-disclosure$=":record"]').open=true;panel.scrollIntoView({block:"nearest"});} }
  });
  const queuePanel = createQueuePanel({ api, escape, date, feedback, safe, markDirty, saved, remember, restore, progressContent, notifyRunIssue,
    snapshot: () => snapshot, dirty: () => dirty, refresh,
    cancel: form => { dirtyForms.delete(form); dirty = Boolean(dirtyForms.size); draftStatus(); },
    open: async () => { if (dirty) { feedback("Salva o annulla le modifiche prima di aprire la coda.", true); return false; } selectedStreet = null; detail = null; renderedContext = null; quarantineView = networkView = historyView = testsView = false; $("inspector").classList.remove("street-inspector"); $("inspector").innerHTML = ""; $("detail-dialog").scrollTop = 0; openDialog("Coda immobili"); return true; }
  });
  createSisterBulk({api, escape, snapshot: () => snapshot});
  map.createPane('work-areas');map.getPane('work-areas').style.zIndex='350';map.getPane('work-areas').style.pointerEvents='none';
  const workAreaLayer=L.layerGroup().addTo(map);
  createZoneDirectory({api,escape,
    canOpen:()=>{if(dirty){feedback('Salva o annulla le modifiche prima di aprire le zone.',true);return false;}return true;},
    openStreet:id=>choose(id).catch(error=>feedback(error.message,true)),
    filterStreets:ids=>{zoneStreetFilter=ids?new Set(ids):null;if(snapshot)paint();},
    showAreas:areas=>{zoneShapes=areas;zoneRevision++;workAreaLayer.clearLayers();for(const area of areas)L.geoJSON(area.geometry,{pane:'work-areas',interactive:false,style:{color:area.color,weight:2,fillOpacity:.06},onEachFeature:(_feature,layer)=>layer.bindTooltip(escape(area.name))}).addTo(workAreaLayer);},
    fitArea:area=>{if(!area)return;const bounds=L.geoJSON(area.geometry).getBounds(),width=map.getSize().x,panel=$('zone-streets-dialog').getBoundingClientRect().width;if(bounds.isValid())map.fitBounds(bounds,{paddingTopLeft:[30,30],paddingBottomRight:[Math.min(panel+30,Math.max(30,width-300)),30],maxZoom:16});}
  });
  createNewsMap({ L, map, api, escape, feedback, openCivic: (streetId, civic) =>
    queryPanel.open({ streetIds: [streetId], civic }),
  });

  $("queue-manager").onclick = safe(() => queuePanel.open());
  $("query-manager").onclick = safe(() => queryPanel.open());
  refresh().catch(archiveFailure);
})();
