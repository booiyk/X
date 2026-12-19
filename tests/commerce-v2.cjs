// npm install --prefix /tmp/x-tests pg
// NODE_PATH=/tmp/x-tests/node_modules node tests/commerce-v2.cjs
// Requires a disposable local PostgreSQL cluster with CREATEDB and CREATEROLE.
const {Client}=require('pg');
const {readFileSync}=require('node:fs');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const {customerInfo}=require('./orders-guard.cjs');
const sql=name=>readFileSync(__dirname+'/../'+name,'utf8');

async function run(){
  if(!['localhost','127.0.0.1','::1'].includes(process.env.PGHOST))throw Error('Set PGHOST to localhost');
  const database='x_v2_'+randomUUID().replaceAll('-','')+'_test';
  const root=new Client({database:'postgres'}),a=new Client({database}),b=new Client({database});
  await root.connect();
  await root.query('create database '+database);
  try{
    await a.connect();await b.connect();
    await a.query(`
      do $$ begin
        if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
        if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
      end $$;
      create schema auth; create schema storage;
      create table auth.users(id uuid primary key,email text);
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create table storage.buckets(id text primary key,name text,public boolean);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb);
      alter table storage.objects enable row level security;
      ${sql('supabase.sql')}
      insert into products(id,n,p) values('A','Tee',100000);
      ${sql('migrations/20261219_commerce_v2.sql')}
      ${sql('migrations/20261219_commerce_v2.sql')}
    `);
    const item={id:'A',n:'Tee',p:100000,z:'M',q:1};
    const make=(items=[item],ship=25000,info=customerInfo)=>{
      const id=randomUUID();
      return [id,{no:'X-'+id.toUpperCase(),items,info,ship,total:ship+items.reduce((n,i)=>n+i.q*100000,0)}];
    };
    const buy=(db,args)=>db.query('select public.place_order($1,$2)',args);
    const stock=async()=>Number((await a.query("select stock->>'M' qty from products where id='A'")).rows[0].qty);
    const set=(args,status)=>a.query('update orders set status=$1 where request_id=$2',[status,args[0]]);
    await assert.rejects(buy(a,make()),/Stok/);
    await assert.rejects(a.query(`update products set stock='{"M":-1}'`),/Stok/);
    await a.query(`update products set stock='{"M":1}';`);
    await assert.rejects(buy(a,make([item,item])),/Stok/);
    await assert.rejects(buy(a,make([item],25000,{...customerInfo,country:'Malaysia'})),/ongkir/);
    assert.equal(await stock(),1);
    const orders=[make(),make()];
    const race=await Promise.allSettled([buy(a,orders[0]),buy(b,orders[1])]);
    assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
    assert.match(race.find(x=>x.reason).reason.message,/Stok/);
    const winner=orders[race.findIndex(x=>x.status==='fulfilled')];
    await buy(a,winner);
    assert.equal(await stock(),0);
    await assert.rejects(set(winner,'dikirim'),/status/);
    await assert.rejects(a.query('delete from orders'),/aktif/);
    await set(winner,'dibatalkan');await set(winner,'dibatalkan');
    assert.equal(await stock(),1);
    await a.query("insert into shipping_rates values ('Indonesia','Bali',31000,null)");
    await assert.rejects(buy(a,make()),/ongkir/);
    const online=make([item],31000,{...customerInfo,pay:'Midtrans'});
    await b.query('set role anon');
    await buy(b,online);
    await a.query("update orders set payment_url='creating' where status='menunggu';update orders set payment_url='https://app.sandbox.midtrans.com/snap/test' where status='menunggu'");
    for(const state of ['lunas','diproses','dikirim','retur','refund'])await set(online,state);
    assert.equal(await stock(),0);
    console.log('PASS stock, concurrent orders, retries, rates, payment, shipping, returns');
  }finally{
    await Promise.all([a.end(),b.end()]);
    await root.query('drop database '+database);await root.end();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1});
