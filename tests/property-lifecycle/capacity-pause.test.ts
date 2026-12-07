import { describe, expect, it, vi } from "vitest";

import { LifecycleJobQueue, type LifecycleJob } from "@/lib/property-lifecycle/jobs/queue";
import { runLifecycleWorkerOnce } from "@/lib/property-lifecycle/jobs/worker";

const capacityMessage = "Database capacity safeguard: 477236371 bytes. New market synchronizations are paused.";
const job: LifecycleJob = {
  id: "job",
  job_type: "SYNC_AGENCY",
  agency_id: "agency",
  payload: {},
  status: "RUNNING",
  priority: 1,
  attempts: 5,
  max_attempts: 5,
  dedupe_key: null,
  worker_id: "worker",
};

function setup(message: string) {
  const agency = {
    id: "agency", slug: "futura", adapter_key: "futura", enabled: true,
    inventory_url: "https://example.test/immobili",
  };
  const scan = vi.fn();
  const insert = vi.fn().mockReturnThis();
  const db = {
    from: vi.fn((table: string) => ({
      insert,
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue(table === "agencies"
        ? { data: agency, error: null }
        : { data: null, error: { message } }),
    })),
  };
  const queue = { claim: vi.fn().mockResolvedValue(job), fail: vi.fn(), complete: vi.fn() };
  const adapterFactory = () => ({ key: "futura", agencySlug: "futura", scan }) as never;
  return { db, insert, scan, queue, dependencies: { db: db as never, queue: queue as never, adapterFactory } };
}

describe("market collection capacity pause", () => {
  it("recognizes the database guard before starting the agency scan", async () => {
    const { dependencies, insert, scan, queue } = setup(capacityMessage);
    await expect(runLifecycleWorkerOnce("worker", dependencies)).resolves.toBe("CAPACITY_PAUSED");
    expect(insert).toHaveBeenCalledOnce();
    expect(scan).not.toHaveBeenCalled();
    expect(queue.fail).toHaveBeenCalledWith(job, "worker", new Error(capacityMessage));
    expect(queue.complete).not.toHaveBeenCalled();
  });

  it("skips further agency scans in the same drain and preserves unexpected errors", async () => {
    const { dependencies, db } = setup("Database connection refused");
    await expect(runLifecycleWorkerOnce("worker", { ...dependencies, capacityPaused: true }))
      .resolves.toBe("CAPACITY_PAUSED");
    expect(db.from).not.toHaveBeenCalled();
    await expect(runLifecycleWorkerOnce("worker", dependencies)).rejects.toThrow("Database connection refused");
  });

  it("reschedules a job at its attempt limit without exhausting its retries", async () => {
    const update = vi.fn().mockReturnThis();
    const db = {
      from: vi.fn(() => ({
        update,
        eq: vi.fn().mockReturnThis(),
        select: vi.fn().mockResolvedValue({ data: [{ id: job.id }], error: null }),
      })),
    };
    await new LifecycleJobQueue(db as never).fail(job, "worker", new Error(capacityMessage));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      status: "RETRY",
      attempts: 4,
      lease_expires_at: null,
      last_error: expect.objectContaining({ waitingForCapacity: true }),
    }));
  });
});
