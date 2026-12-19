const fs = require('node:fs'),
  path = require('node:path');
const root = 'https://x-official.vercel.app';
const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const config = read('config.js');
const setting = (name) => config.match(new RegExp(name + '\\s*:\\s*["\x27]([^"\x27]+)'))?.[1];
const xml = (v) =>
  String(v)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const url = (p) => root + '/produk/' + encodeURIComponent(p.id);
module.exports = async function catalog(req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) return res.status(405).end();
  const { id } = req.query;
  if (id !== undefined && (typeof id !== 'string' || !/^[-\w]{1,100}$/.test(id)))
    return res
      .status(404)
      .setHeader('Content-Type', 'text/html; charset=utf-8')
      .end(read('public/404.html'));
  try {
    const response = await fetch(
      setting('SUPABASE_URL') +
        '/rest/v1/products?hidden=eq.false&select=id,n,p,d,img,stock,x,preorder_date,coming' +
        (id ? '&id=eq.' + id : '&order=id'),
      { headers: { apikey: setting('SUPABASE_ANON_KEY') }, signal: AbortSignal.timeout(6000) },
    );
    if (!response.ok) throw Error();
    const rows = await response.json();
    if (!id) {
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      return res.end(
        '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
          [root + '/', ...rows.map(url)]
            .map((loc) => '<url><loc>' + xml(loc) + '</loc></url>')
            .join('') +
          '</urlset>',
      );
    }
    const p = rows[0];
    if (!p)
      return res
        .status(404)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .end(read('public/404.html'));
    const title = p.n + ' — Héritiers du Vide',
      desc = (p.d || title).slice(0, 170);
    const images = (p.img?.trim().startsWith('[') ? JSON.parse(p.img) : [p.img]).filter(
      (i) => typeof i === 'string' && i.startsWith('https://') && !/\.(mov|mp4|webm)/i.test(i),
    );
    const stock =
      !p.coming && Object.entries(p.stock || {}).some(([z, n]) => n > 0 && !p.x?.includes(z));
    const product = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: p.n,
      description: desc,
      image: images,
      sku: p.id,
      offers: {
        '@type': 'Offer',
        price: p.p,
        priceCurrency: 'IDR',
        url: url(p),
        availability:
          'https://schema.org/' +
          (stock ? (p.preorder_date ? 'PreOrder' : 'InStock') : 'OutOfStock'),
      },
    };
    const html = read('index.html')
      .replace('src="config.js"', 'src="/config.js"')
      .replace('<head>', '<head><link rel="canonical" href="' + url(p) + '">')
      .replace(/<title>.*?<\/title>/, () => '<title>' + xml(title) + '</title>')
      .replace(
        /<meta\s+(?:name|property)="(description|og:title|og:description|og:url|og:image|og:type)"\s+content="[^"]*"\s*\/?>/g,
        (m, k) => {
          const value = {
            description: desc,
            'og:title': title,
            'og:description': desc,
            'og:url': url(p),
            'og:image': images[0],
            'og:type': 'product',
          }[k];
          return value ? m.replace(/content="[^"]*"/, () => 'content="' + xml(value) + '"') : m;
        },
      )
      .replace(
        '</head>',
        () =>
          '<script type="application/ld+json">' +
          JSON.stringify(product).replaceAll('<', '\\u003c') +
          '</script></head>',
      );
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(html);
  } catch {
    res.status(503).end();
  }
};
