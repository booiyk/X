const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeCSV, inspect, readPublicCatalog } = require('../scripts/catalog-readiness.cjs');

const p = { id: 'p1', n: 'Kaus X', s: 'tee', c: 'rtw', hidden: false };
test('catalog readiness reports each missing default apparel measurement and no assumed genuine photos', () => {
  const result = inspect({
    ...p,
    img: '["https://example.test/front.jpg","https://example.test/front.jpg","https://example.test/clip.mp4?v=1"]',
  });
  assert.deepEqual(result.guide.missing, ['XS', 'S', 'M', 'L', 'XL', '2XL']);
  assert.equal(result.photos.length, 1);
  assert.match(makeCSV([p]), /Keaslian foto wajib diperiksa/);
});
test('catalog readiness validates custom sizes, rejects duplicate and invalid rows, and skips one-size accessory', () => {
  const out = inspect({
    ...p,
    z: '["S","M","L"]',
    measurements: 'S=90, M=96.5, M=97, L=-1, XL=100',
  });
  assert.deepEqual(out.guide.missing, ['L']);
  assert.deepEqual(out.guide.invalid, ['duplikat: M', 'L=-1', 'XL=100']);
  assert.equal(inspect({ ...p, s: 'bag' }).sized, false);
});
test('catalog CSV excludes hidden products and safely quotes spreadsheet text', () => {
  const out = makeCSV(
    [
      { ...p, n: '  =cmd()', d: 'Baris 1, "teks"\nBaris 2' },
      { ...p, n: 'PRIVATE', hidden: true },
    ],
    'https://example.test',
  );
  assert.match(out, /^\uFEFF"id"/);
  assert.match(out, /"'  =cmd\(\)"/);
  assert.match(out, /"Baris 1, ""teks""\nBaris 2"/);
  assert.match(out, /https:\/\/example\.test\/produk\/p1/);
  assert.doesNotMatch(out, /PRIVATE/);
});
test('public catalog pagination is GET-only and rejects changing totals', async () => {
  const response = (range, rows) =>
    new Response(JSON.stringify(rows), { headers: { 'content-range': range } });
  const offsets = [];
  const items = await readPublicCatalog({
    request: async (url, opt) => {
      assert.equal(opt.method, 'GET');
      assert.equal(opt.redirect, 'error');
      assert.equal(url.searchParams.get('hidden'), 'eq.false');
      const offset = url.searchParams.get('offset');
      offsets.push(offset);
      return offset === '0' ? response('0-0/2', [p]) : response('1-1/2', [{ ...p, id: 'p2' }]);
    },
  });
  assert.deepEqual(offsets, ['0', '1']);
  assert.equal(items.length, 2);
  let page = 0;
  await assert.rejects(
    readPublicCatalog({
      request: async () =>
        page++ ? response('1-1/3', [{ ...p, id: 'p2' }]) : response('0-0/2', [p]),
    }),
    /berubah/,
  );
  assert.deepEqual(await readPublicCatalog({ request: async () => response('*/0', []) }), []);
});
