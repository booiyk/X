const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const customerInfo = {
  email: 'customer@example.invalid',
  ln: 'Pembeli uji',
  address: 'Alamat uji',
  city: 'Kota uji',
  prov: 'Bali',
  zip: '12345',
  phone: '0000000000',
  country: 'Indonesia',
  pay: 'QRIS',
};

function buildSQL() {
  const schema = readFileSync(join(__dirname, '..', 'supabase.sql'), 'utf8');
  const guard = schema.match(
    /create or replace function public\.orders_insert_guard\(\)[\s\S]*?\n\$\$;/i,
  )?.[0];
  if (!guard) throw new Error('orders_insert_guard tidak ditemukan');
  const cases = [
    ['ongkir reguler', 'shirt', 'M', 25000, 125000],
    ['ongkir ekspres', 'shirt', 'M', 60000, 160000],
    ['ongkir null', 'shirt', 'M', null, 100000, 'ongkir tidak dikenal'],
    ['ongkir nol', 'shirt', 'M', 0, 100000, 'ongkir tidak dikenal'],
    ['ongkir tidak dikenal', 'shirt', 'M', 1, 100001, 'ongkir tidak dikenal'],
    ['ukuran habis', 'shirt', 'L', 25000, 125000, 'ukuran tidak tersedia'],
    ['ukuran tidak terdaftar', 'shirt', 'XS', 25000, 125000, 'ukuran tidak tersedia'],
    ['ukuran kosong', 'shirt', '', 25000, 125000, 'ukuran tidak tersedia'],
    ['ukuran null', 'shirt', null, 25000, 125000, 'ukuran item tidak valid'],
    ['ukuran angka', 'shirt', 39, 25000, 125000, 'ukuran item tidak valid'],
    ['ukuran kaos bawaan', 'default-shirt', 'M', 25000, 125000],
    ['ukuran kaos bawaan habis', 'default-shirt', 'XS', 25000, 125000, 'ukuran tidak tersedia'],
    ['ukuran sepatu bawaan', 'shoe', '39', 25000, 225000],
    ['ukuran sepatu salah', 'shoe', 'M', 25000, 225000, 'ukuran tidak tersedia'],
    ['satu ukuran', 'bag', 'Satu ukuran', 25000, 325000],
    ['ukuran khusus', 'custom', 'CUSTOM', 25000, 125000],
    ['total dimanipulasi', 'shirt', 'M', 25000, 1, 'total pesanan tidak cocok'],
    ['produk tersembunyi', 'hidden', 'M', 25000, 125000, 'produk disembunyikan'],
    ['produk dihapus', 'missing', 'M', 25000, 125000, 'produk tidak ditemukan'],
  ];
  const literal = (value) => "'" + String(value).replace(/'/g, "''") + "'";
  const scenarios = cases.map(([label, id, z, ship, total, error], index) => ({
    label,
    error,
    order: {
      no: 'TEST-' + index,
      items: [{ id, n: 'Nama palsu', p: 1, z, q: 1 }],
      ship,
      total,
      info: customerInfo,
      status: 'selesai',
      ts: 0,
    },
  }));
  const valid = {
    no: 'TEST-VALID',
    items: [{ id: 'shirt', n: 'Nama palsu', p: 1, z: 'M', q: 1 }],
    ship: 25000,
    total: 125000,
    info: customerInfo,
    status: 'selesai',
    ts: 0,
  };
  const invalid = (label, overrides, error) =>
    scenarios.push({ label, order: { ...valid, ...overrides }, error });
  for (const no of [null, '', '   '])
    invalid('nomor kosong ' + String(no), { no }, 'nomor pesanan wajib diisi');
  for (const info of [
    null,
    [],
    {},
    { ...customerInfo, email: 'invalid' },
    { ...customerInfo, zip: '123' },
    { ...customerInfo, country: 'Unknown' },
    { ...customerInfo, pay: 'Unknown' },
  ])
    invalid(
      'kontak tidak valid ' + JSON.stringify(info),
      { info },
      info === null || Array.isArray(info)
        ? 'informasi pembeli tidak valid'
        : Object.keys(info).length === 0
          ? 'informasi pembeli tidak lengkap'
          : info.zip === '123'
            ? 'kode pos tidak valid'
            : 'kontak atau pilihan checkout tidak valid',
    );
  for (const field of Object.keys(customerInfo))
    invalid(
      'kolom wajib ' + field,
      { info: { ...customerInfo, [field]: null } },
      'informasi pembeli tidak lengkap',
    );
  for (const q of [null, 0, -1, 1.5, '1'])
    invalid(
      'jumlah tidak valid ' + String(q),
      { items: [{ ...valid.items[0], q }] },
      'jumlah item tidak valid',
    );
  scenarios.push({
    label: 'kode pos Singapura',
    order: {
      ...valid,
      no: 'TEST-SG',
      info: { ...customerInfo, country: 'Singapura', zip: '123456' },
    },
  });
  const checks = scenarios
    .map(
      ({ label, order, error }) =>
        `select pg_temp.check_order(${literal(label)},${literal(JSON.stringify(order))}::jsonb,${error ? literal(error) : 'null'});`,
    )
    .join('\n');
  return `begin;
set local search_path = pg_temp, pg_catalog;
create temporary table products (id text primary key, p integer, hidden boolean, z text[], x text[], s text, n text default 'Nama asli');
create temporary table orders (no text, items jsonb, total integer, info jsonb, ship integer, status text, ts bigint);
insert into products(id,p,hidden,z,x,s) values
  ('shirt',100000,false,array['M','L'],array['L'],'tee'),
  ('default-shirt',100000,false,null,array['XS'],'tee'),
  ('shoe',200000,false,null,null,'shoe'),
  ('bag',300000,false,array[]::text[],null,'bag'),
  ('custom',100000,false,array['CUSTOM'],null,'tee'),
  ('hidden',100000,true,null,null,'tee');
${guard.replaceAll('public.orders', 'pg_temp.orders').replaceAll('public.products', 'pg_temp.products')}
create trigger orders_insert_guard before insert on orders
for each row execute function pg_temp.orders_insert_guard();
create function pg_temp.check_order(label text, payload jsonb, expected_error text)
returns void language plpgsql as $$
begin
  begin
    insert into orders (no,items,total,info,ship,status,ts) values
      (payload->>'no',payload->'items',(payload->>'total')::integer,payload->'info',(payload->>'ship')::integer,payload->>'status',(payload->>'ts')::bigint);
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
  if exists (select 1 from orders cross join lateral jsonb_array_elements(items) item where item->>'n' <> 'Nama asli' or (item->>'p')::integer < 100000) then
    raise exception 'FAIL nama atau harga baris berasal dari client';
  end if;
  raise notice 'PASS status, waktu, nama, dan harga berasal dari server';
end $$;
rollback;
`;
}

if (require.main === module) {
  const database = process.argv[2];
  if (!database || !/^[a-zA-Z][a-zA-Z0-9_]*_test$/.test(database)) {
    console.error('Pakai database test terpisah: node tests/orders-guard.cjs <nama_database_test>');
    process.exitCode = 1;
  } else {
    // Hanya objek sementara; transaksi selalu dibatalkan setelah pemeriksaan.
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

module.exports = { buildSQL, customerInfo };
