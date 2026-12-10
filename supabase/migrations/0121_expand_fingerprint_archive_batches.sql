begin;

create or replace function public.fingerprint_compaction_publications(p_limit integer default 3)
returns table(publication_id uuid)
language sql stable security definer set search_path = '' as $$
  select f.publication_id
  from public.image_fingerprint_current f
  join public.snapshot_observations s on s.id = f.snapshot_id and s.publication_id = f.publication_id
  where not exists (select 1 from public.image_fingerprint_archive_groups)
    and not exists (select 1 from public.lifecycle_jobs where status = 'RUNNING' and lease_expires_at > now())
    and not exists (select 1 from public.private_radar_lease where expires_at > now())
    and s.observed_at < now() - interval '7 days'
    and exists (
      select 1 from public.snapshot_observations newer
      where newer.publication_id = s.publication_id
        and (newer.observed_at, newer.id) > (s.observed_at, s.id)
    )
  group by f.publication_id
  order by least(count(*) filter (where s.observed_at < now() - interval '30 days'), 1000) desc,
    least(count(*), 1000) desc, f.publication_id
  limit least(greatest(coalesce(p_limit, 3), 1), 48)
$$;

-- Reuse the verified row-set comparison of the existing compactor and apply
-- the same eligibility at selection time, even if a stale candidate is passed.
do $$
declare
  definition text;
  predicate constant text := 'where s.publication_id=p_publication_id and f.publication_id=p_publication_id';
begin
  select pg_get_functiondef('public.compact_image_fingerprints(uuid,integer)'::regprocedure) into strict definition;
  if cardinality(string_to_array(definition, predicate)) <> 2 then
    raise exception 'Unexpected fingerprint compaction definition';
  end if;
  execute replace(definition, predicate, predicate || $cold$
    and s.observed_at < now() - interval '7 days'
    and exists (
      select 1 from public.snapshot_observations newer
      where newer.publication_id = s.publication_id
        and (newer.observed_at, newer.id) > (s.observed_at, s.id)
    )
    and not exists (select 1 from public.lifecycle_jobs where status = 'RUNNING' and lease_expires_at > now())
    and not exists (select 1 from public.private_radar_lease where expires_at > now())
  $cold$);
end $$;

commit;
