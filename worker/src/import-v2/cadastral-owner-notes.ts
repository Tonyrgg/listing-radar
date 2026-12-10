import { ImportV2Error } from "./errors.js";
import { canonicalEmail, canonicalPhone, canonicalTaxCode } from "./identity.js";
import type { CadastralOwnerNoteBlock, CadastralOwnerNoteRows, SourceOwner } from "./model.js";
import { parseShare } from "../core/normalize.js";

const start = "[Comproprietari SISTER]";
const end = "[Fine comproprietari SISTER]";
const limit = 500;
const percentage = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 6, useGrouping: false });
const oneLine = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
const showShare = (share: number | null) => share == null || !Number.isFinite(share) ? "" : percentage.format(share) + "%";

export function cadastralOwnerBlock(owners: SourceOwner[], primaryTaxCode: string): CadastralOwnerNoteRows | null {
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
  return { rows: [...groups.values()].map(group => {
    const names = unique(group.map(row => oneLine(row.fullName)));
    const taxCode = canonicalTaxCode(group[0]!.taxCode);
    const rights = unique(group.flatMap(row => {
      if (!row.ownershipParts?.length) {
        return [[oneLine(row.rightType), showShare(row.sharePercentage)].filter(Boolean).join(" ")];
      }
      return row.ownershipParts.map(part => {
        const share = parseShare(part.shareOriginal);
        return [oneLine(part.rightType), showShare(share.percentage) || oneLine(share.original)].filter(Boolean).join(" ");
      });
    }));
    const birthDates = unique(group.map(row => oneLine(row.birthDate).replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3/$2/$1")));
    const birthPlaces = unique(group.map(row => {
      const province = oneLine(row.birthProvince).toUpperCase();
      return [oneLine(row.birthPlace), province && "(" + province + ")"].filter(Boolean).join(" ");
    }));
    return {
      key: taxCode || group[0]!.sourcePersonId,
      main: [names.join(" / "), taxCode, rights.join(" / ")].filter(Boolean).join(" · ") || "?",
      extra: [
        [birthDates.join("/"), birthPlaces.join("/")].filter(Boolean).join(" "),
        ...unique(group.flatMap(row => (row.contacts?.phones ?? []).map(canonicalPhone))),
        ...unique(group.flatMap(row => (row.contacts?.emails ?? []).map(canonicalEmail))),
      ].filter(Boolean),
    };
  }) };
}

export function planCadastralOwnerNotes(current: string, block: CadastralOwnerNoteBlock): { value: string; omitted: number; includedOwnerKeys?: string[] } {
  const first = current.indexOf(start), last = current.indexOf(end);
  const hasBlock = first !== -1 || last !== -1;
  if (hasBlock && (first < 0 || last < first || current.indexOf(start, first + start.length) !== -1 || current.indexOf(end, last + end.length) !== -1)) {
    throw new ImportV2Error("Note catasto: delimitazione del riepilogo SISTER da verificare", "verification_failed");
  }
  const prefix = hasBlock ? current.slice(0, first) : current ? current + "\n\n" : "";
  const suffix = hasBlock ? current.slice(last + end.length) : "";
  const decorate = (body: string) => prefix + [start, body, end].join("\n") + suffix;

  // Older checkpoints contain the previous format. Keep each paragraph whole.
  if (typeof block === "string" && (prefix + block + suffix).length <= limit) {
    return { value: prefix + block + suffix, omitted: 0 };
  }
  const rows: CadastralOwnerNoteRows["rows"] = typeof block === "string"
    ? block.slice(start.length, -end.length).trim().split(/\n-{3,}\n/).map(main => ({ main, extra: [] }))
    : block.rows;
  const lines = rows.map(row => ({ text: row.main, extra: row.extra, key: row.key }));
  const keyed = rows.every(row => row.key);
  const included: typeof lines = [];
  const render = (lines: typeof included) => {
    const omitted = rows.length - lines.length;
    return decorate([...lines.map(line => line.text), ...(omitted ? ["+" + omitted + " in SISTER"] : [])].join("\n"));
  };
  if (render(lines).length <= limit) {
    included.push(...lines);
  } else {
    for (const line of lines) {
      if (render([...included, line]).length <= limit) included.push(line);
    }
  }
  if (render(included).length > limit) return { value: current, omitted: rows.length,
    ...(keyed ? { includedOwnerKeys: [] } : {}) };
  for (const line of included) {
    for (const extra of line.extra) {
      const candidate = line.text + " · " + extra;
      if (render(included).length + candidate.length - line.text.length <= limit) line.text = candidate;
    }
  }
  return { value: render(included), omitted: rows.length - included.length,
    ...(keyed ? { includedOwnerKeys: included.flatMap(row => row.key ? [row.key] : []) } : {}) };
}

export function mergeCadastralOwnerNotes(current: string, block: CadastralOwnerNoteBlock): string {
  return planCadastralOwnerNotes(current.replace(/\r\n/g, "\n"), block).value;
}
