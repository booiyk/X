const { test } = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('../api/catalog');
function response() {
  return {
    setHeader() {},
    end(body) {
      this.body = body;
    },
    status(n) {
      this.code = n;
      return this;
    },
  };
}
test('Product pages include consistent metadata and sitemap with public links', async (t) => {
  const product = {
    id: 'sku-1',
    n: 'Tee & Vest',
    d: 'Katun & linen',
    img: 'https://example.org/a.jpg',
    p: 123400,
    stock: { M: 4 },
    x: [],
  };
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.match(url, /^https:\/\/.+\.supabase\.co\/rest\/v1\/products\?hidden=eq.false/);
    assert.ok(options.headers.apikey);
    return Response.json([product]);
  });
  const index = response();
  await catalog({ method: 'GET', query: {} }, index);
  assert.match(index.body, /\/produk\/sku-1/);
  const page = response();
  await catalog({ method: 'GET', query: { id: 'sku-1' } }, page);
  assert.match(page.body, /<title>Tee &amp; Vest/);
  assert.match(page.body, /<meta\s+name="description"\s+content="Katun &amp; linen"/);
  assert.match(page.body, /<meta\s+property="og:description"\s+content="Katun &amp; linen"/);
  assert.match(page.body, /<meta\s+property="og:image"\s+content="https:\/\/example\.org\/a\.jpg"/);
  assert.match(page.body, /src="\/config.js"/);
  assert.match(page.body, /schema.org\/InStock/);
  assert.match(page.body, /application\/ld\+json/);
});
