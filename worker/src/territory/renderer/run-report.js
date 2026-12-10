import { importStageLabels } from "./current-import.js";

const phaseLabels = {
  ...importStageLabels,
  candidate_lookup: "Ricerca catastale",
  shared_preflight: "Controllo condiviso",
  item_finalize: "Registrazione dell’esito",
};
const seconds = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 1 });

export function reportControl(run, escape) {
  return `<details class="queue-history" data-disclosure="run-report-${escape(run.id)}" data-run-report="${escape(run.id)}">
    <summary>Esiti per immobile</summary><div data-report-body></div>
  </details>`;
}

export function wireRunReports(root, { api, escape, safe, busy, onRetry }) {
  root.querySelectorAll("[data-run-report]").forEach(details => {
    const body = details.querySelector("[data-report-body]"), runId = details.dataset.runReport;
    let loaded = false;
    async function load(page) {
      body.innerHTML = '<p class="meta" role="status">Caricamento degli esiti…</p>';
      let report;
      try { report = await api.runReport({ runId, page }); }
      catch {
        body.innerHTML = '<p role="alert">Esiti non disponibili.</p><button data-load-report>Riprova a caricare</button>';
        body.querySelector("[data-load-report]").onclick = () => void load(page);
        return;
      }
      if (!body.isConnected) return;
      loaded = true;
      const { count, pageSize, retryCount, rows } = report;
      if (!rows.length) { body.textContent = "Nessun immobile in questa lavorazione."; return; }
      body.innerHTML = `
        ${retryCount ? `<button data-prepare-retry class="primary" ${busy ? "disabled" : ""}>Riprova solo i recuperabili (${retryCount})</button>` : ""}
        <div class="run-report-scroll" tabindex="0" role="region" aria-label="Esiti della lavorazione">
          <table class="run-report-table">
            <thead><tr><th scope="col">Immobile</th><th scope="col">Esito</th><th scope="col">Fase più lenta</th><th scope="col">Prossima azione</th></tr></thead>
            <tbody>${rows.map(row => `<tr><th scope="row">${escape(row.address)}</th><td><strong>${escape(row.status)}</strong>${row.reason ? `<p class="meta">${escape(row.reason)}</p>` : ""}</td><td>${row.slowest ? `${escape(phaseLabels[row.slowest.stage] || "Fase registrata")}<br><span class="meta">${seconds.format(row.slowest.durationMs / 1000)} s</span>` : '<span class="meta">Tempo non disponibile</span>'}</td><td>${escape(row.next || "—")}</td></tr>`).join("")}</tbody>
          </table>
        </div>
        ${count > pageSize ? `<div class="query-pagination"><button data-report-prev ${page === 0 ? "disabled" : ""}>Precedente</button><span class="meta" role="status">${page * pageSize + 1}–${Math.min((page + 1) * pageSize, count)} di ${count}</span><button data-report-next ${(page + 1) * pageSize >= count ? "disabled" : ""}>Successiva</button></div>` : ""}`;
      const retry = body.querySelector("[data-prepare-retry]");
      if (retry) retry.onclick = safe(async () => {
        retry.disabled = true;
        try { await onRetry(runId); }
        finally { if (retry.isConnected) retry.disabled = Boolean(busy); }
      });
      body.querySelector("[data-report-prev]")?.addEventListener("click", () => void load(page - 1));
      body.querySelector("[data-report-next]")?.addEventListener("click", () => void load(page + 1));
    }
    details.addEventListener("toggle", () => { if (details.open && !loaded) void load(0); });
    if (details.open) void load(0);
  });
}
