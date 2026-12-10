begin;
set local lock_timeout = '3s';

alter table public.radar_capacity_samples
  add column operation_id uuid,
  add column operation_type text,
  add column operation_status text,
  add column operation_attempt integer;

create function public.capture_radar_operation_capacity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  sample_phase text;
  sample_type text;
  sample_attempt integer;
begin
  if tg_table_name = 'lifecycle_jobs' then
    sample_type := new.job_type;
    sample_attempt := new.attempts;
    if sample_type not in (
      'SYNC_AGENCY', 'DEEP_SYNC_AGENCY', 'BOOTSTRAP_AGENCY',
      'SYNC_MARKET_SOURCE', 'SYNC_PRIVATE_RADAR', 'BUILDING_DATA_SYNC'
    ) then return new; end if;
  else
    sample_type := 'PRISMA_FINGERPRINT_ARCHIVE';
  end if;

  if new.status = 'RUNNING' then
    if tg_op = 'UPDATE' then
      if old.status = 'RUNNING' then return new; end if;
    end if;
    sample_phase := 'before';
  elsif tg_op = 'UPDATE' then
    if old.status <> 'RUNNING' then return new; end if;
    sample_phase := 'after';
    if tg_table_name = 'lifecycle_jobs' then sample_attempt := old.attempts; end if;
  end if;

  if sample_phase is not null then
    insert into public.radar_capacity_samples(bytes, phase, operation_id, operation_type, operation_status, operation_attempt)
    values (pg_database_size(current_database()), sample_phase, new.id, sample_type, new.status, sample_attempt)
    on conflict (checked_at) do nothing;
  end if;
  return new;
exception
  when others then
    -- Capacity measurements are diagnostic and cannot block collection or archives.
    raise log 'Radar capacity sample failed for % (SQLSTATE %)', tg_table_name, sqlstate;
    return new;
end
$$;
revoke all on function public.capture_radar_operation_capacity() from public, anon, authenticated;

create trigger capture_radar_collection_capacity
after insert or update of status on public.lifecycle_jobs
for each row execute function public.capture_radar_operation_capacity();

create trigger capture_radar_prisma_archive_capacity
after insert or update of status on public.fingerprint_archive_maintenance_runs
for each row execute function public.capture_radar_operation_capacity();

commit;
