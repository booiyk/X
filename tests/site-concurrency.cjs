const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { buildSQL } = require('./supabase-integration.cjs');

const database = process.argv[2];
const adminId = '00000000-0000-0000-0000-000000000001';
const literal = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const media = (name) => 'https://example.invalid/' + name;
const runId = 'x-site-' + process.pid + '-' + Date.now().toString(36);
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
  const result = spawnSync('psql', args(), { input: statement, encoding: 'utf8', timeout: 10000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || 'psql gagal');
  return result.stdout.trim();
}
function connection(name) {
  const child = spawn('psql', args(), { env: { ...process.env, PGAPPNAME: name } });
  let output = '',
    errors = '',
    result = null;
  const listeners = new Set();
  const notify = () => {
    for (const check of listeners) check();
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
          if (result)
            finish(new Error(errors || 'Koneksi berhenti sebelum penghalang transaksi tercapai'));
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
    const blocked = sql(`select exists(
      select 1 from pg_stat_activity
      where datname=current_database() and application_name=${literal(name)}
        and wait_event_type='Lock' and ${blockerPid}=any(pg_blocking_pids(pid))
    );`);
    if (blocked === 't') return;
    await delay(25);
  }
  throw new Error('Request kedua tidak menunggu transaksi pertama');
}
function adminTransaction() {
  return `set statement_timeout='15s';set lock_timeout='10s';begin;set local role authenticated;
    select set_config('request.jwt.claim.sub',${literal(adminId)},true);`;
}
function update(key, value) {
  return `select public.admin_set_site(${literal(key)},${value === null ? 'null' : literal(value)});`;
}
function returned(result) {
  assert.equal(result.code, 0, result.errors);
  const rows = result.output
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line));
  assert.equal(rows.length, 1, 'Setiap koneksi harus mengembalikan satu hasil RPC');
  return rows[0];
}
function stored() {
  return JSON.parse(sql("select data from public.site where id='config';"));
}
function prepare(config) {
  // Seluruh baris yang diubah dibuat runner sendiri setelah pemeriksaan database kosong.
  if (config === null) sql("delete from public.site where id='config';");
  else
    sql(`insert into public.site(id,data) values('config',${literal(JSON.stringify(config))}::jsonb)
    on conflict(id) do update set data=excluded.data;`);
}
async function concurrent(label, firstChange, secondChange, { rollback = false } = {}) {
  const first = connection(runId + '-' + label + '-first'),
    secondName = runId + '-' + label + '-second';
  const second = connection(secondName);
  try {
    first.child.stdin.write(
      adminTransaction() + update(...firstChange) + "select 'HOLD_READY:'||pg_backend_pid();\n",
    );
    const ready = await first.waitFor('HOLD_READY:');
    const blockerPid = Number(ready.slice('HOLD_READY:'.length));
    assert.ok(Number.isInteger(blockerPid) && blockerPid > 0, 'PID penghalang harus valid');
    second.child.stdin.end(adminTransaction() + update(...secondChange) + 'commit;\n');
    await untilBlocked(secondName, blockerPid);
    first.child.stdin.end(rollback ? 'rollback;\n' : 'commit;\n');
    const results = await Promise.all([first.done, second.done]);
    return { first: returned(results[0]), second: returned(results[1]), data: stored() };
  } finally {
    for (const current of [first, second])
      if (current.child.exitCode === null) current.child.kill('SIGTERM');
    await Promise.allSettled([first.done, second.done]);
  }
}
async function main() {
  // Runner menyimpan fixture dan menolak database yang sudah berisi tabel/schema aplikasi.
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

  assert.equal(sql("select count(*) from public.site where id='config';"), '0');
  const missing = await concurrent(
    'missing',
    ['heroM', media('first.webp')],
    ['heroW', media('second.webp')],
  );
  assert.equal(missing.first.previous, null);
  assert.equal(missing.second.previous, null);
  assert.deepEqual(missing.data, { heroM: media('first.webp'), heroW: media('second.webp') });
  assert.deepEqual(missing.second.data, missing.data);
  console.log('PASS dua slot bersamaan membuat konfigurasi pertama tanpa kehilangan perubahan');

  const initial = {
    heroM: media('old.webp'),
    heroW: media('retained.webp'),
    legacy: { enabled: true },
  };
  prepare(initial);
  const existing = await concurrent(
    'existing',
    ['heroM', media('replacement.webp')],
    ['video', media('desktop.mp4')],
  );
  assert.equal(existing.first.previous, initial.heroM);
  assert.equal(existing.second.previous, null);
  assert.deepEqual(existing.data, {
    ...initial,
    heroM: media('replacement.webp'),
    video: media('desktop.mp4'),
  });
  assert.deepEqual(existing.second.data, existing.data);
  console.log('PASS perubahan slot berbeda menggabungkan data terbaru dan mempertahankan key lain');

  prepare(initial);
  const reset = await concurrent('reset', ['heroM', null], ['heroW', media('women.webp')]);
  assert.equal(reset.first.previous, initial.heroM);
  assert.equal(reset.second.previous, initial.heroW);
  assert.deepEqual(reset.data, { heroW: media('women.webp'), legacy: initial.legacy });
  assert.deepEqual(reset.second.data, reset.data);
  console.log('PASS reset satu slot tidak membatalkan pembaruan slot lain yang menunggu');

  prepare(initial);
  const same = await concurrent(
    'same',
    ['heroM', media('intermediate.webp')],
    ['heroM', media('final.webp')],
  );
  assert.equal(same.first.previous, initial.heroM);
  assert.equal(same.second.previous, media('intermediate.webp'));
  assert.deepEqual(same.data, { ...initial, heroM: media('final.webp') });
  assert.deepEqual(same.second.data, same.data);
  console.log('PASS slot sama diserialkan dan previous berasal dari perubahan terakhir');

  prepare(initial);
  const rollback = await concurrent(
    'rollback',
    ['heroM', media('rolled-back.webp')],
    ['heroW', media('after-rollback.webp')],
    { rollback: true },
  );
  assert.equal(rollback.second.previous, initial.heroW);
  assert.deepEqual(rollback.data, { ...initial, heroW: media('after-rollback.webp') });
  assert.deepEqual(rollback.second.data, rollback.data);
  console.log('PASS rollback melepas kunci tanpa membocorkan perubahan yang dibatalkan');

  prepare(null);
  const missingRollback = await concurrent(
    'missing-rollback',
    ['heroM', media('never-saved.webp')],
    ['videoM', media('mobile.mp4')],
    { rollback: true },
  );
  assert.equal(missingRollback.second.previous, null);
  assert.deepEqual(missingRollback.data, { videoM: media('mobile.mp4') });
  assert.deepEqual(missingRollback.second.data, missingRollback.data);
  console.log('PASS konfigurasi pertama yang rollback tidak menghalangi insert dari koneksi lain');
  console.log(
    '6 PostgreSQL Appearance concurrency scenarios passed; fixture data remains in the test database.',
  );
}

if (!database || !/^[a-zA-Z][a-zA-Z0-9_]*_test$/.test(database)) {
  console.error(
    'Pakai database PostgreSQL test kosong: node tests/site-concurrency.cjs <nama_database_test>',
  );
  process.exitCode = 1;
} else
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
