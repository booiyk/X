const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { buildSQL } = require('./supabase-integration.cjs');

const database = process.argv[2];
const adminId = '00000000-0000-0000-0000-000000000001';
const customerId = '00000000-0000-0000-0000-000000000002';
const literal = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const url = (name) => 'https://example.invalid/storage/v1/object/public/media/' + name;
const pathArray = (paths) =>
  'array[' + paths.map((path) => (path === null ? 'null' : literal(path))).join(',') + ']::text[]';
const claimSQL = (paths) => 'select public.admin_claim_media_cleanup(' + pathArray(paths) + ');';
const staleMessage = 'Media sudah dijadwalkan untuk dihapus';
const runId = 'x-media-' + process.pid + '-' + Date.now().toString(36);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let checks = 0;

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
function run(statement) {
  return spawnSync('psql', args(), { input: statement, encoding: 'utf8', timeout: 15000 });
}
function sql(statement) {
  const result = run(statement);
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || 'psql gagal');
  return result.stdout.trim();
}
function transaction(statement, { role = 'authenticated', uid = adminId } = {}) {
  return `set statement_timeout='15s';set lock_timeout='10s';begin;set local role ${role};
    set local "request.jwt.claim.sub"=${literal(uid)};${statement}`;
}
function admin(statement) {
  return sql(transaction(statement) + 'commit;');
}
function expectError(statement, pattern, options) {
  const result = run(transaction(statement, options) + 'commit;');
  if (result.error) throw result.error;
  assert.notEqual(result.status, 0, 'Operasi yang seharusnya ditolak justru diterima');
  assert.ok(
    pattern instanceof RegExp ? pattern.test(result.stderr) : result.stderr.includes(pattern),
    result.stderr,
  );
}
async function check(label, fn) {
  await fn();
  ++checks;
  console.log('PASS ' + label);
}
function claim(paths) {
  const result = JSON.parse(admin(claimSQL(paths)));
  result.claimed.sort();
  result.retained.sort();
  return result;
}
function object(name, bucket = 'media') {
  sql(
    `insert into storage.objects(bucket_id,name,metadata) values(${literal(bucket)},${literal(name)},'{"mimetype":"image/webp"}');`,
  );
}
function product(id, image, hidden = false) {
  sql(
    `insert into public.products(id,n,p,img,hidden) values(${literal(id)},'Media fixture',100000,${literal(image)},${hidden});`,
  );
}
function countObjects(name, bucket = 'media') {
  return Number(
    sql(
      `select count(*) from storage.objects where bucket_id=${literal(bucket)} and name=${literal(name)};`,
    ),
  );
}
function claimed(name) {
  return (
    sql(`select exists(select 1 from public.media_cleanup_claims where path=${literal(name)});`) ===
    't'
  );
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
  throw new Error('Transaksi kedua tidak menunggu PID transaksi pertama');
}
async function interleave(
  label,
  firstSQL,
  secondSQL,
  { rollback = false, secondError = null } = {},
) {
  const first = connection(runId + '-' + label + '-first'),
    secondName = runId + '-' + label + '-second',
    second = connection(secondName);
  try {
    first.child.stdin.write(transaction(firstSQL) + "select 'HOLD_READY:'||pg_backend_pid();\n");
    const ready = await first.waitFor('HOLD_READY:'),
      blockerPid = Number(ready.slice('HOLD_READY:'.length));
    assert.ok(Number.isInteger(blockerPid) && blockerPid > 0, 'PID penghalang tidak valid');
    second.child.stdin.end(transaction(secondSQL) + 'commit;\n');
    await untilBlocked(secondName, blockerPid);
    first.child.stdin.end(rollback ? 'rollback;\n' : 'commit;\n');
    const results = await Promise.all([first.done, second.done]);
    assert.equal(results[0].code, 0, results[0].errors);
    if (secondError) {
      assert.notEqual(results[1].code, 0);
      assert.ok(results[1].errors.includes(secondError), results[1].errors);
    } else assert.equal(results[1].code, 0, results[1].errors);
    return results;
  } finally {
    for (const current of [first, second])
      if (current.child.exitCode === null) current.child.kill('SIGTERM');
    await Promise.allSettled([first.done, second.done]);
  }
}
function returnedClaim(result) {
  const row = result.output.split('\n').find((line) => line.startsWith('{'));
  assert.ok(row, 'Konfirmasi klaim tidak tersedia');
  return JSON.parse(row);
}

async function main() {
  const schema = readFileSync(join(__dirname, '..', 'supabase.sql'), 'utf8');
  const migration = readFileSync(
    join(__dirname, '..', 'migrations', '20261207_safe_media_cleanup.sql'),
    'utf8',
  );
  const block =
    /-- ===== Pembersihan media atomik =====[\s\S]*?-- ===== Akhir pembersihan media atomik =====/;
  assert.ok(
    schema.match(block) && migration.match(block),
    'Blok media tersedia pada skema dan migrasi',
  );
  assert.equal(
    migration.match(block)[0],
    schema.match(block)[0],
    'Migrasi media harus identik dengan skema',
  );
  // Seluruh data di bawah merupakan fixture sendiri pada database kosong yang terpisah.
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

  await check('anon tidak dapat mengklaim pembersihan media', () =>
    expectError(claimSQL(['anon.webp']), 'permission denied', { role: 'anon' }),
  );
  await check('akun nonadmin tidak dapat mengklaim pembersihan media', () =>
    expectError(claimSQL(['customer.webp']), 'akses admin diperlukan', { uid: customerId }),
  );
  await check('klaim tidak dapat dipalsukan oleh client', () =>
    expectError(
      "insert into public.media_cleanup_claims(path) values('forged.webp');",
      /permission denied|row-level security/,
    ),
  );

  for (const [label, input] of [
    ['public dengan query dan fragmen', url('photo.webp') + '?download=1#preview'],
    ['path dengan persen huruf kecil', url('%70hoto.webp')],
    [
      'URL signed lintas host',
      'https://another.invalid/storage/v1/object/sign/media/photo.webp?token=fixture',
    ],
    [
      'render gambar',
      'https://example.invalid/storage/v1/render/image/public/media/photo.webp?width=100',
    ],
    [
      'object authenticated',
      'https://example.invalid/storage/v1/object/authenticated/media/photo.webp',
    ],
    [
      'render authenticated',
      'https://example.invalid/storage/v1/render/image/authenticated/media/photo.webp',
    ],
    ['URL relatif protokol', '//example.invalid/storage/v1/object/public/media/photo.webp'],
    [
      'slash URL dinormalisasi browser',
      'https:////example.invalid/storage/v1/object/public/media/photo.webp',
    ],
  ])
    await check('parser media menerima ' + label, () =>
      assert.equal(sql(`select public.media_url_path(${literal(input)});`), 'photo.webp'),
    );

  await check('parser tidak mengubah URL di luar bucket media', () =>
    assert.equal(
      sql("select public.media_url_path('https://example.invalid/not-media/photo.webp') is null;"),
      't',
    ),
  );
  for (const paths of [
    null,
    [null],
    Array.from({ length: 101 }, (_, i) => 'too-many-' + i + '.webp'),
  ])
    await check(
      'daftar klaim tidak valid ditolak ' + (paths === null ? 'null' : paths.length),
      () => {
        expectError(
          paths === null ? 'select public.admin_claim_media_cleanup(null);' : claimSQL(paths),
          'daftar media tidak valid',
        );
      },
    );
  await check('folder dan path traversal dipertahankan', () =>
    assert.deepEqual(claim(['folder/photo.webp', '../photo.webp', '/photo.webp']), {
      claimed: [],
      retained: ['folder/photo.webp', '../photo.webp', '/photo.webp'].sort(),
    }),
  );

  object('hidden.webp');
  product('media-hidden', url('hidden.webp'), true);
  await check('gambar produk tersembunyi tetap dilindungi', () =>
    assert.deepEqual(claim(['hidden.webp']), { claimed: [], retained: ['hidden.webp'] }),
  );
  object('protocol-relative.webp');
  product(
    'media-protocol-relative',
    '//example.invalid/storage/v1/object/public/media/protocol-relative.webp',
  );
  await check('referensi relatif protokol tetap melindungi file aktif', () =>
    assert.deepEqual(claim(['protocol-relative.webp']), {
      claimed: [],
      retained: ['protocol-relative.webp'],
    }),
  );
  object('archive-eleventh.webp');
  const archiveImages = [
    ...Array.from({ length: 10 }, (_, i) => url('archive-' + i + '.webp')),
    url('archive-eleventh.webp'),
  ];
  sql(
    `insert into public.archive(id,n,p,season,img) values('media-archive','Archive fixture',100000,'pria:rtw',${literal(JSON.stringify(archiveImages))});`,
  );
  await check('semua foto array arsip diperiksa termasuk setelah posisi sepuluh', () =>
    assert.deepEqual(claim(['archive-eleventh.webp']), {
      claimed: [],
      retained: ['archive-eleventh.webp'],
    }),
  );
  object('nested.webp');
  sql(
    `insert into public.site(id,data) values('media-nested',${literal(JSON.stringify({ future: { rows: [{ image: url('nested.webp') }] } }))}::jsonb);`,
  );
  await check('referensi Tampilan bersarang tetap dilindungi', () =>
    assert.deepEqual(claim(['nested.webp']), { claimed: [], retained: ['nested.webp'] }),
  );
  object('encoded.webp');
  product(
    'media-encoded',
    JSON.stringify([
      'https://foreign.invalid/storage/v1/object/sign/media/%65ncoded.webp?token=fixture',
    ]),
  );
  await check('referensi persen dan signed lintas host tidak terhapus', () =>
    assert.deepEqual(claim(['encoded.webp']), { claimed: [], retained: ['encoded.webp'] }),
  );
  const defaults = [
    '1792365496325-_Pngtree_black_t_shirt_mockup_hanging_13020093.png',
    '1792365511831-_Pngtree_white_t_shirt_mockup_realistic_13020297.png',
    '1792847313631-465837.mp4',
  ];
  for (const name of defaults) object(name);
  await check('seluruh media bawaan terlindungi tanpa baris konfigurasi', () =>
    assert.deepEqual(claim(defaults), { claimed: [], retained: defaults }),
  );

  object('unused.webp');
  await check('file tidak direferensikan dapat diklaim', () => {
    assert.deepEqual(claim(['unused.webp']), { claimed: ['unused.webp'], retained: [] });
    assert.equal(claimed('unused.webp'), true);
  });
  await check('klaim tersimpan tidak dapat dibaca oleh client', () =>
    expectError('select count(*) from public.media_cleanup_claims;', 'permission denied'),
  );
  await check('klaim tersimpan tidak dapat dihapus oleh client', () => {
    expectError('delete from public.media_cleanup_claims returning path;', 'permission denied');
    assert.equal(claimed('unused.webp'), true);
  });
  await check('retry klaim file yang belum dibersihkan idempoten', () =>
    assert.deepEqual(claim(['unused.webp']), { claimed: ['unused.webp'], retained: [] }),
  );
  await check('editor produk lama tidak dapat mengembalikan URL yang diklaim', () => {
    expectError(
      `update public.products set img=${literal(url('unused.webp'))} where id='public';`,
      staleMessage,
    );
    assert.equal(sql("select coalesce(img,'') from public.products where id='public';"), '');
  });
  await check('editor arsip lama tidak dapat menambahkan URL yang diklaim', () =>
    expectError(
      `insert into public.archive(id,n,p,season,img) values('stale-archive','Stale fixture',1,'pria:rtw',${literal(JSON.stringify([url('unused.webp')]))});`,
      staleMessage,
    ),
  );
  await check('RPC Tampilan menolak URL yang sudah diklaim', () =>
    expectError(
      `select public.admin_set_site('heroM',${literal(url('unused.webp'))});`,
      staleMessage,
    ),
  );
  await check('URL render dan persen tidak dapat melewati penjagaan referensi', () =>
    expectError(
      `update public.products set img='https://example.invalid/storage/v1/render/image/public/media/%75nused.webp?width=100' where id='public';`,
      staleMessage,
    ),
  );

  // Policy permisif tambahan meniru instalasi lama; guard restriktif wajib tetap berlaku.
  sql(
    'create policy media_fixture_permissive on storage.objects for all to authenticated using(true) with check(true);',
  );
  object('unclaimed.webp');
  await check('policy permisif tambahan tidak dapat menghapus file tanpa klaim', () => {
    assert.equal(
      admin(
        "delete from storage.objects where bucket_id='media' and name='unclaimed.webp' returning name;",
      ),
      '',
    );
    assert.equal(countObjects('unclaimed.webp'), 1);
  });
  await check('penghapusan Storage untuk file yang sudah diklaim diizinkan', () => {
    assert.equal(
      admin(
        "delete from storage.objects where bucket_id='media' and name='unused.webp' returning name;",
      ),
      'unused.webp',
    );
    assert.equal(countObjects('unused.webp'), 0);
  });
  await check('retry setelah file hilang tidak meminta penghapusan lagi', () =>
    assert.deepEqual(claim(['unused.webp']), { claimed: [], retained: [] }),
  );
  await check('unggahan tidak dapat memakai kembali nama yang sudah diklaim', () =>
    expectError(
      "insert into storage.objects(bucket_id,name,metadata) values('media','unused.webp','{\"mimetype\":\"image/webp\"}');",
      'row-level security',
    ),
  );
  object('rename-target.webp');
  claim(['rename-target.webp']);
  object('rename-source.webp');
  await check('rename menuju nama yang sudah diklaim ditolak', () =>
    expectError(
      "update storage.objects set name='rename-target.webp' where bucket_id='media' and name='rename-source.webp';",
      'row-level security',
    ),
  );
  await check('file yang sudah diklaim tidak dapat dipindahkan ke nama baru', () => {
    assert.equal(
      admin(
        "update storage.objects set name='renamed.webp' where bucket_id='media' and name='rename-target.webp' returning name;",
      ),
      '',
    );
    assert.equal(countObjects('rename-target.webp'), 1);
    assert.equal(countObjects('renamed.webp'), 0);
  });
  await check('nonadmin tidak dapat menghapus file klaim meskipun ada policy permisif', () => {
    assert.equal(
      sql(
        transaction(
          "delete from storage.objects where bucket_id='media' and name='rename-target.webp' returning name;",
          { uid: customerId },
        ) + 'commit;',
      ),
      '',
    );
    assert.equal(countObjects('rename-target.webp'), 1);
  });
  object('other-bucket.webp', 'other');
  await check('guard media tidak memblokir policy akun lain pada bucket berbeda', () =>
    assert.equal(
      sql(
        transaction(
          "delete from storage.objects where bucket_id='other' and name='other-bucket.webp' returning name;",
          { uid: customerId },
        ) + 'commit;',
      ),
      'other-bucket.webp',
    ),
  );

  await check('migrasi dua kali mempertahankan data dan definisi admin khusus', () => {
    sql(`update auth.users set email='custom-admin@example.invalid' where id=${literal(adminId)};
      create or replace function public.is_admin() returns boolean language sql security definer stable as $custom$
      select exists(select 1 from auth.users where id=auth.uid() and email='custom-admin@example.invalid');$custom$;`);
    const before = sql(
      "select jsonb_build_object('admin',pg_get_functiondef('public.is_admin()'::regprocedure),'site',(select jsonb_agg(to_jsonb(s) order by id) from public.site s),'products',(select jsonb_agg(to_jsonb(pr) order by id) from public.products pr),'claims',(select jsonb_agg(to_jsonb(c) order by path) from public.media_cleanup_claims c));",
    );
    sql(migration);
    sql(migration);
    assert.equal(
      sql(
        "select jsonb_build_object('admin',pg_get_functiondef('public.is_admin()'::regprocedure),'site',(select jsonb_agg(to_jsonb(s) order by id) from public.site s),'products',(select jsonb_agg(to_jsonb(pr) order by id) from public.products pr),'claims',(select jsonb_agg(to_jsonb(c) order by path) from public.media_cleanup_claims c));",
      ),
      before,
    );
    assert.equal(claim(['rename-target.webp']).claimed[0], 'rename-target.webp');
  });

  for (const rollback of [false, true])
    await check(
      'referensi lebih dahulu ' +
        (rollback ? 'rollback lalu klaim berhasil' : 'commit lalu klaim mempertahankan file'),
      async () => {
        const name = 'ref-first-' + rollback + '.webp',
          id = 'ref-first-' + rollback;
        object(name);
        product(id, '');
        const results = await interleave(
          'ref-first-' + rollback,
          `update public.products set img=${literal(url(name))} where id=${literal(id)};`,
          claimSQL([name]),
          { rollback },
        );
        assert.deepEqual(
          returnedClaim(results[1]),
          rollback ? { claimed: [name], retained: [] } : { claimed: [], retained: [name] },
        );
        assert.equal(claimed(name), rollback);
      },
    );
  for (const rollback of [false, true])
    await check(
      'klaim lebih dahulu ' +
        (rollback ? 'rollback lalu referensi berhasil' : 'commit lalu editor lama ditolak'),
      async () => {
        const name = 'claim-first-' + rollback + '.webp',
          id = 'claim-first-' + rollback;
        object(name);
        product(id, '');
        await interleave(
          'claim-first-' + rollback,
          claimSQL([name]),
          `update public.products set img=${literal(url(name))} where id=${literal(id)};`,
          { rollback, secondError: rollback ? null : staleMessage },
        );
        assert.equal(
          sql(`select coalesce(img,'') from public.products where id=${literal(id)};`),
          rollback ? url(name) : '',
        );
        assert.equal(claimed(name), !rollback);
      },
    );
  await check(
    'klaim menunggu insert metadata Storage dan membaca file yang baru commit',
    async () => {
      const name = 'storage-insert-first.webp';
      const results = await interleave(
        'insert-first',
        `insert into storage.objects(bucket_id,name,metadata) values('media',${literal(name)},'{"mimetype":"image/webp"}');`,
        claimSQL([name]),
      );
      assert.deepEqual(returnedClaim(results[1]), { claimed: [name], retained: [] });
      assert.equal(claimed(name), true);
    },
  );
  await check('klaim menunggu rename metadata Storage sebelum memutuskan nama target', async () => {
    const name = 'storage-rename-first.webp';
    object('storage-rename-source.webp');
    const results = await interleave(
      'rename-first',
      `update storage.objects set name=${literal(name)} where bucket_id='media' and name='storage-rename-source.webp';`,
      claimSQL([name]),
    );
    assert.deepEqual(returnedClaim(results[1]), { claimed: [name], retained: [] });
    assert.equal(countObjects(name), 1);
  });
  await check('rename Storage yang menunggu klaim tidak memindahkan file', async () => {
    const name = 'storage-claim-first.webp';
    object(name);
    const results = await interleave(
      'storage-claim-first',
      claimSQL([name]),
      `update storage.objects set name='storage-moved.webp' where bucket_id='media' and name=${literal(name)} returning name;`,
    );
    assert.equal(results[1].output.trim(), '');
    assert.equal(countObjects(name), 1);
    assert.equal(countObjects('storage-moved.webp'), 0);
  });
  await check('insert Storage yang menunggu klaim tidak memakai nama yang diklaim', async () => {
    const name = 'storage-reupload.webp';
    object(name);
    await interleave(
      'storage-reupload',
      claimSQL([name]),
      `insert into storage.objects(bucket_id,name,metadata) values('media',${literal(name)},'{"mimetype":"image/webp"}');`,
      { secondError: 'row-level security' },
    );
    assert.equal(countObjects(name), 1);
  });
  console.log(
    checks + ' PostgreSQL media cleanup checks passed; fixture data remains in the test database.',
  );
}

if (!database || !/^[a-zA-Z][a-zA-Z0-9_]*_test$/.test(database)) {
  console.error(
    'Pakai database PostgreSQL test kosong: node tests/media-cleanup.cjs <nama_database_test>',
  );
  process.exitCode = 1;
} else
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
