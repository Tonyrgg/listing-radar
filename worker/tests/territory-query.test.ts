import { matchNewsPins, newsCivic } from "../src/territory/news-pins.js";
import { comparePinUnit } from "../src/territory/pin-candidates.js";
import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TerritoryStore } from "../src/territory/store.js";
import { TerritoryApplication } from "../src/territory/application.js";
import { SimulationProvider } from "../src/territory/providers.js";
import { effectiveSource, type Street } from "../src/territory/model.js";
import { queryCatalog, queryUnitKeys } from "../src/territory/query.js";
import { unitMemory } from "../src/territory/unit-memory.js";
import type { SourceProperty } from "../src/import-v2/model.js";

const street = (id: string): Street => ({ id, name: `Via ${id}`, sisterName: `VIA ${id}`, locality: id === "b" ? "Mariotto" : "Bitonto", geometry: null, geometryEvidence: null, needsReview: false });
const streets = [street("a"), street("b")], directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(d => rm(d, { recursive: true, force: true }))); });
async function setup() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "territory-query-")); directories.push(directory);
  const store = await TerritoryStore.open(directory, streets);
  let breakApply = false, broken = false, phase = "";
  const routes: [string, string][] = [];
  class Provider extends SimulationProvider {
    beginOperation(operation: string) { phase = operation; }
    override async candidates(s: Street, source: SourceProperty) {
      routes.push([s.id, source.cadastral.parcel]);
      if (breakApply && !broken && phase === "apply" && s.id === "b") { broken = true; throw new Error("Portale interrotto"); }
      return super.candidates(s, source);
    }
  }
  const app = new TerritoryApplication(store, new Provider(store, 0));
  for (const s of streets) { await app.start(s.id, "scan"); await app.waitForIdle(); }
  return { directory, store, app, routes, failOnce: () => { breakApply = true; } };
}
describe("query combinate e zone di vie", () => {
  it("sposta soltanto le informazioni aggiornate quando la mappa è già visibile", async () => {
    const { app, store } = await setup();
    const first = app.snapshotForRenderer();
    expect(first.streets?.length).toBe(2);
    expect(app.snapshotForRenderer(first.streetVersion).streets).toBeNull();
    await store.change(state => { state.memories.a!.attention = true; });
    const next = app.snapshotForRenderer(first.streetVersion);
    expect(next.streetVersion).not.toBe(first.streetVersion);
    expect(next.streets?.find(street => street.id === "a")?.attention).toBe(true);
  });
  it("pagina proiezioni leggere, separa le vie e aggiorna la selezionabilità dopo l'accodamento", async () => {
    const { app, store } = await setup();
    const samples = Object.values(store.read().units).filter(unit => unit.streetIds.includes("a"));
    await store.change(state => {
      for (let index = 0; index < 52; index++) {
        const unit = structuredClone(samples[0]!);
        unit.key = "unit-" + index;
        state.units[unit.key] = unit;
      }
    });
    const first = app.queryPage({}, 0, "a", true);
    const second = app.queryPage({}, 1, "a", false);
    expect(first.units).toHaveLength(50);
    expect(second.units.length).toBeGreaterThan(0);
    expect(new Set([...first.units, ...second.units].map(unit => unit.key)).size).toBe(first.total);
    expect(first.archiveTotal).toBeGreaterThan(first.total);
    expect(first.units[0]).not.toHaveProperty("observations");
    expect(first.units[0]!.source.owners[0]).not.toHaveProperty("taxCode");
    expect(app.queryPage({}, 0, "b", false).units.every(unit => !first.units.some(row => row.key === unit.key))).toBe(true);
    const key = samples.find(unit => first.selectedKeys.includes(unit.key))!.key;
    await app.enqueue([key]);
    expect(app.queryPage({}, 0, "a", true).selectedKeys).not.toContain(key);
  });
  it("ordina le unità dello stesso civico con piano e vani confrontabili", async () => {
    const { app } = await setup();
    const { source } = app.detail("a").units[0]!;
    const listing = { floor: "1° piano", rooms: 4 };
    const unit = { ...source, category: "A/3", fullAddress: "Via a n. 16 Piano 1", consistency: "4 vani" };
    expect(comparePinUnit(listing, unit)).toMatchObject({ score: 100, floors: [1], rooms: 4 });
    expect(comparePinUnit(listing, { ...unit, consistency: null })).toMatchObject({ score: 85, rooms: null });
    expect(comparePinUnit(listing, { ...unit, fullAddress: "Via a n. 16 Piano 2", consistency: "6 vani" })).toMatchObject({ score: 30 });
    expect(comparePinUnit(listing, { ...unit, category: "C/6", consistency: "4" })).toMatchObject({ rooms: null });
    expect(newsCivic("16/A")).toBe("16A");
    expect(newsCivic("Via a 16")).toBeNull();
  });
  it("trova il civico dell’annuncio completo nelle acquisizioni della via con nome esteso", async () => {
    const { store, app } = await setup();
    const source = app.detail("a").units[0]!;
    const wrongCivic = app.detail("a").units[1]!;
    await app.correct(source.key, { address: "Via Borgo San Francesco n. 20 Piano 3" }, "");
    await app.correct(wrongCivic.key, { address: "Via Borgo San Francesco n. 20/A Piano 3" }, "");
    await store.change(state => {
      Object.assign(state.streets.find(s => s.id === "a")!, {
        name: "Via Borgo San Francesco", sisterName: "VIA BORGO SAN FRANCESCO", catalogKind: "network",
      });
      state.streets.push(
        { ...street("1177"), name: "VIA BORGO S. FRANCESCO", sisterName: "VIA BORGO S FRANCESCO", catalogKind: "official" },
        { ...street("1178"), name: "I TRAV. BORGO S. FRANCESCO", sisterName: "I TRAV BORGO S FRANCESCO", catalogKind: "official" },
      );
    });
    const state = store.read();
    const pin = { title: "Borgo San Francesco 20, Bitonto", street: "Borgo San Francesco 20, Bitonto",
      civics: ["20"], precision: "address" as const, latitude: 41, longitude: 16 };
    const [matched] = matchNewsPins([pin], state);
    expect(matched).toMatchObject({ streetId: "a", streetIds: ["a", "1177"], matches: [{ civic: "20", count: 1 }] });
    const query = { streetIds: matched!.streetIds, civic: "20" };
    expect(queryUnitKeys(state, query)).toEqual([source.key]);
    const runId = await app.startFlash(query, source.key, source.source.owners[0]!.taxCode);
    await app.waitForIdle();
    expect(store.read().runs.find(run => run.id === runId)).toMatchObject({
      state: "completed", itemKeys: [source.key], imports: { [source.key]: { crmId: expect.any(String) } },
    });
    state.streets.push({ ...state.streets.at(-2)!, id: "ambiguous", locality: "Palombaio" });
    expect(matchNewsPins([pin], state)).toMatchObject([{ streetIds: [], ambiguous: true }]);
  });
  it("indicizza uno stesso proprietario una sola volta senza perdere le letture originali", async () => {
    const { store } = await setup(), catalog = queryCatalog(store.read());
    expect(catalog.owners).toHaveLength(1); expect(catalog.owners[0]!.properties).toBe(10);
    expect(catalog.owners[0]!.streetIds.sort()).toEqual(["a", "b"]);
    expect(Object.values(store.read().units)).toHaveLength(12);
  });
  it("combina zone, proprietari, categorie e piano senza attribuire un piano sconosciuto", async () => {
    const { app, store, directory } = await setup(), units = app.detail("a").units;
    const zone = await app.saveZone("Centro", ["a"]), cf = units[0]!.source.owners[0]!.taxCode;
    await app.correct(units[0]!.key, { address: "Via a N. 2 Piano 1" }, "Piano rilevato");
    await app.correct(units[1]!.key, { address: "Via a N. 4 Piano 2", category: "C/6" }, "Box");
    const criteria = { zoneIds: [zone], ownerTaxCodes: [cf], categories: ["A/3", "C/6"], floors: [1] };
    expect(queryUnitKeys(store.read(), criteria)).toEqual([units[0]!.key]);
    expect(queryUnitKeys(store.read(), { ...criteria, floors: [1, 2] })).toEqual([units[0]!.key, units[1]!.key]);
    expect(queryUnitKeys(store.read(), { ...criteria, localities: ["Mariotto"] })).toEqual([]);
    const saved = await app.saveQuery("Primi piani", criteria), reopened = await TerritoryStore.open(directory, streets);
    expect(reopened.read().zones![zone]!.streetIds).toEqual(["a"]); expect(reopened.read().savedQueries![saved]!.query.floors).toEqual([1]);
    await app.saveZone("Centro rivisto", ["b"], zone);
    await expect(app.startQuery(criteria, "compare", [units[0]!.key])).rejects.toThrow("selezione non corrisponde");
    expect(() => queryUnitKeys(store.read(), { zoneIds: ["rimossa"] })).toThrow("zona");
  });
  it("apre da un pin solo le unità che corrispondono a via, civico e lettera", async () => {
    const { app, store } = await setup();
    const units = app.detail("a").units;
    await app.correct(units[0]!.key, { address:"Via a N. 43/A Piano 1" }, "");
    await app.correct(units[1]!.key, { address:"Via a N. 43/B Piano 1" }, "");
    const pin = { title:"Atto di prova", street:"VIA A", civics:["43/A","99"], precision:"street" as const, latitude:41, longitude:16 };
    expect(matchNewsPins([pin],store.read())).toMatchObject([{ streetId:"a", matches:[{ civic:"43/A",count:1 },{ civic:"99",count:0 }] }]);
    expect(queryUnitKeys(store.read(),{ streetIds:["a"],civic:"43/A" })).toEqual([units[0]!.key]);
  });
  it("un import senza data resta importato ma non soddisfa un filtro di età", async () => {
    const { store } = await setup(), unit = Object.values(store.read().units)[0]!;
    await store.change(s => { s.units[unit.key]!.journal!.push({ id: "undated", kind: "import_completed", at: null, recordedAt: "2026-10-07T10:00:00Z", runId: "legacy", origin: "simulation", message: "Prova verificata", crmId: "known" }); });
    expect(queryUnitKeys(store.read(), { imports: "imported" })).toEqual([unit.key]);
    expect(queryUnitKeys(store.read(), { olderThanDays: 0 })).toEqual([]);
    expect(queryUnitKeys(store.read(), { imports: "never" })).not.toContain(unit.key);
  });
  it("confronta più vie, congela le rotte e riprende dopo il guasto senza perdere il primo successo", async () => {
    const { app, store, directory, routes, failOnce } = await setup();
    const keys = streets.map(s => app.detail(s.id).units[0]!.key);
    await app.startQuery({}, "compare", keys); await app.waitForIdle();
    expect(routes).toEqual([["a", "a"], ["b", "b"]]);
    failOnce(); const run = await app.startQuery({}, "apply", keys); await app.waitForIdle();
    expect(store.read().runs.at(-1)).toMatchObject({ state: "completed", handled: 2, unitStreetIds: { [keys[0]!]: "a", [keys[1]!]: "b" } });
    expect(unitMemory(store.read().units[keys[0]!]!).statistics.verifiedImports).toBe(1);
    expect(unitMemory(store.read().units[keys[1]!]!).statistics.pauses).toBe(0);
    expect(app.detail("b").runs.at(-1)?.id).toBe(run);
    expect(Object.keys(store.read().runs.at(-1)!.imports!)).toEqual(keys);
    expect(keys.map(k => unitMemory(store.read().units[k]!).statistics.verifiedImports)).toEqual([1, 1]);
    expect(Object.keys(store.read().virtualPeople)).toHaveLength(1);
    expect(routes.every(([s, parcel]) => s === parcel)).toBe(true);
    const reopened = await TerritoryStore.open(directory, streets);
    expect(keys.map(k => effectiveSource(reopened.read().units[k]!).cadastral.parcel)).toEqual(["a", "b"]);
  });
});
