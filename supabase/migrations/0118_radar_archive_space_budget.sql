begin;
set local lock_timeout = '3s';

-- Use the existing nightly transfer budget on publications with the most
-- old fingerprints. UUID order made small, frequently updated feeds win.
create or replace function public.fingerprint_compaction_publications(p_limit integer default 3)
returns table(publication_id uuid)
language sql stable security definer set search_path = '' as $$
  select f.publication_id
  from public.image_fingerprint_current f
  join public.snapshot_observations s on s.id = f.snapshot_id and s.publication_id = f.publication_id
  group by f.publication_id
  order by least(count(*) filter (where s.observed_at < now() - interval '30 days'), 1000) desc,
    least(count(*), 1000) desc, f.publication_id
  limit least(greatest(p_limit, 1), 10)
$$;

-- Local fingerprint rows removed by the verified archive process leave
-- reusable space. Vacuum earlier so later collections can use those pages.
alter table public.image_fingerprint_current set (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 100
);

create function public.radar_capacity_relation_bytes() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_object_agg(relname, pg_total_relation_size(relid)), '{}'::jsonb)
  from pg_stat_user_tables
  where schemaname = 'public'
  and relname in (
    'evidence_rows', 'snapshot_observations', 'snapshot_components',
    'snapshot_payload_versions', 'publication_observation_receipts',
    'image_fingerprint_current', 'image_fingerprint_archive_groups',
    'fingerprint_archive_receipts', 'territory_workspace_records',
    'building_practice_records', 'radar_property_read_model'
  )
$$;
revoke all on function public.radar_capacity_relation_bytes() from public, anon, authenticated;
alter table public.radar_capacity_samples add column relation_bytes jsonb;
alter table public.radar_capacity_samples alter column relation_bytes
  set default public.radar_capacity_relation_bytes();

-- Observe more often than we perform rewrites. Daily maintenance continues
-- to record its own before/after samples under the existing retention rules.
select cron.schedule('radar-capacity-trend', '5 */6 * * *', $cron$
  insert into public.radar_capacity_samples(bytes, phase)
  values (pg_database_size(current_database()), 'before')
$cron$);

commit;
