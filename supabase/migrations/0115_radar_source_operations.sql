begin;

create function public.radar_source_operations(p_capacity_only boolean default false) returns jsonb
language sql stable security invoker set search_path = public as $$
  with agency_rows as (
    select jsonb_build_object(
      'id', a.slug, 'name', a.name, 'state', coalesce(latest.status, 'UNKNOWN'),
      'health', latest.health_state,
      'checkedAt', coalesce(latest.finished_at, latest.started_at),
      'successAt', success.finished_at,
      'created', latest.diagnostics -> 'newPublications',
      'updated', latest.diagnostics -> 'updatedPublications',
      'reasons', latest.diagnostics #> '{inventory,reasons}',
      'retryAt', paused.run_after
    ) as data
    from public.agencies a
    left join lateral (
      select r.status, r.health_state, r.started_at, r.finished_at, r.diagnostics
      from public.sync_runs r
      where r.agency_id = a.id and r.mode in ('SYNC','DEEP_SYNC','BOOTSTRAP')
      order by r.started_at desc limit 1
    ) latest on true
    left join lateral (
      select r.finished_at from public.sync_runs r
      where r.agency_id = a.id and r.mode in ('SYNC','DEEP_SYNC','BOOTSTRAP')
        and r.status = 'SUCCEEDED' and r.inventory_complete and r.finished_at is not null
      order by r.started_at desc limit 1
    ) success on true
    left join lateral (
      select min(j.run_after) as run_after from public.lifecycle_jobs j
      where j.agency_id = a.id and j.status = 'RETRY'
        and j.last_error @> '{"waitingForCapacity":true}'
    ) paused on true
    where not p_capacity_only and a.enabled
    order by a.name
  ), external_rows as (
    select jsonb_build_object(
      'id', s.source_key, 'name', initcap(lower(s.source_key)),
      'state', coalesce(latest.state, 'UNKNOWN'),
      'checkedAt', coalesce(latest.finished_at, latest.started_at),
      'successAt', success.finished_at,
      'created', latest.diagnostics -> 'newPublications',
      'updated', latest.diagnostics -> 'updatedPublications',
      'reasons', latest.diagnostics -> 'reasons'
    ) as data
    from public.market_observer_sources s
    left join lateral (
      select r.state, r.started_at, r.finished_at, r.diagnostics
      from public.market_observer_source_runs r where r.source_key = s.source_key
      order by r.started_at desc limit 1
    ) latest on true
    left join lateral (
      select r.finished_at from public.market_observer_source_runs r
      where r.source_key = s.source_key and r.state = 'HEALTHY' and r.finished_at is not null
      order by r.started_at desc limit 1
    ) success on true
    where not p_capacity_only and s.enabled
    order by s.source_key
  )
  select jsonb_build_object(
    'bytes', pg_database_size(current_database()), 'pauseBytes', 475000000, 'warningBytes', 450000000,
    'agencies', coalesce((select jsonb_agg(data) from agency_rows), '[]'::jsonb),
    'external', coalesce((select jsonb_agg(data) from external_rows), '[]'::jsonb)
  );
$$;

revoke all on function public.radar_source_operations(boolean) from public, anon, authenticated;
grant execute on function public.radar_source_operations(boolean) to service_role;

commit;
