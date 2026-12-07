const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {spawnSync} = require('node:child_process');
const {customerInfo} = require('./orders-guard.cjs');

function buildSQL(){
  const schema=readFileSync(join(__dirname,'..','supabase.sql'),'utf8');
  const payload=JSON.stringify({no:'TEST-RPC',items:[{id:'public',n:'Nama palsu',p:1,z:'M',q:1}],ship:25000,total:125000,info:customerInfo});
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
insert into auth.users values
  ('00000000-0000-0000-0000-000000000001','halo@heritiersduvide.id'),
  ('00000000-0000-0000-0000-000000000002','customer@example.invalid');
insert into public.products(id,n,p,hidden) values('public','Nama asli',100000,false),('hidden','Tersembunyi',100000,true);
create temporary table test_payload(payload jsonb);
insert into test_payload values('${payload.replaceAll("'","''")}'::jsonb);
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
set local role anon;
select pg_temp.check_result((select count(*)=1 from public.products),'anon hanya membaca produk publik');
select pg_temp.check_result((select public.place_order('10000000-0000-0000-0000-000000000001',payload) = jsonb_build_object('no','TEST-RPC') from test_payload),'RPC hanya mengembalikan nomor');
select pg_temp.check_result((select public.place_order('10000000-0000-0000-0000-000000000001',payload) = jsonb_build_object('no','TEST-RPC') from test_payload),'retry identik berhasil');
select pg_temp.check_result((select count(*)=0 from public.orders),'anon tidak membaca pesanan');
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
select pg_temp.expect_error($q$select public.admin_delete_all('products')$q$,'akses admin diperlukan','nonadmin ditolak menghapus semua');
select pg_temp.expect_error($q$insert into public.products(id,n,p) values('forbidden','Forbidden',1)$q$,'row-level security','nonadmin ditolak menulis produk');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
select pg_temp.check_result((select count(*)=2 from public.products),'admin membaca produk tersembunyi');
select pg_temp.check_result((select count(*)=1 from public.orders),'admin membaca pesanan');
select pg_temp.expect_error($q$select public.admin_delete_all('site')$q$,'target penghapusan tidak dikenal','target hapus dibatasi');
reset role;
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
rollback;
`;
}

if(require.main===module){
  const database=process.argv[2];
  if(!database||!/^[a-zA-Z][a-zA-Z0-9_]*_test$/.test(database)){
    console.error('Pakai database test kosong: node tests/supabase-integration.cjs <nama_database_test>');
    process.exitCode=1;
  }else{
    const result=spawnSync('psql',['--no-psqlrc','--no-password','--dbname',database,'--set','ON_ERROR_STOP=1'],{input:buildSQL(),encoding:'utf8'});
    if(result.error){console.error('Tidak dapat menjalankan psql: '+result.error.code);process.exitCode=1;}
    else{process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');process.exitCode=result.status??1;}
  }
}
module.exports={buildSQL};
