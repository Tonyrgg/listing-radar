import { ImportV2Error } from "./errors.js";
import { canonicalTaxCode } from "./identity.js";
import type { SourceOwner } from "./model.js";
import { parseShare } from "../core/normalize.js";

const start = "[Comproprietari SISTER]";
const end = "[Fine comproprietari SISTER]";
const percentage = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 6, useGrouping: false });
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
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
    const name = oneLine(owner.fullName) || "Non rilevato";
    const taxCode = canonicalTaxCode(owner.taxCode) || "Non rilevato";
    const rights = [...new Set(group.flatMap(row => {
      if (row.ownershipParts?.length) return row.ownershipParts.map(part => {
        const share = parseShare(part.shareOriginal);
        const detail = share.percentage === null ? oneLine(share.original) || "Non rilevata"
          : `${showShare(share.percentage)} (${share.original})`;
        return `${oneLine(part.rightType) || "Non rilevato"} · ${detail}`;
      });
      return [`${oneLine(row.rightType) || "Non rilevato"} · ${showShare(row.sharePercentage)}`];
    }))];
    const lines = [`Nome e cognome: ${name}`, `Codice fiscale: ${taxCode}`];
    if (group.length === 1) lines.push(`Quota: ${showShare(owner.sharePercentage)}`);
    if (group.length === 1 && !owner.ownershipParts?.length) lines.push("Diritto: " + (oneLine(owner.rightType) || "Non rilevato"));
    else lines.push("Diritti e quote:", ...rights);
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
