import { ImportV2Error } from "./errors.js";
import { canonicalEmail, canonicalPhone, canonicalTaxCode, splitSourcePersonName } from "./identity.js";
import type { SourceOwner } from "./model.js";
import { parseShare } from "../core/normalize.js";

const start = "[Comproprietari SISTER]";
const end = "[Fine comproprietari SISTER]";
const percentage = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 6, useGrouping: false });
const oneLine = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
const showShare = (share: number | null) => share == null || !Number.isFinite(share) ? "Non rilevata" : percentage.format(share) + "%";

export function cadastralOwnerBlock(owners: SourceOwner[], primaryTaxCode: string): string | null {
  const groups = new Map<string, SourceOwner[]>();
  for (const owner of owners) {
    const taxCode = canonicalTaxCode(owner.taxCode);
    if (taxCode && taxCode === primaryTaxCode) continue;
    const key = taxCode || owner.sourcePersonId;
    const group = groups.get(key) ?? [];
    group.push(owner);
    groups.set(key, group);
  }
  if (!groups.size) return null;
  const paragraphs = [...groups.values()].map(group => {
    const owner = group[0]!;
    const names = [...new Set(group.map(row => oneLine(row.fullName)).filter(Boolean))];
    const taxCode = canonicalTaxCode(owner.taxCode);
    const rights = [...new Set(group.flatMap(row => {
      if (row.ownershipParts?.length) return row.ownershipParts.map(part => {
        const share = parseShare(part.shareOriginal);
        const detail = share.percentage === null ? oneLine(share.original) || "Non rilevata"
          : `${showShare(share.percentage)} (${share.original})`;
        return `${oneLine(part.rightType) || "Non rilevato"} · ${detail}`;
      });
      return [`${oneLine(row.rightType) || "Non rilevato"} · ${showShare(row.sharePercentage)}`];
    }))];
    const lines = [`Nome e cognome: ${names.join(" · ") || "Non rilevato"}`, `Codice fiscale: ${taxCode || "Non rilevato"}`];
    if (group.length === 1) lines.push(`Quota: ${showShare(owner.sharePercentage)}`);
    if (group.length === 1 && !owner.ownershipParts?.length) lines.push("Diritto: " + (oneLine(owner.rightType) || "Non rilevato"));
    else lines.push("Diritti e quote:", ...rights);
    if (names.length === 1) {
      try {
        const { firstName, lastName } = splitSourcePersonName(names[0]!, taxCode);
        lines.push(`Nome: ${firstName} · Cognome: ${lastName}`);
      } catch (error) {
        // The acquired full name remains available when the fiscal code does not prove a split.
        if (!(error instanceof ImportV2Error) || error.kind !== "invalid_source") throw error;
      }
    }
    const optionalFields: Array<[string, string[]]> = [
      ["Data di nascita", group.map(row => oneLine(row.birthDate).replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3/$2/$1"))],
      ["Luogo di nascita", group.map(row => oneLine(row.birthPlace))],
      ["Provincia di nascita", group.map(row => oneLine(row.birthProvince).toUpperCase())],
      ["Telefoni", group.flatMap(row => (row.contacts?.phones ?? []).map(canonicalPhone))],
      ["Email", group.flatMap(row => (row.contacts?.emails ?? []).map(canonicalEmail))],
    ];
    for (const [label, values] of optionalFields) {
      const distinct = [...new Set(values.filter(Boolean))];
      if (distinct.length) lines.push(`${label}: ${distinct.join(" · ")}`);
    }
    return lines.join("\n");
  });
  return [start, paragraphs.join("\n--------------------\n"), end].join("\n");
}

export function mergeCadastralOwnerNotes(current: string, block: string): string {
  const first = current.indexOf(start), last = current.indexOf(end);
  if (first === -1 && last === -1) return current.trim() ? current + "\n\n" + block : block;
  if (first < 0 || last < first || current.indexOf(start, first + start.length) !== -1 || current.indexOf(end, last + end.length) !== -1) {
    throw new ImportV2Error("Note catasto: delimitazione del riepilogo SISTER da verificare", "verification_failed");
  }
  return current.slice(0, first) + block + current.slice(last + end.length);
}
