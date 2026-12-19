const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { customerInfo } = require('./orders-guard.cjs');

function buildSQL() {
  const schema = readFileSync(join(__dirname, '..', 'supabase.sql'), 'utf8');
  const migration = readFileSync(
    join(__dirname, '..', 'migrations', '20261207_atomic_site_config.sql'),
    'utf8',
  );
  const siteRPC =
    /create or replace function public\.admin_set_site\([\s\S]*?grant execute on function public\.admin_set_site\(text,text\) to authenticated;/;
  const schemaRPC = schema.match(siteRPC)?.[0],
    migrationRPC = migration.match(siteRPC)?.[0];
  assert.ok(schemaRPC && migrationRPC, 'RPC Tampilan tersedia pada skema dan migrasi');
  assert.equal(migrationRPC, schemaRPC, 'RPC dan hak akses migrasi harus identik dengan skema');
  const migrationBody = migration.match(/(?:^|\n)begin;\n([\s\S]*)\ncommit;\s*$/i)?.[1];
  assert.ok(migrationBody, 'Migrasi dibungkus BEGIN/COMMIT');
  const orderMigration = readFileSync(
    join(__dirname, '..', 'migrations', '20261207_order_rate_lock.sql'),
    'utf8',
  );
  const orderGuard = /create or replace function public\.orders_insert_guard\(\)[\s\S]*?\n\$\$;/i;
  const schemaGuard = schema.match(orderGuard)?.[0],
    migrationGuard = orderMigration.match(orderGuard)?.[0];
  assert.ok(schemaGuard && migrationGuard, 'Guard pesanan tersedia pada skema dan migrasi');
  assert.equal(migrationGuard, schemaGuard, 'Guard migrasi harus identik dengan skema');
  const orderMigrationBody = orderMigration.match(/(?:^|\n)begin;\n([\s\S]*)\ncommit;\s*$/i)?.[1];
  assert.ok(orderMigrationBody, 'Migrasi pesanan dibungkus BEGIN/COMMIT');
  const revisionMigration = readFileSync(
    join(__dirname, '..', 'migrations', '20261207_record_revisions.sql'),
    'utf8',
  );
  const revisionBlock =
    /-- ===== Revisi editor atomik =====[\s\S]*?-- ===== Akhir revisi editor atomik =====/;
  assert.ok(
    schema.match(revisionBlock) && revisionMigration.match(revisionBlock),
    'Blok revisi tersedia pada schema dan migrasi',
  );
  assert.equal(
    revisionMigration.match(revisionBlock)[0],
    schema.match(revisionBlock)[0],
    'Revisi migrasi identik dengan schema',
  );
  const revisionMigrationBody = revisionMigration.match(
    /(?:^|\n)begin;\n([\s\S]*)\ncommit;\s*$/i,
  )?.[1];
  assert.ok(revisionMigrationBody, 'Migrasi revisi dibungkus BEGIN/COMMIT');
  const legacyGuard = schemaGuard.replace(
    "  perform pg_advisory_xact_lock(hashtextextended('public.orders:minute-limit',0));\n",
    '',
  );
  assert.notEqual(legacyGuard, schemaGuard, 'Fixture lama menghilangkan kunci batas pesanan');
  const readiness = readFileSync(
    join(__dirname, '..', 'migrations', '20261207_verify_readiness.sql'),
    'utf8',
  );
  assert.match(
    readiness,
    /\nbegin read only;\n/i,
    'Pemeriksaan kesiapan memakai transaksi read-only',
  );
  const readinessQuery = readiness.match(
    /with expected_functions\([\s\S]*?select check_name,ready from checks order by check_name;/,
  )?.[0];
  assert.ok(readinessQuery, 'Query kesiapan tersedia tanpa wrapper transaksi');
  const hashes = [...readiness.matchAll(/\('public\.([a-z_]+)\([^']*\)','([a-f0-9]{32})',/g)];
  assert.equal(hashes.length, 11, 'Kesiapan memeriksa seluruh fungsi aplikasi dan media');
  for (const [, name, hash] of hashes) {
    const body = schema.match(
      new RegExp(
        'create or replace function public\\.' +
          name +
          '\\([\\s\\S]*?\\nas \\$\\$([\\s\\S]*?)\\$\\$;',
        'i',
      ),
    )?.[1];
    assert.ok(body, 'Fungsi kesiapan tersedia pada skema: ' + name);
    assert.equal(
      hash,
      createHash('md5').update(body).digest('hex'),
      'Hash kesiapan mengikuti skema: ' + name,
    );
  }
  for (const role of ['anon', 'authenticated'])
    for (const signature of [
      'public.media_url_path(text)',
      'public.media_reference_paths(text,jsonb)',
    ]) {
      assert.ok(
        readiness.includes(`('${role}','${signature}',false)`),
        'Kesiapan memeriksa penolakan helper media: ' + role + ' ' + signature,
      );
    }
  const policyRegressions = [
    [
      'alter policy "baca produk anon" on public.products using (true);',
      'policy:public.products.baca produk anon',
      'produk tersembunyi terbuka',
    ],
    [
      'alter policy "baca produk admin" on public.products using (true);',
      'policy:public.products.baca produk admin',
      'produk admin terbuka bagi nonadmin',
    ],
    [
      'alter policy "admin produk" on public.products with check (true);',
      'policy:public.products.admin produk',
      'tulis produk melewati admin',
    ],
    [
      'alter policy "baca arsip" on public.archive using (false);',
      'policy:public.archive.baca arsip',
      'baca arsip tidak sesuai',
    ],
    [
      'alter policy "admin arsip" on public.archive using (true);',
      'policy:public.archive.admin arsip',
      'tulis arsip melewati admin',
    ],
    [
      'alter policy "baca tampilan" on public.site using (false);',
      'policy:public.site.baca tampilan',
      'baca tampilan tidak sesuai',
    ],
    [
      'alter policy "pembeli buat pesanan" on public.orders with check (false);',
      'policy:public.orders.pembeli buat pesanan',
      'buat pesanan tidak sesuai',
    ],
    [
      'alter policy "admin pesanan" on public.orders using (true);',
      'policy:public.orders.admin pesanan',
      'baca pesanan terbuka bagi nonadmin',
    ],
    [
      'alter policy "audit tulis" on public.audit_log with check (true);',
      'policy:public.audit_log.audit tulis',
      'tulis audit melewati admin',
    ],
    [
      'alter policy "audit baca" on public.audit_log using (true);',
      'policy:public.audit_log.audit baca',
      'baca audit terbuka bagi nonadmin',
    ],
    [
      'alter policy "admin pesanan" on public.orders to anon,authenticated;',
      'policy:public.orders.admin pesanan',
      'role policy berubah',
    ],
    [
      'drop policy "audit tulis" on public.audit_log; create policy "audit tulis" on public.audit_log for all to authenticated using (public.is_admin()) with check (public.is_admin());',
      'policy:public.audit_log.audit tulis',
      'perintah policy berubah',
    ],
    [
      'drop policy "baca arsip" on public.archive; create policy "baca arsip" on public.archive as restrictive for select using (true);',
      'policy:public.archive.baca arsip',
      'jenis policy berubah',
    ],
    [
      'drop policy "baca produk admin" on public.products;',
      'policy:public.products.baca produk admin',
      'policy wajib hilang',
    ],
    ...['products', 'archive', 'site', 'orders', 'audit_log'].map((table) => [
      `create policy "fixture unexpected" on public.${table} for select to anon using (true);`,
      `policy:public.${table}.unexpected_permissive_closed`,
      `policy tambahan membuka ${table} bagi anon`,
    ]),
    [
      'create policy "fixture authenticated" on public.orders for select to authenticated using (true);',
      'policy:public.orders.unexpected_permissive_closed',
      'policy tambahan membuka pesanan bagi authenticated',
    ],
    [
      'create policy "fixture public" on public.audit_log for select using (true);',
      'policy:public.audit_log.unexpected_permissive_closed',
      'policy tambahan berlaku bagi PUBLIC',
    ],
    [
      'create role readiness_reader; grant readiness_reader to anon; create policy "fixture inherited" on public.orders for select to readiness_reader using (true);',
      'policy:public.orders.unexpected_permissive_closed',
      'policy role turunan membuka pesanan',
    ],
    [
      'alter policy "media cleanup delete guard" on storage.objects using (true);',
      'policy:storage.objects.media cleanup delete guard',
      'guard Storage dilonggarkan',
    ],
    ['alter role anon bypassrls;', 'role:anon.rls_enforced', 'anon melewati RLS'],
    [
      'alter role authenticated superuser;',
      'role:authenticated.rls_enforced',
      'authenticated menjadi superuser',
    ],
  ]
    .map(
      ([change, check, label]) => `savepoint readiness_policy;
${change}
select pg_temp.check_result((select not ready from pg_temp.readiness() where check_name='${check}'),'kesiapan mendeteksi ${label}');
rollback to savepoint readiness_policy;
release savepoint readiness_policy;`,
    )
    .join('\n');
  const adminRegressions = [
    ['select true;', 'sql security definer stable', 'admin selalu true'],
    [
      "select exists(select 1 from auth.users where id=auth.uid() and email='custom@example.invalid') or true;",
      'sql security definer stable',
      'kondisi admin dilewati',
    ],
    [
      "select exists(select 1 from auth.users where id=auth.uid() and email='custom@example.invalid'); select true;",
      'sql security definer stable',
      'statement tambahan pada admin',
    ],
    [
      'select auth.uid() is not null;',
      'sql security definer stable',
      'definisi admin kustom belum ditinjau',
    ],
    ['begin return true; end;', 'plpgsql security definer stable', 'bahasa fungsi admin berubah'],
    [
      "select exists(select 1 from auth.users where id=auth.uid() and email='custom@example.invalid');",
      'sql security invoker stable',
      'fungsi admin bukan security definer',
    ],
    [
      "select exists(select 1 from auth.users where id=auth.uid() and email='custom@example.invalid');",
      'sql security definer volatile',
      'volatilitas fungsi admin berubah',
    ],
    [
      "select exists(select 1 from auth.users where id=auth.uid() and email='custom@example.invalid');",
      'sql security definer stable set search_path=public,pg_catalog',
      'search_path admin belum ditinjau',
    ],
  ]
    .map(
      ([body, attributes, label]) => `savepoint readiness_admin;
create or replace function public.is_admin() returns boolean language ${attributes} as $admin_fixture$${body}$admin_fixture$;
select pg_temp.check_result((select not ready from pg_temp.readiness() where check_name='admin:definition_matches'),'kesiapan mendeteksi ${label}');
rollback to savepoint readiness_admin;
release savepoint readiness_admin;`,
    )
    .join('\n');
  const payload = JSON.stringify({
    no: 'TEST-RPC',
    items: [{ id: 'public', n: 'Nama palsu', p: 1, z: 'M', q: 1 }],
    ship: 25000,
    total: 125000,
    info: customerInfo,
  });
  return `begin;
do $$ begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
-- Fixture ini hanya untuk database PostgreSQL test kosong, bukan Supabase live.
create schema auth;
create schema storage;
create table auth.users(id uuid primary key,email text);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid;
$$;
create table storage.buckets(id text primary key,name text,public boolean);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb);
alter table storage.objects enable row level security;
${schema}
${schema}
grant usage on schema public,auth,storage to anon,authenticated;
grant select,insert,update,delete on all tables in schema public,storage to anon,authenticated;
revoke all on public.media_cleanup_claims from anon,authenticated;
insert into auth.users values
  ('00000000-0000-0000-0000-000000000001','halo@heritiersduvide.id'),
  ('00000000-0000-0000-0000-000000000002','customer@example.invalid');
insert into public.products(id,n,p,hidden) values('public','Nama asli',100000,false),('hidden','Tersembunyi',100000,true);
create temporary table test_payload(payload jsonb);
insert into test_payload values('${payload.replaceAll("'", "''")}'::jsonb);
grant select on test_payload to anon,authenticated;
create function pg_temp.check_result(ok boolean,label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'FAIL %',label; end if;
  raise notice 'PASS %',label;
end;
$$;
create function pg_temp.expect_error(statement text,pattern text,label text) returns void language plpgsql as $$
begin
  begin execute statement;
  exception when others then
    if sqlerrm not like '%' || pattern || '%' then raise exception 'FAIL %: %',label,sqlerrm; end if;
    raise notice 'PASS %',label;return;
  end;
  raise exception 'FAIL %: operasi diterima',label;
end;
$$;
do $$ begin
  execute format('grant usage on schema %I to anon,authenticated',pg_my_temp_schema()::regnamespace::text);
end $$;
set local search_path = pg_catalog;
create temporary table test_readiness as ${readinessQuery}
create function pg_temp.readiness() returns table(check_name text,ready boolean)
language sql set search_path=pg_catalog as $readiness$${readinessQuery}$readiness$;
set local search_path = public;
select pg_temp.check_result((select count(*)=73 and bool_and(ready) from test_readiness),'73 pemeriksaan metadata menyatakan skema terbaru siap');
${policyRegressions}
${adminRegressions}
savepoint readiness_custom;
create or replace function public.is_admin() returns boolean language sql security definer stable as $custom_admin$
select exists(select 1 from auth.users where id=auth.uid() and email='admin''custom@example.invalid');
$custom_admin$;
select pg_temp.check_result((select ready from pg_temp.readiness() where check_name='admin:definition_matches'),'template admin menerima literal email khusus dengan apostrof');
rollback to savepoint readiness_custom;
release savepoint readiness_custom;
savepoint readiness_other_bucket;
create policy "fixture other bucket" on storage.objects for all to anon using (bucket_id='fixture-other') with check (bucket_id='fixture-other');
create policy "fixture restrictive" on public.orders as restrictive for select to anon using (false);
create role readiness_unrelated;
create policy "fixture unrelated role" on public.orders for select to readiness_unrelated using (true);
select pg_temp.check_result((select count(*)=73 and bool_and(ready) from pg_temp.readiness()),'policy bucket lain dan policy tanpa perluasan akses aplikasi tetap diterima');
rollback to savepoint readiness_other_bucket;
release savepoint readiness_other_bucket;
select pg_temp.check_result((select count(*)=73 and bool_and(ready) from pg_temp.readiness()),'seluruh fixture policy dan admin dipulihkan sesudah regresi');
set local role anon;
select pg_temp.check_result((select count(*)=1 from public.products),'anon hanya membaca produk publik');
select pg_temp.check_result((select public.place_order('10000000-0000-0000-0000-000000000001',payload) = jsonb_build_object('no','TEST-RPC') from test_payload),'RPC hanya mengembalikan nomor');
select pg_temp.check_result((select public.place_order('10000000-0000-0000-0000-000000000001',payload) = jsonb_build_object('no','TEST-RPC') from test_payload),'retry identik berhasil');
select pg_temp.check_result((select count(*)=0 from public.orders),'anon tidak membaca pesanan');
select pg_temp.expect_error($q$select public.admin_set_site('heroM','https://example.invalid/hero.webp')$q$,'permission denied','anon ditolak mengubah tampilan');
select pg_temp.expect_error($q$select public.admin_delete_all('products')$q$,'permission denied','anon ditolak menghapus semua');
select pg_temp.expect_error($q$select public.place_order('10000000-0000-0000-0000-000000000001',jsonb_set(payload,'{total}','1')) from test_payload$q$,'data berbeda','request UUID tidak dapat digunakan ulang dengan perubahan');
select pg_temp.expect_error($q$insert into public.orders(no,items,total,ship,info) select null,payload->'items',125000,25000,null from test_payload$q$,'nomor pesanan wajib','insert langsung tanpa kontak ditolak');
reset role;
select pg_temp.check_result((select count(*)=1 from public.orders),'retry hanya membuat satu pesanan');
select pg_temp.check_result((select items->0->>'n'='Nama asli' and items->0->>'p'='100000' and status='baru' and ts>0 from public.orders),'rincian pesanan berasal dari server');
update public.products set hidden=true,p=200000 where id='public';
set local role anon;
select pg_temp.check_result((select public.place_order('10000000-0000-0000-0000-000000000001',payload) = jsonb_build_object('no','TEST-RPC') from test_payload),'hasil lama tetap dapat dikonfirmasi setelah produk berubah');
reset role;
update public.products set hidden=false,p=100000 where id='public';
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
select pg_temp.check_result((select count(*)=1 from public.products),'nonadmin login membaca produk publik');
select pg_temp.check_result((select count(*)=0 from public.orders),'nonadmin tidak membaca pesanan');
select pg_temp.expect_error($q$select public.admin_set_site('heroM','https://example.invalid/hero.webp')$q$,'akses admin diperlukan','nonadmin ditolak mengubah tampilan');
select pg_temp.expect_error($q$select public.admin_delete_all('products')$q$,'akses admin diperlukan','nonadmin ditolak menghapus semua');
select pg_temp.expect_error($q$insert into public.products(id,n,p) values('forbidden','Forbidden',1)$q$,'row-level security','nonadmin ditolak menulis produk');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
select pg_temp.check_result((select count(*)=2 from public.products),'admin membaca produk tersembunyi');
select pg_temp.check_result((select count(*)=1 from public.orders),'admin membaca pesanan');
select pg_temp.expect_error($q$select public.admin_delete_all('site')$q$,'target penghapusan tidak dikenal','target hapus dibatasi');
select pg_temp.check_result(public.admin_set_site('heroM','https://example.invalid/hero.webp')=
  '{"previous":null,"data":{"heroM":"https://example.invalid/hero.webp"}}'::jsonb,'RPC tampilan membuat konfigurasi pertama');
select pg_temp.check_result(public.admin_set_site('heroW','https://example.invalid/woman.webp')=
  '{"previous":null,"data":{"heroM":"https://example.invalid/hero.webp","heroW":"https://example.invalid/woman.webp"}}'::jsonb,'slot baru mempertahankan slot sebelumnya');
select pg_temp.check_result(public.admin_set_site('heroM','https://example.invalid/new.webp')->'previous'=
  '"https://example.invalid/hero.webp"'::jsonb,'RPC mengembalikan referensi media sebelumnya');
select pg_temp.check_result(public.admin_set_site('heroM',null)=
  '{"previous":"https://example.invalid/new.webp","data":{"heroW":"https://example.invalid/woman.webp"}}'::jsonb,'reset hanya menghapus slot yang diminta');
select pg_temp.check_result(public.admin_set_site('heroM')=
  '{"previous":null,"data":{"heroW":"https://example.invalid/woman.webp"}}'::jsonb,'reset slot yang belum ada tetap idempoten');
select pg_temp.expect_error($q$insert into public.site(id,data) values('bypass','{}')$q$,'row-level security','admin tidak dapat melewati RPC melalui insert langsung');
select pg_temp.expect_error($q$insert into public.site(id,data) values('config','{}') on conflict(id) do update set data=excluded.data$q$,'row-level security','upsert client lama ditolak');
update public.site set data='{}'::jsonb where id='config';
select pg_temp.check_result((select data='{"heroW":"https://example.invalid/woman.webp"}'::jsonb from public.site where id='config'),'update langsung tidak mengubah konfigurasi');
delete from public.site where id='config';
select pg_temp.check_result((select count(*)=1 from public.site where id='config'),'delete langsung tidak menghapus konfigurasi');
select pg_temp.expect_error($q$select public.admin_set_site(null,'https://example.invalid/hero.webp')$q$,'slot tampilan tidak dikenal','slot null ditolak');
select pg_temp.expect_error($q$select public.admin_set_site('unknown','https://example.invalid/hero.webp')$q$,'slot tampilan tidak dikenal','slot tidak dikenal ditolak');
select pg_temp.expect_error($q$select public.admin_set_site('video','http://example.invalid/video.mp4')$q$,'URL tampilan','URL HTTP ditolak');
select pg_temp.expect_error($q$select public.admin_set_site('video','javascript:alert(1)')$q$,'URL tampilan','URL skrip ditolak');
select pg_temp.expect_error($q$select public.admin_set_site('video','https://example.invalid/white space')$q$,'URL tampilan','URL berisi spasi ditolak');
select pg_temp.expect_error($q$select public.admin_set_site('video','')$q$,'URL tampilan','URL kosong ditolak');
select pg_temp.expect_error($q$select public.admin_set_site('video','https:///video.mp4')$q$,'URL tampilan','URL tanpa host ditolak');
select pg_temp.expect_error($q$select public.admin_set_site('video','https://fixture-user:fixture-password@example.invalid/video.mp4')$q$,'URL tampilan','URL berkredensial fixture ditolak');
select pg_temp.check_result((select data='{"heroW":"https://example.invalid/woman.webp"}'::jsonb from public.site where id='config'),'validasi gagal tidak mengubah konfigurasi');
select public.admin_set_site('video','https://example.invalid/video.mp4');
select pg_temp.check_result(public.admin_set_site('videoM','https://example.invalid/mobile.mp4')->'data'=
  '{"heroW":"https://example.invalid/woman.webp","video":"https://example.invalid/video.mp4","videoM":"https://example.invalid/mobile.mp4"}'::jsonb,'kedua slot video tersimpan bersama');
reset role;
update public.site set data=data||'{"futureKey":{"keep":true}}'::jsonb where id='config';
set local role authenticated;
select pg_temp.check_result(public.admin_set_site('heroM','https://example.invalid/again.webp')->'data'->'futureKey'=
  '{"keep":true}'::jsonb,'patch mempertahankan key lain yang tidak dikenal');
reset role;
update public.site set data='[]'::jsonb where id='config';
set local role authenticated;
select pg_temp.expect_error($q$select public.admin_set_site('heroM','https://example.invalid/hero.webp')$q$,'konfigurasi tampilan tidak valid','konfigurasi bukan object ditolak');
select pg_temp.check_result((select data='[]'::jsonb from public.site where id='config'),'konfigurasi tidak valid tidak ditimpa');
reset role;
update public.site set data='{"heroW":"https://example.invalid/woman.webp"}'::jsonb where id='config';
create function pg_temp.refuse_site() returns trigger language plpgsql as $$
begin raise exception 'site refused';end;
$$;
create trigger refuse_site before update on public.site for each row execute function pg_temp.refuse_site();
set local role authenticated;
select pg_temp.expect_error($q$select public.admin_set_site('heroM','https://example.invalid/hero.webp')$q$,'site refused','kegagalan update membatalkan patch tampilan');
select pg_temp.check_result((select data='{"heroW":"https://example.invalid/woman.webp"}'::jsonb from public.site where id='config'),'data tampilan tetap utuh setelah update gagal');
reset role;
drop trigger refuse_site on public.site;
create function pg_temp.refuse_audit() returns trigger language plpgsql as $$
begin raise exception 'audit refused';end;
$$;
create trigger refuse_audit before insert on public.audit_log for each row execute function pg_temp.refuse_audit();
set local role authenticated;
select pg_temp.expect_error($q$select public.admin_delete_all('products')$q$,'audit refused','audit gagal membatalkan hapus semua');
reset role;
select pg_temp.check_result((select count(*)=2 from public.products) and (select count(*)=0 from public.audit_log),'data tetap utuh setelah audit gagal');
drop trigger refuse_audit on public.audit_log;
set local role authenticated;
select pg_temp.check_result(public.admin_delete_all('products')=2,'hapus semua mengembalikan jumlah data');
select pg_temp.check_result((select count(*)=0 from public.products) and (select count(*)=1 from public.audit_log where action='hapus_semua' and target='products'),'penghapusan dan audit berhasil bersama');
reset role;
-- Konfigurasi admin khusus membuktikan migrasi tidak mengembalikan email bawaan.
update auth.users set email='custom-admin@example.invalid' where id='00000000-0000-0000-0000-000000000001';
create or replace function public.is_admin()
returns boolean language sql security definer stable as $custom$
  select exists(select 1 from auth.users where id=auth.uid() and email='custom-admin@example.invalid');
$custom$;
create temporary table migration_before as
  select (select data from public.site where id='config') as site_data,
    pg_get_functiondef('public.is_admin()'::regprocedure) as admin_definition;
create policy "admin tampilan" on public.site for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop function public.admin_set_site(text,text);
-- Hanya wrapper transaksi luar dilepas agar seluruh fixture tetap di-ROLLBACK.
${migrationBody}
select pg_temp.check_result((select site_data=(select data from public.site where id='config') from migration_before),'migrasi mempertahankan konfigurasi yang sudah ada');
select pg_temp.check_result((select admin_definition=pg_get_functiondef('public.is_admin()'::regprocedure) from migration_before),'migrasi mempertahankan definisi admin khusus');
select pg_temp.check_result(not exists(select 1 from pg_policies where schemaname='public' and tablename='site' and policyname='admin tampilan'),'migrasi menghapus policy tulis client lama');
${migrationBody}
select pg_temp.check_result((select site_data=(select data from public.site where id='config') and admin_definition=pg_get_functiondef('public.is_admin()'::regprocedure) from migration_before),'migrasi ulang mempertahankan konfigurasi dan definisi admin');
set local role authenticated;
select pg_temp.check_result(public.admin_set_site('heroM','https://example.invalid/migrated.webp')->'data'=
  '{"heroM":"https://example.invalid/migrated.webp","heroW":"https://example.invalid/woman.webp"}'::jsonb,'RPC hasil migrasi menerima admin khusus dan mempertahankan slot lama');
select pg_temp.expect_error($q$insert into public.site(id,data) values('config','{}') on conflict(id) do update set data=excluded.data$q$,'row-level security','migrasi ulang tetap menolak upsert client lama');
reset role;
-- Migrasi pesanan tidak boleh mengembalikan email admin, hak fungsi, atau trigger bawaan.
revoke all on function public.orders_insert_guard() from public, anon, authenticated;
grant execute on function public.orders_insert_guard() to authenticated;
create temporary table order_migration_before as
  select (select data from public.site where id='config') as site_data,
    pg_get_functiondef('public.is_admin()'::regprocedure) as admin_definition,
    p.oid as guard_oid,p.proowner as guard_owner,p.proacl as guard_acl,
    (select pg_get_triggerdef(t.oid) from pg_trigger t where t.tgrelid='public.orders'::regclass and t.tgname='orders_insert_guard') as trigger_definition
  from pg_proc p where p.oid='public.orders_insert_guard()'::regprocedure;
${legacyGuard}
select pg_temp.check_result(position('public.orders:minute-limit' in pg_get_functiondef('public.orders_insert_guard()'::regprocedure))=0,'fixture guard lama belum memiliki kunci batas pesanan');
set local search_path = pg_catalog;
create temporary table old_order_readiness as ${readinessQuery}
set local search_path = public;
select pg_temp.check_result((select not ready from old_order_readiness where check_name='function:public.orders_insert_guard()'),'pemeriksaan kesiapan mendeteksi guard pesanan lama');
${orderMigrationBody}
select pg_temp.check_result(position('public.orders:minute-limit' in pg_get_functiondef('public.orders_insert_guard()'::regprocedure))>0,'migrasi pesanan memasang kunci batas pesanan');
select pg_temp.check_result((select b.guard_oid=p.oid and b.guard_owner=p.proowner and b.guard_acl is not distinct from p.proacl from order_migration_before b,pg_proc p where p.oid='public.orders_insert_guard()'::regprocedure),'migrasi pesanan mempertahankan identitas, pemilik, dan hak fungsi khusus');
select pg_temp.check_result((select b.trigger_definition=pg_get_triggerdef(t.oid) from order_migration_before b,pg_trigger t where t.tgrelid='public.orders'::regclass and t.tgname='orders_insert_guard'),'migrasi pesanan mempertahankan trigger yang terpasang');
select pg_temp.check_result((select site_data=(select data from public.site where id='config') and admin_definition=pg_get_functiondef('public.is_admin()'::regprocedure) from order_migration_before),'migrasi pesanan mempertahankan konfigurasi dan definisi admin khusus');
${orderMigrationBody}
select pg_temp.check_result((select b.guard_oid=p.oid and b.guard_owner=p.proowner and b.guard_acl is not distinct from p.proacl and b.site_data=(select data from public.site where id='config') and b.admin_definition=pg_get_functiondef('public.is_admin()'::regprocedure) from order_migration_before b,pg_proc p where p.oid='public.orders_insert_guard()'::regprocedure),'migrasi pesanan ulang mempertahankan hak, pemilik, konfigurasi, dan admin khusus');
select pg_temp.check_result((select b.trigger_definition=pg_get_triggerdef(t.oid) from order_migration_before b,pg_trigger t where t.tgrelid='public.orders'::regclass and t.tgname='orders_insert_guard'),'migrasi pesanan ulang mempertahankan trigger yang terpasang');
-- Semua baris berikut milik fixture ini; token UUID membedakan rekaman yang dibuat ulang.
insert into public.products(id,n,p,revision) values('revision-product','Revision fixture',100000,'11111111-1111-4111-8111-111111111111');
insert into public.archive(id,n,p,season,revision) values('revision-archive','Revision archive fixture',100000,'pria:rtw','11111111-1111-4111-8111-111111111111');
create temporary table record_tokens as select
  (select revision from public.products where id='revision-product') as product_revision,
  (select revision from public.archive where id='revision-archive') as archive_revision;
grant select on record_tokens to anon,authenticated;
select pg_temp.check_result((select product_revision<>'11111111-1111-4111-8111-111111111111'::uuid from record_tokens),'insert produk memakai token server');
select pg_temp.check_result((select archive_revision<>'11111111-1111-4111-8111-111111111111'::uuid from record_tokens),'insert arsip memakai token server');
set local role authenticated;
with changed as (
  update public.products set p=150000,revision='11111111-1111-4111-8111-111111111111'
  where id='revision-product' and revision=(select product_revision from record_tokens) returning revision
)
select pg_temp.check_result((select count(*)=1 and bool_and(revision<>(select product_revision from record_tokens)
  and revision<>'11111111-1111-4111-8111-111111111111'::uuid) from changed),'update produk dengan token cocok memberi token baru');
with changed as (
  update public.products set hidden=true,p=100000 where id='revision-product'
    and revision=(select product_revision from record_tokens) returning id
)
select pg_temp.check_result((select count(*)=0 from changed),'draft produk lama tidak menimpa perubahan terbaru');
select pg_temp.check_result((select p=150000 and not hidden from public.products where id='revision-product'),'harga terbaru tetap utuh setelah draft lama ditolak');
reset role;
create temporary table updated_record_tokens as select revision from public.products where id='revision-product';
set local role authenticated;
insert into public.products(id,n,p,revision) values('revision-product','Legacy writer',160000,'11111111-1111-4111-8111-111111111111')
on conflict(id) do update set p=excluded.p,revision=excluded.revision;
reset role;
select pg_temp.check_result((select p=160000 and revision<>(select revision from updated_record_tokens)
  and revision<>'11111111-1111-4111-8111-111111111111'::uuid from public.products where id='revision-product'),'upsert client lama mengganti token dan mengabaikan token kiriman');
set local role authenticated;
with changed as (
  update public.archive set p=150000 where id='revision-archive'
    and revision=(select archive_revision from record_tokens) returning revision
)
select pg_temp.check_result((select count(*)=1 and bool_and(revision<>(select archive_revision from record_tokens)) from changed),'update arsip dengan token cocok memberi token baru');
with changed as (
  update public.archive set n='Stale archive',p=100000 where id='revision-archive'
    and revision=(select archive_revision from record_tokens) returning id
)
select pg_temp.check_result((select count(*)=0 from changed),'draft arsip lama ditolak');
delete from public.products where id='revision-product';
with changed as (
  update public.products set n='Deleted draft' where id='revision-product'
    and revision=(select product_revision from record_tokens) returning id
)
select pg_temp.check_result((select count(*)=0 from changed),'simpan draft tidak membuat kembali produk yang sudah dihapus');
insert into public.products(id,n,p) values('revision-product','Recreated fixture',200000);
select pg_temp.check_result((select revision<>(select product_revision from record_tokens) from public.products where id='revision-product'),'produk dengan ID yang dipakai ulang mendapat token berbeda');
with changed as (
  update public.products set n='Stale recreated draft',p=100000 where id='revision-product'
    and revision=(select product_revision from record_tokens) returning id
)
select pg_temp.check_result((select count(*)=0 from changed),'draft lama tidak menimpa produk dengan ID yang dibuat ulang');
select pg_temp.expect_error($q$insert into public.products(id,n,p) values('revision-product','Duplicate fixture',100000)$q$,'duplicate key','insert produk baru tidak menimpa ID yang sudah ada');
select pg_temp.expect_error($q$select public.admin_record_revision()$q$,'permission denied','authenticated tidak memanggil helper revisi langsung');
reset role;
set local role anon;
select pg_temp.expect_error($q$select public.admin_record_revision()$q$,'permission denied','anon tidak memanggil helper revisi langsung');
reset role;
create temporary table revision_migration_before as select
  pg_get_functiondef('public.is_admin()'::regprocedure) as admin_definition,
  (select jsonb_agg(to_jsonb(pr) order by id) from public.products pr) as product_rows,
  (select jsonb_agg(to_jsonb(a) order by id) from public.archive a) as archive_rows;
${revisionMigrationBody}
${revisionMigrationBody}
select pg_temp.check_result((select admin_definition=pg_get_functiondef('public.is_admin()'::regprocedure)
  and product_rows=(select jsonb_agg(to_jsonb(pr) order by id) from public.products pr)
  and archive_rows=(select jsonb_agg(to_jsonb(a) order by id) from public.archive a)
  from revision_migration_before),'migrasi revisi dua kali mempertahankan data token dan definisi admin khusus');
set local search_path = pg_catalog;
create temporary table revision_readiness as ${readinessQuery}
set local search_path = public;
select pg_temp.check_result((select count(*)=73 and bool_and(ready) from revision_readiness),'73 pemeriksaan metadata siap setelah migrasi revisi ulang');
rollback;
`;
}

if (require.main === module) {
  const database = process.argv[2];
  if (!database || !/^[a-zA-Z][a-zA-Z0-9_]*_test$/.test(database)) {
    console.error(
      'Pakai database test kosong: node tests/supabase-integration.cjs <nama_database_test>',
    );
    process.exitCode = 1;
  } else {
    const result = spawnSync(
      'psql',
      ['--no-psqlrc', '--no-password', '--dbname', database, '--set', 'ON_ERROR_STOP=1'],
      { input: buildSQL(), encoding: 'utf8' },
    );
    if (result.error) {
      console.error('Tidak dapat menjalankan psql: ' + result.error.code);
      process.exitCode = 1;
    } else {
      process.stdout.write(result.stdout || '');
      process.stderr.write(result.stderr || '');
      process.exitCode = result.status ?? 1;
    }
  }
}
module.exports = { buildSQL };
