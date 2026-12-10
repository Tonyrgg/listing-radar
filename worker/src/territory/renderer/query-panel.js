import { createFilterPicker } from "./filter-picker.js";
import { labelIcons } from "./icons.js";
import { isBrowserWarning } from "./toast.js";
import { unitHeadingHtml, unitRecordHtml } from "./unit-card.js";
import { unitTableHtml } from "./unit-table.js";
import { wireOwnerCopy } from "./unit-owners.js";
/* Explicit combinations over acquired records. The main process revalidates every selection. */
export function createQueryPanel(context) {
  const { api, escape, feedback } = context, $ = id => document.getElementById(id);
  let pickers = {}, catalog, result = null, query = {}, selected = new Set(), page = 0, street = null, grouped = true, detailVersion = 0, generation = 0, loading = false;
  let flashRunId = null, launchingFlash = false;
  const options = (rows, chosen = []) => rows.map(([id, label]) => `<option value="${escape(id)}" ${chosen.includes(id) ? "selected" : ""}>${escape(label)}</option>`).join("");
  const values = id => pickers[id].values();
  const safely = action => async event => { try { await action(event); } catch (error) { feedback(error.message, true); } };
  const active = () => Boolean($("detail-dialog").open && $("query-form"));
  function read() { return { zoneIds: values("q-zones"), streetIds: values("q-streets"), ownerTaxCodes: values("q-owners"), localities: values("q-localities"), categories: values("q-categories"), floors: values("q-floors").map(Number), imports: $("q-imports").value, civic: $("q-civic").value.trim(), olderThanDays: $("q-age").value === "" ? null : Number($("q-age").value) }; }
  const signature = q => JSON.stringify(Object.entries(q).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, Array.isArray(value) ? [...value].map(String).sort() : value]));
  const stale = () => Boolean(result && signature(read()) !== signature(result.query));
  function draftChanged() {
    const changed = stale();
    $("q-draft").hidden = !changed;
    $("query-filter-status").hidden = !changed;
    $("query-results").dataset.stale = String(changed);
    if (result) renderResults();
  }
  async function preview(preserve = false, selectAll = false) {
    if (!active()) return;
    const current = ++generation;
    if (!preserve) { query = read(); selected.clear(); page = 0; street = null; closeDetail(); Object.values(pickers).forEach(p => p.close()); }
    loading = true; $("q-preview").disabled = true; $("query-results").setAttribute("aria-busy", "true");
    if (result) renderResults();
    else $("query-results").innerHTML = '<p role="status">Ricerca nell’archivio…</p>';
    try {
      let next = await api.queryPage({ query, page, streetId: grouped ? street : null, selectAll });
      if (current !== generation || !active()) return;
      if (grouped && !next.groups.some(group => group.id === street) && next.groups.length) {
        street = next.groups[0].id;
        next = await api.queryPage({ query, page: 0, streetId: street, selectAll });
        if (current !== generation || !active()) return;
      }
      result = next;
      page = next.page;
      if (selectAll) next.selectedKeys.forEach(key => selected.add(key));
      next.units.filter(unit => !unit.queueable).forEach(unit => selected.delete(unit.key));
      $("query-results").dataset.stale = String(stale());
      $("q-draft").hidden = !stale();
      $("query-filter-status").hidden = !stale();
    } catch (error) {
      if (current === generation && active() && !result) $("query-results").textContent = "Ricerca non disponibile. Riprova dai filtri.";
      throw error;
    } finally {
      if (current === generation && active()) {
        loading = false; $("q-preview").disabled = false; $("query-results").setAttribute("aria-busy", "false");
        if (result) renderResults();
      }
    }
  }
  function renderResults() {
    const focus = document.activeElement;
    const focusKey = focus?.dataset?.querySelect;
    const running = context.snapshot()?.activeRun, busy = Boolean(running) || loading, changed = stale(), queued = new Set(context.snapshot()?.queueKeys || []), fresh = [...selected].filter(key => !queued.has(key)), canEnqueue = fresh.length > 0;
    const paused = [...result.runs].reverse().find(r => r.operation !== "apply" && ["paused", "failed"].includes(r.state));
    const flashRun = result.runs.find(r => r.id === flashRunId);
    $("query-run").innerHTML = running?.query ? `<section class="run-item" role="status"><strong>${running.operation === "compare" ? "Confronto" : "Applicazione"} in corso</strong><p>${running.handled}/${running.total ?? "?"} immobili · ${running.selectionScope?.length ?? 1} vie</p><button id="q-pause">Metti in pausa</button></section>` : paused ? `<section class="run-item"><strong>Selezione conservata: ${paused.handled}/${paused.total} immobili</strong><p class="explanation">${escape(isBrowserWarning(paused.error || "") ? "Avanzamento conservato. Riprendi dopo aver aperto il browser di lavoro." : paused.error || "L’operazione può essere ripresa con la selezione e le opzioni iniziali.")}</p><button id="q-resume" ${busy ? "disabled" : ""}>${paused.operation === "compare" ? "Riprendi confronto" : "Apri coda"}</button></section>` : "";
    if ($("q-pause")) $("q-pause").onclick = safely(async () => { await api.pause(); await preview(true); });
    if (flashRun && !running) {
      const message = flashRun.error || flashRun.issue || (flashRun.state === "completed" ? "Import flash completato" : "Import flash interrotto");
      $("query-run").insertAdjacentHTML("afterbegin", `<p class="run-item" role="status">${escape(message)}</p>`);
    }
    if ($("q-resume")) $("q-resume").onclick = safely(async () => { if (paused.operation === "apply") return context.openQueue(); await api.start({ streetId: paused.streetId, operation: paused.operation, resumeId: paused.id, selected: [] }); await preview(true); });
    const table = result.units.length ? unitTableHtml(result.units, {
      escape, selected, disabled: busy || changed, queued, showAddress: !grouped || !street,
      showSorting: false, selectAttribute: "query-select", openAttribute: "query-open", queryRows: true,
      rowMeta: unit => ({ disabled: !unit.queueable })
    }) : '<p class="explanation">Nessun risultato. Modifica i filtri o acquisisci nuove vie.</p>';
    const rangeStart = result.page * result.size + 1, rangeEnd = rangeStart - 1 + result.units.length;
    const streetSelect = grouped && result.groups.length ? '<label>Via <select id="q-street-view">' +
      options(result.groups.map(group => [group.id, [group.name, group.locality, group.count].filter(Boolean).join(" · ")]), [street]) + '</select></label>' : "";
    $("query-results").innerHTML = `<div class="query-results-heading"><h3>${result.archiveTotal} immobili trovati</h3><div class="actions"><button id="q-select-all" ${busy || changed || !result.total ? "disabled" : ""}>${grouped ? "Seleziona disponibili nella via" : "Seleziona tutti i disponibili"}</button><button id="q-clear" class="quiet" ${!selected.size ? "disabled" : ""}>Deseleziona</button></div></div><div class="query-view-controls"><button id="q-group" aria-pressed="${grouped}" ${loading?"disabled":""}>Per via</button><button id="q-all" aria-pressed="${!grouped}" ${loading?"disabled":""}>Tabella trasversale</button>${streetSelect}</div>${table}<div class="query-pagination"><button id="q-prev" ${loading || !page ? "disabled" : ""}>Precedente</button><span class="meta" role="status">${result.total ? `${rangeStart}–${rangeEnd} di ${result.total}` : "0 risultati"}</span><button id="q-next" ${loading || rangeEnd >= result.total ? "disabled" : ""}>Successiva</button></div><div class="query-actions"><span class="meta">${selected.size} selezionati</span><button id="q-compare" ${busy || changed || !selected.size ? "disabled" : ""}>Confronta selezionati</button><button id="q-enqueue" class="primary" ${busy || changed || !canEnqueue ? "disabled" : ""}>Aggiungi alla coda (${fresh.length})</button></div>`;
    if (focusKey) [...$("query-results").querySelectorAll("[data-query-select]")].find(input => input.dataset.querySelect === focusKey)?.focus({ preventScroll: true });
    $("q-select-all").onclick = safely(() => preview(true, true));
    $("q-clear").onclick = () => { selected.clear(); renderResults(); };
    const changeView = async next => { if (grouped === next) return; grouped = next; page = 0; await preview(true); $(next ? "q-group" : "q-all").focus(); };
    $("q-group").onclick = safely(() => changeView(true));
    $("q-all").onclick = safely(() => changeView(false));
    if ($("q-street-view")) {
      $("q-street-view").disabled = loading;
      $("q-street-view").onchange = safely(async event => { street = event.target.value; page = 0; await preview(true); $("q-street-view")?.focus(); });
    }
    for (const [id, direction] of [["q-prev", -1], ["q-next", 1]]) $(id).onclick = safely(async () => {
      page += direction;
      await preview(true);
      ($(id).disabled ? $(direction > 0 ? "q-prev" : "q-next") : $(id)).focus();
    });
    $("query-results").querySelectorAll("[data-query-select]").forEach(input => {
      input.onchange = () => { input.checked ? selected.add(input.dataset.querySelect) : selected.delete(input.dataset.querySelect); renderResults(); };
    });
    $("query-results").querySelectorAll("[data-query-open]").forEach(button => { button.onclick = safely(() => openDetail(button.dataset.queryOpen)); });
    $("q-compare").onclick = safely(async () => {
      if (loading || stale()) return feedback("Aggiorna i risultati prima di procedere", true);
      await api.start({ query: result.query, operation: "compare", selected: [...selected] });
      feedback("Confronto avviato sugli immobili selezionati"); await preview(true);
    });
    $("q-enqueue").onclick = safely(async () => {
      if (loading || stale()) return feedback("Aggiorna i risultati prima di procedere", true);
      const added = await api.enqueue({ keys: fresh }); selected.clear();
      await context.refresh();
      feedback(`${added} immobili aggiunti alla coda`);
    });
    labelIcons($("inspector"));
    context.notifyRunIssue(result.runs.at(-1));
  }
  function closeDetail() {
    detailVersion++;
    const panel = $("query-unit-detail");
    if (panel) { panel.hidden = true; panel.replaceChildren(); }
  }
  async function openDetail(key) {
    const current = ++detailVersion, panel = $("query-unit-detail");
    panel.hidden = false;
    panel.innerHTML = '<header><strong>Scheda immobile</strong><button id="q-close-detail">Chiudi</button></header><p role="status">Caricamento della scheda…</p>';
    $("q-close-detail").onclick = () => { closeDetail(); document.querySelector(`[data-query-open="${CSS.escape(key)}"]`)?.focus(); };
    $("q-close-detail").focus();
    let unit;
    try { unit = await api.unitDetail(key); }
    catch (error) {
      if (current === detailVersion && panel.isConnected) panel.querySelector("[role=status]").textContent = "Scheda non disponibile. Chiudi e riprova.";
      throw error;
    }
    if (current !== detailVersion || !panel.isConnected || !active()) return;
    const date = value => value ? new Date(value).toLocaleString("it-IT") : "—";
    panel.lastElementChild.remove();
    panel.insertAdjacentHTML("beforeend", unitHeadingHtml(unit, escape) + unitRecordHtml(unit, { escape, date, detailsOnly: true, editDisabled: true }) +
      '<div class="actions"><button id="q-unit-street">Apri nella scheda della via</button></div>');
    wireOwnerCopy(panel, { api, feedback, safe: safely });
    if (!unit.streetIds.length) $("q-unit-street").disabled = true;
    $("q-unit-street").onclick = safely(async () => { closeDetail(); await context.openUnit(unit); });
    const matches = unit.source.owners.filter(owner => {
      const code = owner.taxCode.trim().toUpperCase();
      return /^[A-Z0-9]{16}$/.test(code) && (!result.query.ownerTaxCodes.length || result.query.ownerTaxCodes.includes(code));
    });
    if (unit.canWrite && matches.length > 1) {
      panel.querySelector(".actions:last-child").insertAdjacentHTML("afterend", '<p class="meta">Filtra per un intestatario per usare Import flash.</p>');
    }
    if (unit.canWrite && matches.length === 1 && !context.snapshot()?.queueKeys?.includes(key)) {
      const owner = matches[0];
      panel.querySelector(".actions:last-child").insertAdjacentHTML("beforeend", `<button id="q-flash" class="primary">Import flash · ${escape(owner.fullName)}</button>`);
      $("q-flash").onclick = safely(async () => {
        if (loading || stale() || launchingFlash || context.snapshot()?.activeRun || context.snapshot()?.queueKeys?.includes(key)) return;
        launchingFlash = true;
        $("q-flash").disabled = true;
        try {
          flashRunId = await api.start({ query: result.query, operation: "apply", selected: [key], flashOwner: owner.taxCode.trim().toUpperCase() });
          if (flashRunId) { closeDetail(); feedback("Import flash avviato"); }
        } finally {
          launchingFlash = false;
          if ($("q-flash")) $("q-flash").disabled = false;
          if (active()) await preview(true);
        }
      });
    }
  }
  function fill(next) {
    for (const [field, id] of [["zoneIds","q-zones"],["streetIds","q-streets"],["ownerTaxCodes","q-owners"],["categories","q-categories"],["floors","q-floors"],["localities","q-localities"]]) pickers[id].fill(next[field] || []);
    $("q-civic").value = next.civic ?? "";
    if ((next.imports && next.imports !== "any") || next.olderThanDays != null) $("q-civic").closest("form").querySelector(".query-work-filters").open = true;
    $("q-imports").value = next.imports || "any"; $("q-age").value = next.olderThanDays ?? "";
  }
  function renderZoneStreets(chosen = []) {
    const text = $("zone-street-search").value.trim().toLocaleUpperCase("it");
    $("zone-street-list").innerHTML = context.snapshot().streets.filter(s => !s.needsReview && (chosen.includes(s.id) || s.name.toLocaleUpperCase("it").includes(text))).map(s => `<label><input type="checkbox" value="${escape(s.id)}" ${chosen.includes(s.id) ? "checked" : ""}>${escape(s.name)} · ${escape(s.locality)}</label>`).join("");
  }
  async function open(initial) {
    if (!await context.open()) return;
    result = null;
    closeDetail();
    catalog = await api.queryCatalog();
    const streets = context.snapshot().streets.filter(s => !s.needsReview);
    $("inspector").innerHTML = `<div class="query-content"><div class="query-intro"><div><h2>Ricerca nell’archivio catastale</h2><span class="meta">${catalog.owners.length} proprietari distinti per codice fiscale</span></div><label class="query-saved">Combinazioni salvate<select id="q-saved"><option value="">Nuova combinazione</option>${options(catalog.saved.map(q => [q.id,q.name]))}</select></label></div><details class="query-filter-drawer"><summary>Filtri di ricerca</summary><form id="query-form"><fieldset class="query-section"><legend>Territorio</legend><div class="query-fields"><div id="q-zones"></div><div id="q-streets"></div></div><div id="q-localities" class="query-localities"></div><label>Civico esatto<input id="q-civic" maxlength="35" placeholder="Es. 45/A"></label></fieldset><fieldset class="query-section"><legend>Proprietari e immobili</legend><div id="q-owners"></div><div class="query-fields query-characteristics"><div id="q-categories"></div><div id="q-floors"></div></div></fieldset><details class="query-work-filters"><summary>Filtri di lavorazione</summary><fieldset class="query-section"><legend class="sr-only">Lavorazione</legend><div class="query-fields"><label>Stato import<select id="q-imports"><option value="any">Tutti gli immobili</option><option value="never">Mai lavorati</option><option value="imported">Con import verificato</option></select></label><label>Età minima dell’ultimo import (giorni)<input id="q-age" type="number" min="0" max="36500" placeholder="Nessun limite"></label></div></fieldset></details><div class="query-submit"><p class="meta">Più voci nello stesso filtro si sommano. I filtri diversi si combinano.</p><div class="actions"><button type="button" id="q-reset" class="quiet">Azzera filtri</button><button type="submit" id="q-preview" class="primary">Mostra immobili</button></div></div><p id="q-draft" class="query-draft" role="status" hidden>Filtri modificati. Aggiorna i risultati prima di lavorare la selezione.</p></form></details><div class="query-management"><details class="query-save"><summary>Salva combinazione</summary><div class="query-save-row"><label>Nome<input id="q-name" maxlength="80" placeholder="Es. primi piani zona centro"></label><button type="button" id="q-save">Salva query</button></div></details><details id="zone-manager"><summary>Gestisci zone di vie (${catalog.zones.length})</summary><form id="zone-form" class="query-zone-form"><div class="query-fields"><label>Zona<select id="zone-edit"><option value="">Nuova zona</option>${options(catalog.zones.map(z => [z.id,z.name]))}</select></label><label>Nome della zona<input id="zone-name" required maxlength="80"></label></div><label>Cerca vie<input id="zone-street-search" type="search" placeholder="Nome della via"></label><div id="zone-street-list" class="query-zone-streets"></div><div class="actions"><button>Salva gruppo di vie</button></div></form></details></div><p id="query-filter-status" class="query-draft" role="status" hidden>Filtri modificati. Apri i filtri per aggiornare la ricerca.</p><div id="query-run"></div><div id="query-results"></div><aside id="query-unit-detail" class="query-unit-detail" aria-label="Scheda immobile" hidden></aside></div>`;
    const rows = (items, value, label, meta) => items.map(item => ({ value: value(item), label: label(item), meta: meta?.(item) }));
    const specs = [
      ["q-zones", "Zone", "Tutte le zone", rows(catalog.zones, z => z.id, z => z.name, z => z.streetIds.length + " vie"), "Nessuna zona: crea un gruppo da Gestisci zone di vie"],
      ["q-streets", "Vie", "Tutte le vie", rows(streets, s => s.id, s => s.name, s => s.locality)],
      ["q-owners", "Proprietari", "Tutti i proprietari", rows(catalog.owners, o => o.taxCode, o => o.name, o => o.taxCode + " · " + o.properties + " immobili").map(row => ({ ...row, identity: row.value }))],
      ["q-categories", "Categorie catastali", "Tutte le categorie", rows(catalog.categories, c => c, c => c)],
      ["q-floors", "Piani", "Tutti i piani", rows(catalog.floors, String, f => f === 0 ? "Piano terra" : f < 0 ? "Interrato " + Math.abs(f) : "Piano " + f)],
      ["q-localities", "Località", "Tutto il comune", rows(["Bitonto", "Palombaio", "Mariotto"], String, String)],
    ];
    pickers = Object.fromEntries(specs.map(([id, label, allLabel, rows, emptyLabel]) => [id, createFilterPicker($(id), { label, allLabel, rows, emptyLabel, escape, onChange: draftChanged })]));
    document.querySelector("#q-floors .picker-body").insertAdjacentHTML("beforeend", '<p class="meta">Gli immobili con piano non rilevato restano esclusi da questo filtro.</p>');
    $("q-imports").onchange = draftChanged; $("q-age").oninput = draftChanged; $("q-civic").oninput = draftChanged;
    fill(initial ?? query);
    $("zone-manager").ontoggle = () => { if ($("zone-manager")?.open) renderZoneStreets([...zoneChosen]); };
    $("query-form").onsubmit = safely(async event => { event.preventDefault(); await preview(); $("query-form").closest("details").open = false; $("query-form").closest("details").querySelector("summary").focus(); });
    $("q-reset").onclick = safely(async () => { fill({}); await preview(); });
    $("q-saved").onchange = safely(async () => { const saved = catalog.saved.find(q => q.id === $("q-saved").value); if (saved) { fill(saved.query); $("q-name").value = saved.name; await preview(); } else { fill({}); $("q-name").value = ""; await preview(); } });
    $("q-save").onclick = safely(async () => { const name = $("q-name").value.trim(); if (!name) return feedback("Indica un nome per la query", true); const savedId = await api.saveQuery({ name, query: read(), ...($("q-saved").value ? { id: $("q-saved").value } : {}) }); catalog = await api.queryCatalog(); $("q-saved").innerHTML = '<option value="">Nuova combinazione</option>' + options(catalog.saved.map(q => [q.id,q.name]), [savedId]); feedback("Query conservata"); });
    let zoneChosen = new Set();
    $("zone-street-list").onchange = event => { event.target.checked ? zoneChosen.add(event.target.value) : zoneChosen.delete(event.target.value); };
    $("zone-street-search").oninput = () => renderZoneStreets([...zoneChosen]);
    $("zone-edit").onchange = () => { const zone = catalog.zones.find(z => z.id === $("zone-edit").value); zoneChosen = new Set(zone?.streetIds || []); $("zone-name").value = zone?.name || ""; renderZoneStreets([...zoneChosen]); };
    $("zone-form").onsubmit = safely(async event => { event.preventDefault(); const chosenZones = values("q-zones"), savedId = await api.saveZone({ name: $("zone-name").value, streetIds: [...zoneChosen], ...($("zone-edit").value ? { id: $("zone-edit").value } : {}) }); catalog = await api.queryCatalog(); pickers["q-zones"].setRows(rows(catalog.zones, z => z.id, z => z.name, z => z.streetIds.length + " vie")); pickers["q-zones"].fill(chosenZones); document.querySelector("#zone-manager > summary").textContent = "Gestisci zone di vie (" + catalog.zones.length + ")"; $("zone-edit").innerHTML = '<option value="">Nuova zona</option>' + options(catalog.zones.map(z => [z.id,z.name]), [savedId]); feedback("Zona conservata"); await preview(true); });
    await preview();
  }
  return {
    open,
    get active() { return active(); },
    refresh: () => {
      if (result && context.snapshot()?.activeRun) { renderResults(); return; }
      return preview(true);
    }
  };
}
