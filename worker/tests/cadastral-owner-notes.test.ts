import { describe, expect, it } from "vitest";

import { planCadastralOwnerNotes } from "../src/import-v2/cadastral-owner-notes.js";

describe("Note Catasto", () => {
  const firstOwner = "Verdi Luca · VRDLCU82B02A893X · Proprietà 30%";
  const secondOwner = "Bianchi Laura · BNCLRA86C03A893V · Nuda proprietà 15%";
  const block = { rows: [
    { main: firstOwner, extra: ["02/02/1982 Bitonto (BA)", "luca@example.test"] },
    { main: secondOwner, extra: [] },
  ] };

  it("uses the full 500 characters for identities before adding optional details", () => {
    const essential = planCadastralOwnerNotes("", { rows: block.rows.map(row => ({ ...row, extra: [] })) }).value;
    const manual = "a".repeat(500 - essential.length - 2);
    const result = planCadastralOwnerNotes(manual, block);
    expect(result).toEqual({ value: manual + "\n\n" + essential, omitted: 0 });
    expect(planCadastralOwnerNotes(result.value, block)).toEqual(result);
  });

  it("reports overflow without cutting off a fiscal code or discarding manual text", () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ main: `${i + 1} ${firstOwner}`, extra: [] }));
    const previous = "Testo prima\n\n[Comproprietari SISTER]\nRiepilogo precedente\n[Fine comproprietari SISTER]\nTesto dopo";
    const result = planCadastralOwnerNotes(previous, { rows });
    expect(result.value.length).toBeLessThanOrEqual(500);
    const saved = result.value.split("\n").filter(line => /^\d+ /.test(line));
    expect(saved).toEqual(rows.slice(0, saved.length).map(row => row.main));
    expect(result.omitted).toBe(20 - saved.length);
    expect(result.value).toContain(`+${result.omitted} in SISTER`);
    expect(result.value.startsWith("Testo prima\n\n")).toBe(true);
    expect(result.value.endsWith("\nTesto dopo")).toBe(true);
    expect(planCadastralOwnerNotes(result.value, { rows })).toEqual(result);
  });

  it("keeps a full manual note and reports every owner as omitted", () => {
    const manual = "a".repeat(500);
    expect(planCadastralOwnerNotes(manual, block)).toEqual({ value: manual, omitted: 2 });
  });

  it("reads a saved legacy checkpoint and replaces only its delimited text", () => {
    const legacy = "[Comproprietari SISTER]\nNome e cognome: Verdi Luca\n[Fine comproprietari SISTER]";
    const current = "Testo manuale\n\n" + legacy;
    expect(planCadastralOwnerNotes(current, legacy)).toEqual({ value: current, omitted: 0 });
    const result = planCadastralOwnerNotes(current, block);
    expect(result.value).toContain(firstOwner);
    expect(result.value).not.toContain("Nome e cognome:");
  });
});
