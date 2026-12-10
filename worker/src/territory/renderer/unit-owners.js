export function unitOwnersHtml(unit, escape) {
  const notes = unit.ownerNotes, owners = unit.source.owners ?? [];
  const omitted = notes?.omitted ? `<p class="meta">${notes.omitted} intestatari rimasti nel Worker per il limite di Note Catasto.</p>` : "";
  const rows = owners.map(owner => {
    const key = owner.taxCode?.trim().toUpperCase() || owner.sourcePersonId;
    const placement = notes?.primaryTaxCode === key ? "Principale nel CRM" : notes?.included?.includes(key)
      ? "Presente in Note Catasto" : notes?.included && notes.planned.includes(key) ? "Solo nel Worker" : "";
    const facts = [
      ["Codice fiscale", owner.taxCode],
      ["Diritto e quota", owner.ownershipParts?.length
        ? owner.ownershipParts.map(part => [part.rightType, part.shareOriginal].filter(Boolean).join(" ")).join(" · ")
        : [owner.rightType, owner.sharePercentage == null ? "" : `${owner.sharePercentage}%`].filter(Boolean).join(" · ")],
      ["Nascita", [owner.birthDate, owner.birthPlace, owner.birthProvince].filter(Boolean).join(" · ")],
      ["Telefono", owner.contacts?.phones?.join(" · ")],
      ["Email", owner.contacts?.emails?.join(" · ")],
    ].filter(([, value]) => value);
    return `<li><div class="owner-name"><strong>${escape(owner.fullName || "Nome non disponibile")}</strong>${placement ? `<span class="status">${placement}</span>` : ""}</div>
      <dl class="unit-owner-facts">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl>
      <button type="button" class="quiet" data-copy-owner="${escape(owner.sourcePersonId)}" data-owner-unit="${escape(unit.key)}" aria-label="Copia dati di ${escape(owner.fullName)}">Copia dati</button></li>`;
  });
  return `${omitted}<section class="unit-owners" aria-label="Intestatari acquisiti"><ul>${rows.join("") || '<li class="meta">Nessun intestatario acquisito</li>'}</ul></section>`;
}

export function wireOwnerCopy(root, { api, safe, feedback }) {
  root.querySelectorAll("[data-copy-owner]").forEach(button => {
    button.onclick = safe(async () => {
      await api.copyUnitOwner({ key: button.dataset.ownerUnit, ownerId: button.dataset.copyOwner });
      feedback("Dati dell’intestatario copiati.");
    });
  });
}
