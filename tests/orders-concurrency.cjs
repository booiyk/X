const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { buildSQL } = require('./supabase-integration.cjs');
const { customerInfo } = require('./orders-guard.cjs');

const database = process.argv[2];
if (!database || !/^[a-zA-Z][a-zA-Z0-9_]*_test$/.test(database)) {
  console.error(
    'Pakai database PostgreSQL test kosong: node tests/orders-concurrency.cjs <nama_database_test>',
  );
  process.exitCode = 1;
}

const literal = (value) => "'" + String(value).replaceAll("'", "''") + "'";
function args() {
  return ['--no-psqlrc', '--no-password', '--dbname', database, '--set', 'ON_ERROR_STOP=1', '-At'];
}
function sql(statement) {
  const result = spawnSync('psql', args(), { input: statement, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || 'psql gagal');
  return result.stdout.trim();
}
function connection(name) {
  const child = spawn('psql', args(), { env: { ...process.env, PGAPPNAME: name } });
  let output = '',
    errors = '';
  const listeners = [];
  child.stdout.on('data', (chunk) => {
    output += chunk;
    for (const fn of listeners) fn();
  });
  child.stderr.on('data', (chunk) => (errors += chunk));
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve({ code, output, errors }));
  });
  return {
    child,
    done,
    waitFor(marker) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Penghalang transaksi tidak tercapai')),
          5000,
        );
        const check = () => {
          if (output.includes(marker)) {
            clearTimeout(timer);
            resolve();
          }
        };
        listeners.push(check);
        check();
      });
    },
  };
}
async function untilBlocked(name) {
  for (let i = 0; i < 100; i++) {
    if (
      sql(
        `select count(*) from pg_stat_activity where application_name=${literal(name)} and wait_event='advisory';`,
      ) === '1'
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Request kedua tidak menunggu kunci transaksi');
}
function order(no) {
  return {
    no,
    items: [{ id: 'public', n: 'Client fixture', p: 1, z: 'M', q: 1 }],
    ship: 25000,
    total: 125000,
    info: customerInfo,
  };
}
function insert(no, mode = 'rpc', requestId = '40000000-0000-0000-0000-000000000001') {
  const payload = literal(JSON.stringify(order(no)));
  return mode === 'rpc'
    ? `select public.place_order('${requestId}',${payload}::jsonb);`
    : `insert into public.orders(no,items,total,info,ship) select o->>'no',o->'items',(o->>'total')::integer,o->'info',(o->>'ship')::integer from (select ${payload}::jsonb o) fixture;`;
}
async function main() {
  // Runner ini hanya menerima database test kosong; seluruh data yang dibuat adalah fixture.
  assert.equal(
    sql(
      "select exists(select 1 from pg_namespace where nspname in ('auth','storage')) or exists(select 1 from pg_tables where schemaname='public');",
    ),
    'f',
    'Database test harus kosong',
  );
  sql(buildSQL().split('create temporary table test_payload')[0] + 'commit;');
  for (const mode of ['rpc', 'direct']) {
    sql('delete from public.orders;');
    sql(
      'set role anon;' +
        Array.from({ length: 19 }, (_, i) => insert(`SEED-${mode}-${i}`, 'direct')).join(''),
    );
    const first = connection(`x-first-${mode}`),
      second = connection(`x-second-${mode}`);
    try {
      first.child.stdin.write(
        'begin;set local role anon;' + insert(`TWENTIETH-${mode}`) + "select 'HOLD_READY';\n",
      );
      await first.waitFor('HOLD_READY');
      second.child.stdin.end(
        'set role anon;' +
          insert(`OVER-LIMIT-${mode}`, mode, '40000000-0000-0000-0000-000000000002'),
      );
      await untilBlocked(`x-second-${mode}`);
      first.child.stdin.end('commit;\n');
      const [a, b] = await Promise.all([first.done, second.done]);
      assert.equal(a.code, 0, a.errors);
      assert.notEqual(b.code, 0, 'Request ke-21 harus ditolak');
      assert.match(b.errors, /terlalu banyak pesanan/);
      assert.equal(sql('select count(*) from public.orders;'), '20');
      console.log(`PASS batas 20 pesanan dipertahankan dengan request bersamaan (${mode})`);
      const retry = sql('set role anon;' + insert(`TWENTIETH-${mode}`));
      assert.match(retry, new RegExp(`TWENTIETH-${mode}`));
      assert.equal(sql('select count(*) from public.orders;'), '20');
      console.log(`PASS retry UUID sama diterima saat batas penuh (${mode})`);
    } finally {
      if (first.child.exitCode === null) first.child.kill('SIGTERM');
      if (second.child.exitCode === null) second.child.kill('SIGTERM');
      await Promise.allSettled([first.done, second.done]);
    }
  }
  sql('delete from public.orders;');
  const first = connection('x-same-first'),
    second = connection('x-same-second');
  try {
    first.child.stdin.write(
      'begin;set local role anon;' + insert('SAME-REQUEST') + "select 'HOLD_READY';\n",
    );
    await first.waitFor('HOLD_READY');
    second.child.stdin.end('set role anon;' + insert('SAME-REQUEST'));
    await untilBlocked('x-same-second');
    first.child.stdin.end('commit;\n');
    const results = await Promise.all([first.done, second.done]);
    for (const result of results) {
      assert.equal(result.code, 0, result.errors);
      assert.match(result.output, /SAME-REQUEST/);
    }
    assert.equal(sql('select count(*) from public.orders;'), '1');
    console.log('PASS dua request UUID sama menyimpan satu pesanan');
  } finally {
    if (first.child.exitCode === null) first.child.kill('SIGTERM');
    if (second.child.exitCode === null) second.child.kill('SIGTERM');
    await Promise.allSettled([first.done, second.done]);
  }
}
if (process.exitCode !== 1)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
