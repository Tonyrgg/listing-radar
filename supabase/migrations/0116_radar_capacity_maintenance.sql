begin;
set local lock_timeout = '3s';

-- Keep the existing indexed archive current without rebuilding it repeatedly
-- during the same publisher intake. Manual/collector refreshes still use the
-- original function directly when they need immediate acknowledgement.
create function public.refresh_radar_read_model_scheduled() returns boolean
language sql volatile security invoker set search_path = '' as $$
  select case when exists (
    select 1 from public.radar_read_model_state r
    where r.singleton and r.refreshed_at >= now() - interval '8 minutes'
      and exists (
        select 1 from public.lifecycle_jobs j
        where j.status = 'RUNNING' and j.lease_expires_at > now()
          and j.job_type in ('SYNC_AGENCY','DEEP_SYNC_AGENCY','BOOTSTRAP_AGENCY','SYNC_MARKET_SOURCE','SYNC_PRIVATE_RADAR')
      )
  ) then false else public.refresh_radar_read_model() end;
$$;
revoke all on function public.refresh_radar_read_model_scheduled() from public, anon, authenticated;
select cron.schedule('radar-read-model-refresh', '*/3 * * * *', 'select public.refresh_radar_read_model_scheduled()');

alter table public.territory_workspace_records set (autovacuum_vacuum_scale_factor = 0.05, autovacuum_vacuum_threshold = 100);
alter table public.public_record_territorial_resolutions set (autovacuum_vacuum_scale_factor = 0.05, autovacuum_vacuum_threshold = 100);

create table public.radar_capacity_samples (
  checked_at timestamptz primary key default clock_timestamp(),
  bytes bigint not null check (bytes > 0),
  planned_relation text,
  maintenance_result text,
  phase text not null check (phase in ('before','after'))
);
alter table public.radar_capacity_samples enable row level security;
revoke all on public.radar_capacity_samples from public, anon, authenticated;
grant select on public.radar_capacity_samples to service_role;

-- The scheduled rewrite is a top-level VACUUM and touches at most one
-- allowlisted relation. A date-specific schedule cannot recur the next day
-- if the gate or cleanup failed. SKIP_LOCKED keeps it behind active reads.
create function public.prepare_radar_capacity_maintenance() returns void
language plpgsql security invoker set search_path = '' as $$
declare
  used bigint := pg_database_size(current_database());
  target record;
  job_at timestamp := (clock_timestamp() at time zone coalesce(nullif(current_setting('cron.timezone', true), ''), 'GMT')) + interval '2 minutes';
  pending_id bigint;
begin
  select jobid into pending_id from cron.job where jobname = 'radar-capacity-rewrite';
  if found then perform cron.unschedule(pending_id); end if;

  if used >= 465000000 and not exists (
    select 1 from public.lifecycle_jobs where status = 'RUNNING' and lease_expires_at > now()
  ) then
    select relid, relname into target from pg_stat_user_tables
    where schemaname = 'public'
      and relname in ('building_practice_records','public_record_territorial_resolutions','radar_property_read_model','opportunities')
      and n_dead_tup >= 100
      and n_dead_tup * 10 >= greatest(n_live_tup,1)
      and pg_total_relation_size(relid) between 1000000 and 25000000
    order by pg_total_relation_size(relid) * (n_dead_tup::numeric / greatest(n_dead_tup+n_live_tup,1)) desc
    limit 1;
    if found then
      perform cron.schedule('radar-capacity-rewrite',
        format('%s %s %s %s *', extract(minute from job_at)::int, extract(hour from job_at)::int,
          extract(day from job_at)::int, extract(month from job_at)::int),
        format('VACUUM (FULL, ANALYZE, SKIP_LOCKED) public.%I', target.relname));
      insert into public.radar_capacity_samples(bytes, planned_relation, phase) values (used, target.relname, 'before');
      return;
    end if;
  end if;
  insert into public.radar_capacity_samples(bytes, phase) values (used, 'before');
end;
$$;

create function public.record_radar_capacity_maintenance() returns void
language plpgsql security invoker set search_path = '' as $$
declare
  planned_id bigint;
  result text;
  relation text;
begin
  select jobid into planned_id from cron.job where jobname = 'radar-capacity-rewrite';
  if found then
    select status into result from cron.job_run_details
    where jobid = planned_id and start_time >= now()-interval '30 minutes'
    order by start_time desc limit 1;
    select planned_relation into relation from public.radar_capacity_samples
    where phase = 'before' and checked_at >= now()-interval '30 minutes'
    order by checked_at desc limit 1;
    perform cron.unschedule(planned_id);
  end if;
  insert into public.radar_capacity_samples(bytes, planned_relation, maintenance_result, phase)
    values (pg_database_size(current_database()), relation, result, 'after');
  delete from public.radar_capacity_samples where checked_at < now()-interval '90 days';
end;
$$;
revoke all on function public.prepare_radar_capacity_maintenance(), public.record_radar_capacity_maintenance()
  from public, anon, authenticated;
select cron.schedule('radar-capacity-gate', '16 2 * * *', 'select public.prepare_radar_capacity_maintenance()');
select cron.schedule('radar-capacity-measure', '25 2 * * *', 'select public.record_radar_capacity_maintenance()');
select cron.schedule('radar-read-model-log-retention', '15 3 * * *', $cron$
  delete from cron.job_run_details where end_time < now()-interval '7 days'
  and (jobid in (select jobid from cron.job where jobname in (
    'radar-read-model-refresh','radar-read-model-log-retention','radar-capacity-gate','radar-capacity-measure'
  )) or command in (
    'VACUUM (FULL, ANALYZE, SKIP_LOCKED) public.building_practice_records',
    'VACUUM (FULL, ANALYZE, SKIP_LOCKED) public.public_record_territorial_resolutions',
    'VACUUM (FULL, ANALYZE, SKIP_LOCKED) public.radar_property_read_model',
    'VACUUM (FULL, ANALYZE, SKIP_LOCKED) public.opportunities'
  ))
$cron$);

commit;
