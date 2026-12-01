import {PGlite}from'@electric-sql/pglite';
import {readFile}from'node:fs/promises';
import {it,expect}from'vitest';
it('moves only exact committed payloads, retains matching and blocks duplicate history',async()=>{
 const db=new PGlite();try{
  await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create function auth.role()returns text language sql as $$select 'service_role'::text$$;
   create table properties(id uuid primary key);create table publications(id uuid primary key);create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint);`);
  await db.exec((await readFile('supabase/migrations/0065_external_fingerprint_connection.sql','utf8')).replace('create extension if not exists postgres_fdw;',''));
  await db.exec(`create table radar_external.fingerprint_groups(source text,id bigint,property_id uuid,publication_id uuid,payload jsonb);
   insert into fingerprint_archive_external_config(source)values(repeat('a',64));
   create table image_fingerprint_archive_groups(id bigint primary key,property_id uuid,publication_id uuid,row_data jsonb,observations jsonb,component_refs jsonb,observation_ids uuid[],observation_snapshots uuid[],observation_times text[]);
   create function snapshot_component_payload(jsonb)returns jsonb language sql as $$select '{}'::jsonb$$;
   create function fingerprint_unpack_observations(uuid[],uuid[],text[])returns jsonb language sql as $$select '[]'::jsonb$$;
   create view fingerprint_archive_expanded as select id,property_id,publication_id,row_data,observations from image_fingerprint_archive_groups;
   create function resource_compaction_status()returns jsonb language sql as $$select jsonb_build_object('fingerprintArchiveGroups',(select count(*) from fingerprint_archive_expanded))$$;
   create function protect_fingerprint_component_migration()returns trigger language plpgsql as $$begin raise exception 'Archive is immutable';end$$;
   create trigger protect_fingerprint_archive before update or delete on image_fingerprint_archive_groups for each row execute function protect_fingerprint_component_migration();
   create table image_fingerprint_current(id uuid primary key,property_id uuid,publication_id uuid,snapshot_id uuid,canonical_url text,algorithm text,fingerprint text);
   create table floorplan_fingerprints(property_id uuid,algorithm text,fingerprint text);
   create view image_fingerprints as select * from image_fingerprint_current;
   insert into properties values('00000000-0000-4000-8000-000000000001');
   insert into image_fingerprint_archive_groups(id,property_id,row_data,observations) values(1,'00000000-0000-4000-8000-000000000001','{"algorithm":"A","fingerprint":"one","canonical_url":"https://test.example"}','[{"id":"00000000-0000-4000-8000-000000000002","snapshot_id":"00000000-0000-4000-8000-000000000003","created_at":"2026-11-10"}]');
   insert into radar_external.fingerprint_groups select repeat('a',64),id,property_id,publication_id,jsonb_build_object('id',id::text,'property_id',property_id,'publication_id',publication_id,'row_data',row_data,'observations',observations) from image_fingerprint_archive_groups;
  `);
  await db.exec(await readFile('supabase/migrations/0066_external_fingerprint_cutover.sql','utf8'));
  await db.exec('create view snapshots as select snapshot_id id from image_fingerprint_current');
  await db.exec((await readFile('supabase/migrations/0068_archive_maintenance.sql','utf8')).replace("alter server radar_prisma_archive options(add keep_connections 'false');",''));
  await db.exec(await readFile('supabase/migrations/0069_archive_receipt_checksums.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/0070_archive_outbox_reclaim.sql','utf8'));
  await db.exec('create table snapshot_observations(id uuid primary key,publication_id uuid,created_at timestamptz not null default now())');
  await db.exec("insert into snapshot_observations values('00000000-0000-4000-8000-000000000003',null,'2026-11-10')");
  await db.exec(await readFile('supabase/migrations/0071_scoped_historical_fingerprints.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/0078_bound_new_fingerprint_history_checks.sql','utf8'));
  const before=(await db.query('select * from fingerprint_archive_expanded')).rows;
  const snapshotBefore=(await db.query("select * from lifecycle_snapshot_fingerprints('00000000-0000-4000-8000-000000000003')")).rows;
  expect(snapshotBefore).toHaveLength(1);
  await expect(db.exec('delete from image_fingerprint_archive_groups')).rejects.toThrow('immutable');
  await db.exec(`update radar_external.fingerprint_groups set payload=jsonb_set(payload,'{row_data,fingerprint}','"wrong"');`);
  await expect(db.query('select acknowledge_external_fingerprint_groups(array[1]::bigint[])')).rejects.toThrow('differs');
  expect((await db.query('select count(*)::int n from image_fingerprint_archive_groups')).rows).toEqual([{n:1}]);
  expect((await db.query('select reclaim_empty_fingerprint_outbox() reclaimed')).rows).toEqual([{reclaimed:false}]);
  expect((await db.query('select count(*)::int n from fingerprint_archive_receipts')).rows).toEqual([{n:0}]);
  await db.exec(`update radar_external.fingerprint_groups set payload=jsonb_set(payload,'{row_data,fingerprint}','"one"');`);
  expect((await db.query('select acknowledge_external_fingerprint_groups(array[1]::bigint[]) n')).rows).toEqual([{n:1}]);
  expect((await db.query('select * from fingerprint_archive_expanded')).rows).toEqual(before);
  expect((await db.query("select * from lifecycle_snapshot_fingerprints('00000000-0000-4000-8000-000000000003')")).rows).toEqual(snapshotBefore);
  expect((await db.query('select resource_compaction_status() s')).rows[0]).toMatchObject({s:{fingerprintArchiveGroups:1,fingerprintArchivedRows:1,fingerprintExternalGroups:1}});
  expect((await db.query('select count(*)::int n from image_fingerprint_archive_groups')).rows).toEqual([{n:0}]);
  expect((await db.query('select external_payload_md5 is not null valid from fingerprint_archive_receipts')).rows).toEqual([{valid:true}]);
  expect((await db.query('select reclaim_empty_fingerprint_outbox() reclaimed')).rows).toEqual([{reclaimed:true}]);
  expect((await db.query('select acknowledge_external_fingerprint_groups(array[1]::bigint[]) n')).rows).toEqual([{n:0}]);
  expect((await db.query("select * from lifecycle_identity_fingerprint_bundles(array['00000000-0000-4000-8000-000000000001']::uuid[])")).rows[0]).toMatchObject({images:[{algorithm:'A',fingerprint:'one'}]});
  await db.exec('create trigger ins instead of insert on image_fingerprints for each row execute function lifecycle_insert_fingerprint()');
  await expect(db.exec("insert into image_fingerprints(id,canonical_url,algorithm)values('00000000-0000-4000-8000-000000000002','https://test.example','A')")).rejects.toThrow('Duplicate historical');
  expect((await db.query("select has_function_privilege('authenticated','acknowledge_external_fingerprint_groups(bigint[])','execute') allowed")).rows).toEqual([{allowed:false}]);
  await db.exec(`create or replace view snapshots as select id,publication_id from snapshot_observations;
   create table history_read_counter(n integer);insert into history_read_counter values(0);
   alter function lifecycle_snapshot_fingerprints(uuid) rename to scoped_history;
   create function lifecycle_snapshot_fingerprints(p uuid)returns setof image_fingerprint_current language plpgsql as $$begin update history_read_counter set n=n+1;return query select * from scoped_history(p);end$$;
   create function persist_property_lifecycle_observation_atomic(uuid,uuid,jsonb,jsonb,jsonb,text,jsonb,jsonb,text)returns jsonb language plpgsql as $$
   declare v_previous_snapshot record; a integer;b integer;begin
    select * into v_previous_snapshot from public.snapshots where id=$1;
    select count(*)into a from public.lifecycle_snapshot_fingerprints(v_previous_snapshot.id);
    select id into v_previous_snapshot from public.snapshots where id=$1;
    select count(*)into b from public.lifecycle_snapshot_fingerprints(v_previous_snapshot.id);
    return jsonb_build_array(a,b);end$$;`);
  await db.exec(await readFile('supabase/migrations/0072_cache_previous_snapshot_fingerprints.sql','utf8'));
  expect((await db.query("select persist_property_lifecycle_observation_atomic('00000000-0000-4000-8000-000000000003',null,null,null,null,null,null,null,null) result")).rows).toEqual([{result:[1,1]}]);
  expect((await db.query('select n from history_read_counter')).rows).toEqual([{n:1}]);
  await db.exec(`update fingerprint_archive_receipts set verified_at='2026-11-20';
   alter table image_fingerprint_current alter column id set default gen_random_uuid();
   drop function lifecycle_snapshot_fingerprints(uuid);
   alter function scoped_history(uuid) rename to lifecycle_snapshot_fingerprints;
   create or replace function persist_property_lifecycle_observation_atomic(uuid,uuid,jsonb,jsonb,jsonb,text,jsonb,jsonb,text)returns jsonb language plpgsql as $$
   declare v_snapshot_id uuid;
   begin
    insert into public.snapshots(id,publication_id) values($1,null) returning id into v_snapshot_id;
    insert into public.image_fingerprints (property_id, publication_id, snapshot_id, canonical_url, algorithm)
      values(null,null,v_snapshot_id,'https://test.example/new-photo','A');
    return to_jsonb(v_snapshot_id);
   end$$;`);
  await db.exec(await readFile('supabase/migrations/0114_keep_recent_fingerprints_local.sql','utf8'));
  expect((await db.query("select * from lifecycle_snapshot_fingerprints('00000000-0000-4000-8000-000000000003')")).rows).toEqual(snapshotBefore);
  await db.exec('drop table radar_external.fingerprint_groups');
  await db.query("select persist_property_lifecycle_observation_atomic('00000000-0000-4000-8000-000000000010',null,null,null,null,null,null,null,null)");
  expect((await db.query("select canonical_url from lifecycle_snapshot_fingerprints('00000000-0000-4000-8000-000000000010')")).rows).toEqual([{canonical_url:'https://test.example/new-photo'}]);
  await expect(db.query("select * from lifecycle_snapshot_fingerprints('00000000-0000-4000-8000-000000000003')")).rejects.toThrow();

  await db.exec("insert into publications values('00000000-0000-4000-8000-000000000006')");
  await db.exec("insert into image_fingerprints(id,publication_id,canonical_url,algorithm)values('00000000-0000-4000-8000-000000000008','00000000-0000-4000-8000-000000000006','https://test.example/new-photo','A')");
  expect((await db.query("select count(*)::int n from image_fingerprint_current where id='00000000-0000-4000-8000-000000000008'")).rows).toEqual([{n:1}]);
  expect((await db.query("select * from lifecycle_identity_fingerprint_bundles(array['00000000-0000-4000-8000-000000000001']::uuid[])")).rows[0]).toMatchObject({images:[{algorithm:'A',fingerprint:'one'}]});
  await expect(db.query('select * from read_external_fingerprint_groups(array[1]::bigint[])')).rejects.toThrow();
 }finally{await db.close();}
},15000);
