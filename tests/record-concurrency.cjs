const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { buildSQL } = require('./supabase-integration.cjs');

const database = process.argv[2];
const adminId = '00000000-0000-0000-0000-000000000001';
const literal = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const runId = 'x-record-' + process.pid + '-' + Date.now().toString(36);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function args() {
  return [
    '--no-psqlrc',
    '--no-password',
    '--quiet',
    '--dbname',
    database,
    '--set',
    'ON_ERROR_STOP=1',
    '-At',
  ];
}
function sql(statement) {
  const result = spawnSync('psql', args(), { input: statement, encoding: 'utf8', timeout: 15000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || 'psql gagal');
  return result.stdout.trim();
}
function connection(name) {
  const child = spawn('psql', args(), { env: { ...process.env, PGAPPNAME: name } });
  let output = '',
    errors = '',
    result = null;
  const listeners = new Set(),
    notify = () => {
      for (const listener of listeners) listener();
    };
  const done = new Promise((resolve) => {
    child.once('error', (error) => {
      result = { code: 1, output, errors: error.message };
      notify();
      resolve(result);
    });
    child.once('exit', (code) => {
      result = { code, output, errors };
      notify();
      resolve(result);
    });
  });
  child.stdout.on('data', (chunk) => {
    output += chunk;
    notify();
  });
  child.stderr.on('data', (chunk) => {
    errors += chunk;
  });
  return {
    child,
    done,
    waitFor(marker) {
      return new Promise((resolve, reject) => {
        const finish = (error, value) => {
          clearTimeout(timer);
          listeners.delete(check);
          error ? reject(error) : resolve(value);
        };
        const check = () => {
          const line = output.split('\n').find((line) => line.startsWith(marker));
          if (line) return finish(null, line);
          if (result) finish(new Error(errors || 'Koneksi berhenti sebelum penghalang transaksi'));
        };
        const timer = setTimeout(
          () => finish(new Error('Penghalang transaksi tidak tercapai')),
          8000,
        );
        listeners.add(check);
        check();
      });
    },
  };
}
async function untilBlocked(name, blockerPid) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (
      sql(`select exists(select 1 from pg_stat_activity where datname=current_database()
      and application_name=${literal(name)} and wait_event_type='Lock'
      and ${blockerPid}=any(pg_blocking_pids(pid)));`) === 't'
    )
      return;
    await delay(25);
  }
  throw new Error('Penyimpanan kedua tidak menunggu PID transaksi pertama');
}
function transaction() {
  return `set statement_timeout='15s';set lock_timeout='10s';begin;set local role authenticated;
    set local "request.jwt.claim.sub"=${literal(adminId)};`;
}
function update(table, id, revision, price) {
  assert.ok(['products', 'archive'].includes(table), 'Tabel pengujian tidak dikenal');
  return `with changed as (
    update public.${table} set p=${price} where id=${literal(id)} and revision=${literal(revision)}::uuid returning revision
  ) select 'SAVED:'||coalesce(jsonb_agg(revision),'[]'::jsonb)::text from changed;`;
}
function saved(result) {
  assert.equal(result.code, 0, result.errors);
  const row = result.output.split('\n').find((line) => line.startsWith('SAVED:'));
  assert.ok(row, 'Konfirmasi update tidak tersedia');
  return JSON.parse(row.slice('SAVED:'.length));
}
async function concurrent(table, rollback) {
  // ID dan seluruh baris yang disentuh dibuat runner ini setelah database kosong diperiksa.
  const id = 'revision-' + table + '-' + rollback;
  sql(`insert into public.${table}(id,n,p${table === 'archive' ? ',season' : ''})
    values(${literal(id)},'Record revision fixture',100000${table === 'archive' ? ",'pria:rtw'" : ''});`);
  const revision = sql(`select revision from public.${table} where id=${literal(id)};`);
  const label = table + '-' + rollback,
    first = connection(runId + '-' + label + '-first');
  const secondName = runId + '-' + label + '-second',
    second = connection(secondName);
  try {
    first.child.stdin.write(
      transaction() +
        update(table, id, revision, 150000) +
        "select 'HOLD_READY:'||pg_backend_pid();\n",
    );
    const marker = await first.waitFor('HOLD_READY:'),
      blockerPid = Number(marker.slice('HOLD_READY:'.length));
    assert.ok(Number.isInteger(blockerPid) && blockerPid > 0, 'PID penghalang tidak valid');
    second.child.stdin.end(transaction() + update(table, id, revision, 200000) + 'commit;\n');
    await untilBlocked(secondName, blockerPid);
    first.child.stdin.end(rollback ? 'rollback;\n' : 'commit;\n');
    const results = await Promise.all([first.done, second.done]);
    const firstSaved = saved(results[0]),
      secondSaved = saved(results[1]);
    assert.equal(firstSaved.length, 1);
    assert.notEqual(firstSaved[0], revision);
    assert.equal(
      secondSaved.length,
      rollback ? 1 : 0,
      'Token lama harus diperiksa kembali setelah menunggu transaksi pertama',
    );
    const stored = JSON.parse(
      sql(
        `select jsonb_build_object('p',p,'revision',revision) from public.${table} where id=${literal(id)};`,
      ),
    );
    assert.equal(stored.p, rollback ? 200000 : 150000);
    assert.notEqual(stored.revision, revision);
    assert.equal(stored.revision, rollback ? secondSaved[0] : firstSaved[0]);
    if (rollback) assert.notEqual(secondSaved[0], firstSaved[0]);
    console.log(
      'PASS ' +
        table +
        ': ' +
        (rollback
          ? 'rollback mengizinkan draft dengan token asal'
          : 'commit menolak draft lama yang sedang menunggu'),
    );
  } finally {
    for (const current of [first, second])
      if (current.child.exitCode === null) current.child.kill('SIGTERM');
    await Promise.allSettled([first.done, second.done]);
  }
}
async function main() {
  assert.equal(
    sql(
      "select exists(select 1 from pg_namespace where nspname in ('auth','storage')) or exists(select 1 from pg_tables where schemaname='public');",
    ),
    'f',
    'Database test harus kosong',
  );
  const fixture = buildSQL(),
    marker = 'create temporary table test_payload';
  assert.ok(fixture.includes(marker), 'Penghalang fixture integrasi tidak ditemukan');
  sql(fixture.split(marker)[0] + 'commit;');
  for (const table of ['products', 'archive'])
    for (const rollback of [false, true]) await concurrent(table, rollback);
  console.log(
    '4 PostgreSQL record revision concurrency scenarios passed; fixture data remains in the test database.',
  );
}

if (!database || !/^[a-zA-Z][a-zA-Z0-9_]*_test$/.test(database)) {
  console.error(
    'Pakai database PostgreSQL test kosong: node tests/record-concurrency.cjs <nama_database_test>',
  );
  process.exitCode = 1;
} else
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
