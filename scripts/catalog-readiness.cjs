const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const apparel = ['tee', 'hood', 'pants', 'coat'];
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const list = (v) => {
  if (Array.isArray(v)) return v;
  const raw = text(v);
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
};
function sizes(p) {
  const custom = list(p.z);
  return custom.length
    ? custom
    : p.s === 'shoe'
      ? ['39', '40', '41', '42', '43', '44']
      : apparel.includes(p.s)
        ? ['XS', 'S', 'M', 'L', 'XL', '2XL']
        : ['Satu ukuran'];
}
function guideCoverage(p, variants) {
  const good = new Set(),
    seen = new Set(),
    invalid = [];
  if (!text(p.measurements)) return { missing: variants, invalid };
  for (const entry of p.measurements.split(',')) {
    const parts = entry.trim().split('=');
    const [size, value] = parts;
    if (
      parts.length !== 2 ||
      !variants.includes(size) ||
      !/^\d+(?:\.\d+)?$/.test(value) ||
      !Number.isFinite(Number(value)) ||
      Number(value) <= 0
    ) {
      invalid.push(entry.trim() || '(entri kosong)');
      continue;
    }
    if (seen.has(size)) {
      invalid.push('duplikat: ' + size);
      continue;
    }
    seen.add(size);
    good.add(size);
  }
  return { missing: variants.filter((size) => !good.has(size)), invalid };
}
function photoURLs(img) {
  return [
    ...new Set(
      list(img).flatMap((value) => {
        try {
          const u = new URL(text(value));
          return u.protocol === 'https:' &&
            !u.username &&
            !u.password &&
            !/\.(?:mp4|webm|mov|m4v|avi|mkv)$/i.test(u.pathname)
            ? [u.href]
            : [];
        } catch {
          return [];
        }
      }),
    ),
  ];
}
const photoLabel = 'Keaslian foto wajib diperiksa';
function inspect(p) {
  const variants = sizes(p),
    sized =
      variants.some((s) => s !== 'Satu ukuran') &&
      (variants.length > 1 || apparel.includes(p.s) || p.s === 'shoe');
  const guide = sized ? guideCoverage(p, variants) : { missing: [], invalid: [] };
  const photos = photoURLs(p.img);
  const gaps = [];
  if (!text(p.d)) gaps.push('Deskripsi kosong');
  if (!text(p.color)) gaps.push('Warna belum diisi');
  if (!photos.length) gaps.push('Tidak ada kandidat foto HTTPS');
  if (guide.missing.length) gaps.push('Ukuran tanpa batas cm: ' + guide.missing.join(', '));
  if (guide.invalid.length) gaps.push('Format ukuran perlu dibetulkan');
  return { p, variants, sized, guide, photos, gaps };
}
const columns = [
  'id',
  'produk',
  'kategori',
  'tautan_produk',
  'ukuran',
  'jenis_pengukuran',
  'temuan_otomatis',
  'deskripsi_saat_ini',
  'panduan_cm_saat_ini',
  'catatan_format_ukuran',
  'kandidat_foto_https',
  'verifikasi_foto',
  'deskripsi_final',
  'bahan_asli',
  'instruksi_perawatan',
  'fit_dan_ukuran_model',
  'panduan_cm_final',
  'foto_asli_depan',
  'foto_asli_belakang',
  'foto_asli_detail',
];
function csvCell(v) {
  const str = String(v ?? '');
  // A name, description or malformed measurement must stay text in a spreadsheet.
  const safe = /^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/u.test(str) ? "'" + str : str;
  return '"' + safe.replaceAll('"', '""') + '"';
}
function makeCSV(products, storeURL) {
  const rows = products
    .filter((p) => p.hidden === false)
    .map(inspect)
    .map(({ p, variants, sized, guide, photos, gaps }) => [
      p.id,
      p.n,
      p.c,
      storeURL ? new URL('/produk/' + encodeURIComponent(p.id), storeURL).href : '',
      variants.join(' / '),
      sized
        ? p.s === 'shoe'
          ? 'Panjang kaki'
          : p.s === 'pants'
            ? 'Lingkar pinggang'
            : 'Lingkar dada'
        : '',
      gaps.join(' | '),
      p.d,
      p.measurements,
      guide.invalid.join(' | '),
      photos.length,
      photoLabel,
    ]);
  return (
    '\uFEFF' +
    [columns, ...rows.map((row) => columns.map((_, index) => row[index] ?? ''))]
      .map((row) => row.map(csvCell).join(','))
      .join('\r\n') +
    '\r\n'
  );
}

async function readPublicCatalog({ request = fetch } = {}) {
  const config = readFileSync(join(__dirname, '..', 'config.js'), 'utf8');
  const get = (name) => config.match(new RegExp(name + '\\s*:\\s*["\x27]([^"\x27]+)'))?.[1];
  const url = new URL('/rest/v1/products', get('SUPABASE_URL'));
  const key = get('SUPABASE_ANON_KEY');
  if (url.protocol !== 'https:' || !key) throw Error('Konfigurasi publik Supabase tidak tersedia.');
  const out = [],
    ids = new Set();
  let expected;
  for (let page = 0; page < 100; page++) {
    url.search = new URLSearchParams({
      hidden: 'eq.false',
      select: 'id,n,c,s,z,d,measurements,img,color,hidden',
      order: 'id.asc',
      limit: '100',
      offset: String(out.length),
    }).toString();
    const res = await request(url, {
      method: 'GET',
      redirect: 'error',
      headers: { apikey: key, Prefer: 'count=exact' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw Error('Katalog publik gagal dibaca (HTTP ' + res.status + ').');
    const range = res.headers.get('content-range')?.match(/^(?:(\d+)-(\d+)|\*)\/(\d+)$/);
    const rows = await res.json();
    if (!range || !Array.isArray(rows)) throw Error('Jumlah katalog tidak dapat diverifikasi.');
    const total = Number(range[3]);
    if (expected === undefined) expected = total;
    if (
      !Number.isSafeInteger(total) ||
      total !== expected ||
      (rows.length
        ? +range[1] !== out.length || +range[2] !== out.length + rows.length - 1
        : total !== 0)
    )
      throw Error('Katalog berubah saat dibaca. Coba ulangi.');
    for (const row of rows) {
      if (!row?.id || row.hidden !== false || ids.has(row.id))
        throw Error('Katalog tidak lengkap atau berubah. Coba ulangi.');
      ids.add(row.id);
      out.push(row);
    }
    if (out.length === expected) return out;
    if (out.length > expected) throw Error('Jumlah katalog tidak konsisten.');
  }
  throw Error('Batas halaman katalog terlampaui.');
}
async function run(args) {
  let rows, site;
  if (args.length === 1 && args[0] === '--public') {
    rows = await readPublicCatalog();
    site = 'https://x-official.vercel.app';
  } else if (args.length === 2 && args[0] === '--json') {
    rows = JSON.parse(readFileSync(args[1], 'utf8'));
    if (!Array.isArray(rows)) throw Error('Berkas JSON harus berisi array produk.');
  } else {
    throw Error('Pakai --public atau --json data-produk.json. CSV ditulis ke stdout.');
  }
  process.stdout.write(makeCSV(rows, site));
}
if (require.main === module)
  run(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
module.exports = { makeCSV, inspect, readPublicCatalog };
