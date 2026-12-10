begin;
set local lock_timeout = '3s';

-- The hourly private collector can run without a Lifecycle job. Measure the
-- lifetime of its exclusive lease so retries to renew it add no samples.
create function public.capture_private_radar_capacity() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if old.owner = new.owner then return null; end if;
    insert into public.radar_capacity_samples(bytes, phase, operation_id, operation_type, operation_status)
    values (pg_database_size(current_database()), 'after', old.owner, 'PRIVATE_RADAR', 'LEASE_EXPIRED')
    on conflict (checked_at) do nothing;
  end if;
  if tg_op = 'DELETE' then
    insert into public.radar_capacity_samples(bytes, phase, operation_id, operation_type, operation_status)
    values (pg_database_size(current_database()), 'after', old.owner, 'PRIVATE_RADAR', 'LEASE_RELEASED')
    on conflict (checked_at) do nothing;
  else
    insert into public.radar_capacity_samples(bytes, phase, operation_id, operation_type, operation_status)
    values (pg_database_size(current_database()), 'before', new.owner, 'PRIVATE_RADAR', 'RUNNING')
    on conflict (checked_at) do nothing;
  end if;
  return null;
exception
  when others then
    raise log 'Radar capacity sample failed for private collection (SQLSTATE %)', sqlstate;
    return null;
end
$$;
revoke all on function public.capture_private_radar_capacity() from public, anon, authenticated;

create trigger capture_private_radar_capacity
after insert or update of owner or delete on public.private_radar_lease
for each row execute function public.capture_private_radar_capacity();

commit;
