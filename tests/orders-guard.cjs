const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {spawnSync} = require('node:child_process');

function buildSQL(){
  const schema=readFileSync(join(__dirname,'..','supabase.sql'),'utf8');
  const guard=schema.match(/create or replace function public\.orders_insert_guard\(\)[\s\S]*?\n\$\$;/i)?.[0];
  if(!guard)throw new Error('orders_insert_guard tidak ditemukan');
  const cases=[
    ['ongkir reguler','shirt','M',25000,125000],
    ['ongkir ekspres','shirt','M',60000,160000],
    ['ongkir null','shirt','M',null,100000,'ongkir tidak dikenal'],
    ['ongkir nol','shirt','M',0,100000,'ongkir tidak dikenal'],
    ['ongkir tidak dikenal','shirt','M',1,100001,'ongkir tidak dikenal'],
    ['ukuran habis','shirt','L',25000,125000,'ukuran tidak tersedia'],
    ['ukuran tidak terdaftar','shirt','XS',25000,125000,'ukuran tidak tersedia'],
    ['ukuran kosong','shirt','',25000,125000,'ukuran tidak tersedia'],
    ['ukuran null','shirt',null,25000,125000,'ukuran item tidak valid'],
    ['ukuran angka','shirt',39,25000,125000,'ukuran item tidak valid'],
    ['ukuran kaos bawaan','default-shirt','M',25000,125000],
    ['ukuran kaos bawaan habis','default-shirt','XS',25000,125000,'ukuran tidak tersedia'],
    ['ukuran sepatu bawaan','shoe','39',25000,225000],
    ['ukuran sepatu salah','shoe','M',25000,225000,'ukuran tidak tersedia'],
    ['satu ukuran','bag','Satu ukuran',25000,325000],
    ['ukuran khusus','custom','CUSTOM',25000,125000],
    ['total dimanipulasi','shirt','M',25000,1,'total pesanan tidak cocok'],
    ['produk tersembunyi','hidden','M',25000,125000,'produk disembunyikan'],
    ['produk dihapus','missing','M',25000,125000,'produk tidak ditemukan']
  ];
  const literal=value=>"'"+String(value).replace(/'/g,"''")+"'";
  const checks=cases.map(([label,id,z,ship,total,error],index)=>{
    const order={no:'TEST-'+index,items:[{id,n:'Produk uji',z,q:1}],ship,total,status:'selesai',ts:0};
    return `select pg_temp.check_order(${literal(label)},${literal(JSON.stringify(order))}::jsonb,${error?literal(error):'null'});`;
  }).join('\n');
  return `begin;
set local search_path = pg_temp, pg_catalog;
create temporary table products (id text primary key, p integer, hidden boolean, z text[], x text[], s text);
create temporary table orders (no text, items jsonb, total integer, info jsonb, ship integer, status text, ts bigint);
insert into products values
  ('shirt',100000,false,array['M','L'],array['L'],'tee'),
  ('default-shirt',100000,false,null,array['XS'],'tee'),
  ('shoe',200000,false,null,null,'shoe'),
  ('bag',300000,false,array[]::text[],null,'bag'),
  ('custom',100000,false,array['CUSTOM'],null,'tee'),
  ('hidden',100000,true,null,null,'tee');
${guard.replace('public.orders_insert_guard','pg_temp.orders_insert_guard')}
create trigger orders_insert_guard before insert on orders
for each row execute function pg_temp.orders_insert_guard();
create function pg_temp.check_order(label text, payload jsonb, expected_error text)
returns void language plpgsql as $$
begin
  begin
    insert into orders (no,items,total,ship,status,ts) values
      (payload->>'no',payload->'items',(payload->>'total')::integer,(payload->>'ship')::integer,payload->>'status',(payload->>'ts')::bigint);
  exception when others then
    if expected_error is null or sqlerrm not like expected_error || '%' then
      raise exception 'FAIL %: %',label,sqlerrm;
    end if;
    raise notice 'PASS %',label;
    return;
  end;
  if expected_error is not null then raise exception 'FAIL %: pesanan tidak ditolak',label; end if;
  raise notice 'PASS %',label;
end;
$$;
${checks}
do $$ begin
  if exists (select 1 from orders where status <> 'baru' or ts is null or ts <= 0) then
    raise exception 'FAIL status atau waktu pesanan';
  end if;
end $$;
rollback;
`;
}

if(require.main===module){
  const database=process.argv[2];
  if(!database||!/^[a-zA-Z][a-zA-Z0-9_]*_test$/.test(database)){
    console.error('Pakai database test terpisah: node tests/orders-guard.cjs <nama_database_test>');
    process.exitCode=1;
  }else{
    // Hanya objek sementara; transaksi selalu dibatalkan setelah pemeriksaan.
    const result=spawnSync('psql',['--no-psqlrc','--dbname',database,'--set','ON_ERROR_STOP=1'],{input:buildSQL(),encoding:'utf8'});
    if(result.error){console.error('Tidak dapat menjalankan psql: '+result.error.code);process.exitCode=1;}
    else{process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');process.exitCode=result.status??1;}
  }
}

module.exports={buildSQL};
