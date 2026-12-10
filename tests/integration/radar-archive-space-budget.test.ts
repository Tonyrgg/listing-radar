import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

it("prioritizes old photo history and records relation sizes within the same transfer budget", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema cron;
      create function cron.schedule(text,text,text) returns bigint language sql as $$ select 1::bigint $$;
      create table public.radar_capacity_samples(bytes bigint, phase text);
      create table public.snapshot_observations(id integer, publication_id uuid, observed_at timestamptz);
      create table public.image_fingerprint_current(snapshot_id integer, publication_id uuid);
      insert into public.snapshot_observations values
        (1, '00000000-0000-4000-8000-000000000001', now()),
        (2, '00000000-0000-4000-8000-000000000002', now() - interval '45 days');
      insert into public.image_fingerprint_current
        select 1, '00000000-0000-4000-8000-000000000001' from generate_series(1,20);
      insert into public.image_fingerprint_current values
        (2, '00000000-0000-4000-8000-000000000002'),
        (2, '00000000-0000-4000-8000-000000000003');
    `);
    await db.exec(await readFile("supabase/migrations/0118_radar_archive_space_budget.sql", "utf8"));
    expect((await db.query("select * from public.fingerprint_compaction_publications(1)")).rows)
      .toEqual([{ publication_id: "00000000-0000-4000-8000-000000000002" }]);
    expect((await db.query("select * from public.fingerprint_compaction_publications(40)")).rows)
      .toEqual([
        { publication_id: "00000000-0000-4000-8000-000000000002" },
        { publication_id: "00000000-0000-4000-8000-000000000001" },
      ]);
    expect((await db.query(`
      insert into public.radar_capacity_samples(bytes,phase) values (1,'before')
      returning relation_bytes
    `)).rows).toEqual([{ relation_bytes: {
      image_fingerprint_current: expect.any(Number),
      snapshot_observations: expect.any(Number),
    } }]);
    await db.exec(`
      create table public.image_fingerprint_archive_groups(id integer);
      create table public.lifecycle_jobs(status text, lease_expires_at timestamptz);
      create table public.private_radar_lease(expires_at timestamptz);
      insert into public.snapshot_observations values
        (4, '00000000-0000-4000-8000-000000000002', now() - interval '1 day');
      insert into public.image_fingerprint_current values
        (4, '00000000-0000-4000-8000-000000000002');
      create function public.compact_image_fingerprints(p_publication_id uuid, p_limit integer)
      returns integer language sql as $$
        select least(count(*)::int,p_limit)
        from public.snapshot_observations s join public.image_fingerprint_current f on f.snapshot_id=s.id
        where s.publication_id=p_publication_id and f.publication_id=p_publication_id
      $$;
    `);
    await db.exec(await readFile("supabase/migrations/0121_expand_fingerprint_archive_batches.sql", "utf8"));
    expect((await db.query("select * from public.fingerprint_compaction_publications(48)")).rows)
      .toEqual([{ publication_id: "00000000-0000-4000-8000-000000000002" }]);
    const coldCount = "select public.compact_image_fingerprints('00000000-0000-4000-8000-000000000002',1000) n";
    expect((await db.query(coldCount)).rows).toEqual([{ n: 1 }]);
    await db.exec("insert into public.image_fingerprint_archive_groups values (1)");
    expect((await db.query("select * from public.fingerprint_compaction_publications(48)")).rows).toEqual([]);
    await db.exec("delete from public.image_fingerprint_archive_groups; insert into public.private_radar_lease values (now() + interval '1 minute')");
    expect((await db.query(coldCount)).rows).toEqual([{ n: 0 }]);
  } finally {
    await db.close();
  }
});

it("pairs capacity measurements with collection attempts and Prisma transfers", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create table public.radar_capacity_samples(
        checked_at timestamptz primary key default clock_timestamp(), bytes bigint, phase text
      );
      create table public.lifecycle_jobs(id uuid, job_type text, status text, attempts integer);
      create table public.fingerprint_archive_maintenance_runs(id uuid, status text);
      create table public.private_radar_lease(owner uuid);
    `);
    await db.exec(await readFile("supabase/migrations/0119_radar_capacity_operation_samples.sql", "utf8"));
    await db.exec(await readFile("supabase/migrations/0120_radar_private_capacity_samples.sql", "utf8"));
    await db.exec(`
      insert into public.lifecycle_jobs values
        ('00000000-0000-4000-8000-000000000001', 'SYNC_AGENCY', 'QUEUED', 0),
        ('00000000-0000-4000-8000-000000000002', 'SYNC_ALL', 'QUEUED', 0);
      update public.lifecycle_jobs set status = 'RUNNING', attempts = 1;
      update public.lifecycle_jobs set status = 'RUNNING';
      update public.lifecycle_jobs set status = 'RETRY';
      update public.lifecycle_jobs set status = 'RUNNING', attempts = 2;
      update public.lifecycle_jobs set status = 'SUCCEEDED';
      insert into public.fingerprint_archive_maintenance_runs values
        ('00000000-0000-4000-8000-000000000003', 'RUNNING');
      update public.fingerprint_archive_maintenance_runs set status = 'SUCCEEDED';
      insert into public.private_radar_lease values ('00000000-0000-4000-8000-000000000004');
      update public.private_radar_lease set owner = owner;
      update public.private_radar_lease set owner = '00000000-0000-4000-8000-000000000005';
      delete from public.private_radar_lease;
    `);
    const { rows } = await db.query(
      "select operation_type, operation_attempt, operation_status, phase from public.radar_capacity_samples order by checked_at",
    );
    expect(rows).toEqual([
      { operation_type: "SYNC_AGENCY", operation_attempt: 1, operation_status: "RUNNING", phase: "before" },
      { operation_type: "SYNC_AGENCY", operation_attempt: 1, operation_status: "RETRY", phase: "after" },
      { operation_type: "SYNC_AGENCY", operation_attempt: 2, operation_status: "RUNNING", phase: "before" },
      { operation_type: "SYNC_AGENCY", operation_attempt: 2, operation_status: "SUCCEEDED", phase: "after" },
      { operation_type: "PRISMA_FINGERPRINT_ARCHIVE", operation_attempt: null, operation_status: "RUNNING", phase: "before" },
      { operation_type: "PRISMA_FINGERPRINT_ARCHIVE", operation_attempt: null, operation_status: "SUCCEEDED", phase: "after" },
      { operation_type: "PRIVATE_RADAR", operation_attempt: null, operation_status: "RUNNING", phase: "before" },
      { operation_type: "PRIVATE_RADAR", operation_attempt: null, operation_status: "LEASE_EXPIRED", phase: "after" },
      { operation_type: "PRIVATE_RADAR", operation_attempt: null, operation_status: "RUNNING", phase: "before" },
      { operation_type: "PRIVATE_RADAR", operation_attempt: null, operation_status: "LEASE_RELEASED", phase: "after" },
    ]);
  } finally {
    await db.close();
  }
});
