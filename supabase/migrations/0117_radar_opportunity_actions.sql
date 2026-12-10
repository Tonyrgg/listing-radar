begin;

-- Resolve the action on the same row before PostgREST sorts or paginates it.
create view public.radar_opportunity_live_archive with (security_invoker = true) as
select a.*, case
  when a.sale_status in ('SOLD_CONFIRMED','NOT_SOLD_CONFIRMED')
    or a.exit_classification in ('SOLD_CONFIRMED','SOLD_PROBABLE','MISSING_UNCONFIRMED','UNKNOWN_EXIT','EXPIRED_POSSIBLE','WITHDRAWN') then 'esito'
  when a.exit_classification in ('AGENCY_CHANGED','RELISTED') then 'pubblicazioni'
  when a.source_price_conflict then 'prezzi'
  when a.private_source is not null and a.agency_id is null
    and a.private_seller_type is distinct from 'private' then 'venditore'
  when coalesce(btrim(a.street_name), '') = '' or
    coalesce(btrim(a.street_number), '') !~* '^(?:(?:numero|nro|civico|n)[.]?[[:space:]]*)?[0-9]+(?:[[:space:]]*/?[[:space:]]*[a-z]{1,2})?$'
    then 'civico'
  when not coalesce(l.manually_verified, false) and
    (a.location_precision is distinct from 'EXACT_ADDRESS' or l.resolution_method = 'PUBLISHER_PIN_OSM_REVERSE')
    then 'civico'
  else 'sister'
end as opportunity_action
from public.radar_property_live_archive a
left join public.properties p on p.id = a.property_id
left join public.locations l on l.id = p.primary_location_id
  and l.street_name is not distinct from a.street_name
  and l.street_number is not distinct from a.street_number;

revoke all on public.radar_opportunity_live_archive from public, anon, authenticated;
grant select on public.radar_opportunity_live_archive to service_role;
notify pgrst, 'reload schema';
commit;
