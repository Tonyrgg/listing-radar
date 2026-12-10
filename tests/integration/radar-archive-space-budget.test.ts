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
  } finally {
    await db.close();
  }
});
