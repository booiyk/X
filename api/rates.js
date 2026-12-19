const env = process.env;
module.exports = async function rates(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();
  const { zip, items } = req.body || {};
  if (
    !/^\d{5}$/.test(zip) ||
    !Array.isArray(items) ||
    !items.length ||
    items.length > 50 ||
    items.some(
      (i) => !i || !/^[\w-]{1,100}$/.test(i.id) || !Number.isInteger(i.q) || i.q < 1 || i.q > 999,
    )
  )
    return res.status(400).end();
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!env.BITESHIP_KEY || !env.ORIGIN_POSTAL_CODE || !key || !env.SUPABASE_URL)
    return res.status(503).end();
  const db = {
    apikey: key,
    Authorization: 'Bearer ' + key,
    'Content-Type': 'application/json',
    Prefer: 'return=representation',
  };
  async function json(url, headers, body) {
    const r = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(7000),
    });
    if (!r.ok) throw Error();
    return r.json();
  }
  try {
    const base = env.SUPABASE_URL + '/rest/v1/';
    const ids = '&id=in.(' + items.map((i) => i.id).join(',') + ')';
    const [products, costs] = await Promise.all([
      json(base + 'products?select=id,n,p&hidden=eq.false' + ids, db),
      json(base + 'store_costs?select=id,grams' + ids, db),
    ]);
    const basket = items.map((i) => ({
      id: i.id,
      q: i.q,
      p: products.find((p) => p.id === i.id)?.p,
    }));
    const lines = basket.map((i) => ({
      name: products.find((p) => p.id === i.id)?.n,
      value: i.p,
      quantity: i.q,
      weight: costs.find((c) => c.id === i.id)?.grams,
    }));
    if (lines.some((l) => !l.name || !l.weight)) return res.json({ offers: [] });
    const result = await json(
      'https://api.biteship.com/v1/rates/couriers',
      { Authorization: env.BITESHIP_KEY, 'Content-Type': 'application/json' },
      {
        origin_postal_code: Number(env.ORIGIN_POSTAL_CODE),
        destination_postal_code: Number(zip),
        couriers: env.BITESHIP_COURIERS || 'jne,jnt',
        items: lines,
      },
    );
    const options = new Map();
    for (const p of result.pricing || []) {
      if (Number.isInteger(p.price) && p.price > 0 && !options.has(p.price))
        options.set(p.price, {
          price: p.price,
          service: p.courier_name + ' · ' + p.courier_service_name,
          zip,
          items: basket,
        });
    }
    if (!options.size) return res.status(422).end();
    const offers = await json(
      base + 'delivery_quotes?select=id,price,service',
      db,
      [...options.values()].sort((a, b) => a.price - b.price).slice(0, 8),
    );
    return res.json({ offers });
  } catch {
    return res.status(502).end();
  }
};
