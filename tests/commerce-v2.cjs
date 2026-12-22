// npm ci --ignore-scripts --prefix tests/fixtures
// PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres bash tests/verify-postgres.sh
// Requires a disposable local PostgreSQL cluster with CREATEDB and CREATEROLE.
const { Client } = require('pg');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { customerInfo } = require('./orders-guard.cjs');
const sql = (name) => readFileSync(__dirname + '/../' + name, 'utf8');

async function run() {
  if (!['localhost', '127.0.0.1', '::1'].includes(process.env.PGHOST))
    throw Error('Set PGHOST to localhost');
  const database = 'x_v2_' + randomUUID().replaceAll('-', '') + '_test';
  const root = new Client({ database: 'postgres' }),
    a = new Client({ database }),
    b = new Client({ database });
  await root.connect();
  await root.query('create database ' + database);
  try {
    await a.connect();
    await b.connect();
    await a.query(`
      do $$ begin
        if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
        if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
      end $$;
      create schema auth; create schema storage;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create table storage.buckets(id text primary key,name text,public boolean);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb);
      alter table storage.objects enable row level security;
      ${sql('supabase.sql')}
      -- Model hosted table grants relevant to the dashboard. RLS still applies.
      grant select on public.orders to authenticated;
      grant update(status) on public.orders to authenticated;
      insert into products(id,n,p) values('A','Tee',100000);
      ${sql('migrations/20261219_commerce_v2.sql')}
      ${sql('migrations/20261219_commerce_v2.sql')}
      ${sql('migrations/20261220_store.sql')}
      ${sql('migrations/20261222_client_services.sql')}
      ${sql('migrations/20261223_members.sql')}
      ${sql('migrations/20261224_operations.sql')}
      ${sql('migrations/20261225_checkout.sql')}
      ${sql('migrations/20261226_payment_info.sql')}
      ${sql('migrations/20261226_payment_info.sql')}
      update hdv_internal.snapshots set payload=jsonb_build_object('products',jsonb_build_array(100000));
    `);
    const item = { id: 'A', n: 'Tee', p: 100000, z: 'M', q: 1 };
    const make = (items = [item], ship = 25000, info = customerInfo) => {
      const id = randomUUID();
      return [
        id,
        {
          no: 'X-' + id.toUpperCase(),
          items,
          info,
          ship,
          total: ship + items.reduce((n, i) => n + i.q * 100000, 0),
        },
      ];
    };
    const buy = (db, args) => db.query('select public.place_order($1,$2)', args);
    const stock = async () =>
      Number((await a.query("select stock->>'M' qty from products where id='A'")).rows[0].qty);
    const set = (args, status) =>
      a.query('update orders set status=$1 where request_id=$2', [status, args[0]]);
    await assert.rejects(buy(a, make()), /Stok/);
    await assert.rejects(a.query(`update products set stock='{"M":-1}'`), /Stok/);
    await a.query(`update products set stock='{"M":1}';`);
    await assert.rejects(buy(a, make([item, item])), /Stok/);
    await assert.rejects(
      buy(a, make([item], 25000, { ...customerInfo, country: 'Malaysia' })),
      /ongkir/,
    );
    assert.equal(await stock(), 1);
    const orders = [make(), make()];
    const race = await Promise.allSettled([buy(a, orders[0]), buy(b, orders[1])]);
    assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1);
    assert.match(race.find((x) => x.reason).reason.message, /Stok/);
    const winner = orders[race.findIndex((x) => x.status === 'fulfilled')];
    await buy(a, winner);
    assert.equal(await stock(), 0);
    await assert.rejects(set(winner, 'dikirim'), /status/);
    await assert.rejects(a.query('delete from orders'), /aktif/);
    await set(winner, 'dibatalkan');
    await set(winner, 'dibatalkan');
    assert.equal(await stock(), 1);
    await a.query("insert into shipping_rates values ('Indonesia','Bali',31000,null)");
    await assert.rejects(buy(a, make()), /ongkir/);
    const online = make([item], 31000, { ...customerInfo, pay: 'Midtrans' });
    await b.query('set role anon');
    await buy(b, online);
    await a.query(
      "update orders set payment_url='creating' where status='menunggu';update orders set payment_url='https://app.sandbox.midtrans.com/snap/test' where status='menunggu'",
    );
    for (const state of ['lunas', 'diproses', 'dikirim', 'retur', 'refund'])
      await set(online, state);
    assert.equal(await stock(), 0);
    await a.query(
      "update products set stock='{\"M\":2}';insert into vouchers values('HEMAT',5000,true);insert into store_costs values('A',30000,500)",
    );
    const promo = make([item], 31000, { ...customerInfo, voucher: 'HEMAT' });
    await assert.rejects(buy(a, promo), /total/);
    promo[1].total -= 5000;
    await buy(b, promo);
    const row = (
      await a.query('select cost_total,hold_until,ts from orders where request_id=$1', [promo[0]])
    ).rows[0];
    assert.equal(+row.cost_total, 30000);
    assert.ok(Math.abs(+row.hold_until - Number(row.ts) - 43200000) < 5000);
    const lookup = (email) =>
      b
        .query('select track_purchase($1,$2) as result', [promo[1].no, email])
        .then((r) => r.rows[0].result);
    assert.equal(await lookup('wrong@example.org'), null);
    assert.equal((await lookup(customerInfo.email)).status, 'menunggu');
    await a.query('select expire_store_orders()');
    assert.equal(await stock(), 1);
    await a.query(
      "alter table orders disable trigger order_transition;update orders set hold_until=now()-interval '1 second' where status='menunggu';alter table orders enable trigger order_transition;select expire_store_orders();select expire_store_orders()",
    );
    assert.equal(await stock(), 2);
    assert.equal((await lookup(customerInfo.email)).status, 'kedaluwarsa');
    const quote = (
      await a.query(
        `insert into delivery_quotes(zip,items,service,price) values('12345','[{"id":"A","q":1,"p":100000}]','Courier',9000) returning id`,
      )
    ).rows[0].id;
    const delivery = make([item], 9000, { ...customerInfo, quote });
    await assert.rejects(buy(b, make([item, item], 9000, { ...customerInfo, quote })), /tarif/);
    await buy(b, delivery);
    assert.equal(await stock(), 1);
    await a.query("insert into shipments select id,'JNE','123' from orders where request_id=$1", [
      delivery[0],
    ]);
    assert.equal(
      (
        await b.query('select track_purchase($1,$2) as result', [
          delivery[1].no,
          customerInfo.email,
        ])
      ).rows[0].result.tracking,
      '123',
    );
    for (const status of ['lunas', 'diproses', 'dikirim', 'selesai']) await set(delivery, status);
    const customer = randomUUID(),
      staff = randomUUID();
    await a.query('insert into auth.users values($1,$2,now()),($3,$4,now())', [
      customer,
      customerInfo.email,
      staff,
      'staff@example.invalid',
    ]);
    await b.query('reset role;set role authenticated');
    const login = (uid) => b.query("select set_config('request.jwt.claim.sub',$1,false)", [uid]);
    await login(customer);
    const events = (
      await b.query('select * from purchase_steps() where order_no=$1', [delivery[1].no])
    ).rows;
    assert.deepEqual(
      events.map((x) => x.phase),
      ['selesai', 'dikirim', 'diproses', 'lunas', 'menunggu'],
    );
    assert.ok(Math.abs(events[0].deadline - events[0].at_time - 7 * 86400000) < 2000);
    await assert.rejects(b.query("select catalog_batch('[{}]')"));
    await a.query("update shop_events set deadline=now()-interval '1 hour' where phase='selesai'");
    await assert.rejects(
      b.query("select open_case($1,'retur','Ganti')", [delivery[1].no]),
      /Batas pengajuan/,
    );
    await a.query("update shop_events set deadline=now()+interval '1 hour' where phase='selesai'");
    await b.query("select open_case($1,'ulasan','Bagus','A',5,null)", [delivery[1].no]);
    await b.query("select open_case($1,'tukar','Ukuran M')", [delivery[1].no]);
    assert.equal(
      (await b.query("select product_reviews('A') as reviews")).rows[0].reviews.length,
      0,
    );
    await a.query("insert into store_team(email) values('staff@example.invalid')");
    await b.query("insert into wish_items(product) values('A')");
    const gift = (await a.query("insert into rewards(label,points) values('Test',10) returning id"))
      .rows[0].id;
    await b.query('select claim_reward($1)', [gift]);
    await assert.rejects(b.query('select claim_reward($1)', [gift]));
    await login(staff);
    assert.equal((await b.query('select * from wish_items')).rowCount, 0);
    assert.equal((await b.query('select * from pending_rewards()')).rowCount, 0);
    assert.equal((await b.query('select count(*) n from store_cases')).rows[0].n, '2');
    await b.query("update store_cases set state='disetujui' where kind='ulasan'");
    assert.equal(
      (await b.query("select product_reviews('A') as reviews")).rows[0].reviews[0].stars,
      5,
    );
    await a.query('delete from store_team');
    assert.equal((await b.query('select count(*) n from store_cases')).rows[0].n, '0');
    const owner = randomUUID();
    await a.query("insert into auth.users values($1,'halo@heritiersduvide.id',now())", [owner]);
    await login(owner);
    await b.query("insert into customer_notes values('example@example.invalid','fixture')");
    const original = (await a.query("select id,revision,n,p from products where id='A'")).rows[0];
    const batch = (rows) => b.query('select catalog_batch($1)', [JSON.stringify(rows)]);
    await batch([
      { ...original, color: 'Hitam' },
      { n: 'Draft', p: 90000 },
    ]);
    assert.equal(
      (await a.query("select hidden from products where n='Draft'")).rows[0].hidden,
      true,
    );
    await assert.rejects(batch([{ n: 'Rollback', p: 4000 }, original]), /berubah/);
    assert.equal((await a.query("select * from products where n='Rollback'")).rowCount, 0);
    assert.ok(
      (await b.query('select * from shop_events where before_stock is distinct from after_stock'))
        .rowCount > 0,
    );
    console.log('PASS order timeline, returns, activity, atomic CSV');

    assert.equal((await b.query('select * from pending_rewards()')).rowCount, 1);
    await b.query("update reward_claims set state='ditolak'");
    const oid = (await a.query('select id from orders where no=$1', [delivery[1].no])).rows[0].id;
    await b.query("select note_refund($1,'TEST-123')", [oid]);
    assert.equal((await lookup(customerInfo.email)).status, 'kedaluwarsa');
    assert.equal((await b.query('select * from refund_records')).rowCount, 1);
    await assert.rejects(b.query("select note_refund($1,'TEST-123')", [oid]));
    await a.query(
      "update vouchers set quota=1,flash=true,starts=now()-interval '1 day',ends=now()+interval '1 day' where code='HEMAT';update products set stock='{\"M\":5}' where id='A'",
    );
    const special = () => {
      const args = make([item], 31000, { ...customerInfo, voucher: 'HEMAT' });
      args[1].total -= 5000;
      return args;
    };
    const races = [special(), special()];
    const applied = await Promise.allSettled([buy(a, races[0]), buy(b, races[1])]);
    assert.equal(applied.filter((r) => r.status === 'fulfilled').length, 1);
    const selected = races[applied.findIndex((r) => r.status === 'fulfilled')][1];
    await login(customer);
    const action = (no, act, img = null) =>
      b.query('select manual_order($1,$2,$3)', [no, act, img]);
    assert.equal(await stock(), 4);
    await action(selected.no, 'cancel');
    assert.equal(await stock(), 5);
    await assert.rejects(action(selected.no, 'cancel'));
    assert.equal(await stock(), 5);
    assert.equal((await b.query('select * from live_deals()')).rowCount, 1);
    const transfer = special();
    await buy(a, transfer);
    const number = transfer[1].no;
    await login(staff);
    await assert.rejects(action(number, 'cancel'));
    await login(customer);
    const proof = 'data:image/jpeg;base64,/9j/AAAAAAAAAAA=';
    await action(number, 'upload', proof);
    await assert.rejects(action(number, 'cancel'));
    await assert.rejects(set(transfer, 'lunas'), /Tinjau/);
    assert.equal((await b.query('select * from payment_proofs')).rowCount, 0);
    const review = (approve) =>
      b.query('select review_transfer(order_id,submitted,$1) from payment_proofs', [approve]);
    await login(owner);
    await review(false);
    await login(customer);
    await action(number, 'upload', proof);
    await login(owner);
    await review(true);
    assert.equal(
      (await a.query('select status from orders where no=$1', [number])).rows[0].status,
      'lunas',
    );
    await assert.rejects(review(true));
    const setAsAdmin = (phase) =>
      b.query('update public.orders set status=$1 where no=$2', [phase, number]);
    const transferTrack = () =>
      b
        .query('select track_purchase($1,$2) as result', [number, customerInfo.email])
        .then((r) => r.rows[0].result);
    await login(customer);
    assert.equal((await setAsAdmin('diproses')).rowCount, 0);
    await login(owner);
    assert.equal((await setAsAdmin('diproses')).rowCount, 1);
    assert.equal(
      (
        await b.query(
          "insert into shipments select id,'JNE','FIXTURE-JNE-001' from orders where no=$1",
          [number],
        )
      ).rowCount,
      1,
    );
    for (const phase of ['dikirim', 'selesai']) assert.equal((await setAsAdmin(phase)).rowCount, 1);
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(await transferTrack()).filter(([key]) => key !== 'deadline'),
      ),
      { no: number, status: 'selesai', courier: 'JNE', tracking: 'FIXTURE-JNE-001' },
    );
    assert.equal(
      (
        await b.query('select track_purchase($1,$2) as result', [
          number,
          'unrelated@example.invalid',
        ])
      ).rows[0].result,
      null,
    );

    // A submitted proof does not extend the hold. Expiry releases stock once;
    // after expiry an admin must reconcile separately, not approve stale proof.
    const late = make([item], 31000, { ...customerInfo, pay: 'Transfer bank / virtual account' });
    const beforeLate = await stock();
    await buy(a, late);
    assert.equal(await stock(), beforeLate - 1);
    await login(customer);
    await action(late[1].no, 'upload', proof);
    const pending = (await b.query('select * from my_pending() where order_no=$1', [late[1].no]))
      .rows[0];
    assert.equal(pending.proof, 'ditinjau');
    assert.ok(+pending.deadline > Date.now());
    const lateOrder = (await a.query('select id from orders where no=$1', [late[1].no])).rows[0].id;
    await a.query('begin');
    try {
      await a.query('alter table orders disable trigger order_transition');
      await a.query("update orders set hold_until=now()-interval '1 second' where id=$1", [
        lateOrder,
      ]);
      await a.query('alter table orders enable trigger order_transition');
      await a.query('commit');
    } catch (error) {
      await a.query('rollback');
      throw error;
    }
    await a.query('select expire_store_orders();select expire_store_orders()');
    assert.equal(await stock(), beforeLate);
    assert.equal(
      (await b.query('select * from my_pending() where order_no=$1', [late[1].no])).rowCount,
      0,
    );
    assert.equal(
      (await b.query('select track_purchase($1,$2) as result', [late[1].no, customerInfo.email]))
        .rows[0].result.status,
      'kedaluwarsa',
    );
    await login(owner);
    await assert.rejects(
      b.query(
        'select review_transfer(order_id,submitted,true) from payment_proofs where order_id=$1',
        [lateOrder],
      ),
      /Periksa status atau reservasi/,
    );
    assert.equal(await stock(), beforeLate);
    console.log('PASS complete manual transfer, customer tracking and late-proof reconciliation');

    const bankSQL =
      "update shop_profile set bank_name='BANK UJI',bank_number='1234567890',bank_holder='Toko Uji'";
    await b.query('reset role;set role anon');
    await assert.rejects(b.query(bankSQL), /permission denied/);
    await b.query('reset role;set role authenticated');
    await login(customer);
    assert.equal((await b.query(bankSQL)).rowCount, 0, 'pembeli tidak dapat mengganti rekening');
    await a.query(bankSQL);
    await assert.rejects(a.query('update shop_profile set bank_holder=null'), /bank_check/);
    await assert.rejects(a.query("update shop_profile set bank_number='12 34'"), /bank_check/);
    for (const bad of ['http://example.invalid/q.png', 'javascript:alert(1)', 'https://a@b/q.png'])
      await assert.rejects(a.query('update shop_profile set qris_url=$1', [bad]), /qris_check/);
    await a.query("update shop_profile set qris_url='https://example.invalid/q.png'");
    await b.query('reset role;set role anon');
    assert.equal(
      (await b.query('select bank_number from shop_profile')).rows[0].bank_number,
      '1234567890',
    );
    await b.query('reset role;set role authenticated');
    await login(owner);
    console.log('PASS store bank details are public to read and admin-only to change');

    await a.query('update shop_profile set maintenance=true');
    await assert.rejects(buy(a, make([item], 31000)), /dijeda/);
    await a.query(
      "update shop_profile set maintenance=false;update products set coming=true where id='A'",
    );
    await assert.rejects(buy(a, make([item], 31000)), /diluncurkan/);
    await b.query("select record_view($1,'A'),record_view($1,'A')", [customer]);
    assert.equal((await b.query('select devices from view_counts()')).rows[0].devices, '1');
    console.log('PASS transfer, cancellation, voucher concurrency, maintenance and analytics');
    await a.query('select hdv_internal.capture_store()');
    assert.equal((await a.query('select count(*) n from hdv_internal.snapshots')).rows[0].n, '1');
    for (const table of [
      'orders',
      'products',
      'refund_records',
      'reward_claims',
      'wish_items',
      'store_cases',
      'shop_events',
      'shop_profile',
      'customer_notes',
    ]) {
      await a.query(
        `create temporary table restored_${table} as select r.* from hdv_internal.snapshots s cross join lateral jsonb_populate_recordset(null::public.${table},coalesce(nullif(s.payload->'${table}','null'::jsonb),'[]'::jsonb)) r`,
      );
      const diff = await a.query(
        `(select to_jsonb(t) from restored_${table} t except all select to_jsonb(t) from ${table} t) union all (select to_jsonb(t) from ${table} t except all select to_jsonb(t) from restored_${table} t)`,
      );
      assert.equal(diff.rowCount, 0, table);
    }
    console.log('PASS snapshot restoration, membership, refunds');
    console.log('PASS stock, concurrent orders, retries, rates, payment, shipping, returns');
  } finally {
    await Promise.all([a.end(), b.end()]);
    await root.query('drop database ' + database);
    await root.end();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
