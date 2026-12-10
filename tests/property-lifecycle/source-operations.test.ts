import { expect, it } from "vitest";
import { privateSourceOperation, sourceOperations } from "../../src/lib/property-lifecycle/read-models/source-operations";

it("keeps the previous successful read distinct from a collection paused for capacity", () => {
  const checkedAt = "2026-12-10T12:00:00Z", successAt = "2026-12-09T12:00:00Z";
  const result = sourceOperations({ bytes: 475000000, pauseBytes: 475000000, warningBytes: 450000000,
    agencies: [{ id: "agency", name: "Agency", state: "PARTIAL", checkedAt, successAt,
      retryAt: "2026-12-10T16:00:00Z", created: 0, updated: null, reasons: ["Sensitive debug HTTP 403"] }],
  });
  expect(result.capacity?.state).toBe("paused");
  expect(result.agencies[0]).toMatchObject({ state: "CAPACITY_PAUSED", checkedAt, successAt, created: 0, updated: null,
    reason: "Raccolta rinviata per spazio su Supabase" });
  expect(JSON.stringify(result)).not.toContain("Sensitive debug");
});

it("reports actual counts for private sources and leaves historical counts unknown", () => {
  const checked = "2026-12-10T12:00:00Z", successful = "2026-12-09T12:00:00Z";
  const row = { source: "subito", checked_at: checked };
  expect(privateSourceOperation({ ...row, state: "OBSERVED", diagnostics: [] }))
    .toMatchObject({ successAt: checked, created: null, updated: null });
  expect(privateSourceOperation({ ...row, state: "DEGRADED", diagnostics: { successAt: successful,
    newPublications: 0, updatedPublications: 3, reasons: ["Inventario HTTP 429"] } }))
    .toMatchObject({ successAt: successful, created: 0, updated: 3, reason: "Troppe richieste alla fonte" });
});
