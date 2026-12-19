const test = require('node:test'),
  assert = require('node:assert/strict');
const rates = require('../api/rates.js'),
  notify = require('../api/notify.js');
const response = () => ({
  setHeader() {},
  status(n) {
    this.code = n;
    return this;
  },
  end() {},
  json(data) {
    this.data = data;
  },
});
test('rate quotes use catalog prices and packaged weights and retain only returned service quotes', async (t) => {
  Object.assign(process.env, {
    BITESHIP_KEY: 'fixture',
    ORIGIN_POSTAL_CODE: '12345',
    SUPABASE_URL: 'https://db.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture',
  });
  const calls = [];
  t.mock.method(global, 'fetch', async (url, opts) => {
    if (url.includes('/products?')) return Response.json([{ id: 'A', n: 'Top', p: 200000 }]);
    if (url.includes('/store_costs?')) return Response.json([{ id: 'A', grams: 250 }]);
    calls.push(JSON.parse(opts.body));
    if (url.includes('/rates/'))
      return Response.json({
        pricing: [{ courier_name: 'A', courier_service_name: 'REG', price: 15000 }],
      });
    return Response.json([{ id: 'fixture', service: 'A · REG', price: 15000 }]);
  });
  const res = response();
  await rates({ method: 'POST', body: { zip: '12345', items: [{ id: 'A', p: 1, q: 2 }] } }, res);
  assert.equal(calls[0].items[0].weight, 250);
  assert.equal(calls[0].items[0].value, 200000);
  assert.equal(calls[1][0].items[0].q, 2);
  assert.equal(res.data.offers[0].price, 15000);
});
test('notifications require opt-in and a new status', async (t) => {
  Object.assign(process.env, {
    STORE_WEBHOOK_SECRET: 'fixture',
    RESEND_API_KEY: 'fixture',
    STORE_SENDER: 'shop@example.invalid',
    WA_TOKEN: 'fixture',
    WA_PHONE_ID: '1',
    WA_TEMPLATE: 'status',
    WA_GRAPH_VERSION: 'v1',
  });
  const calls = [];
  t.mock.method(global, 'fetch', async (url, opts) => {
    calls.push(JSON.parse(opts.body));
    return Response.json({});
  });
  const record = {
    id: 'A',
    no: 'X-1',
    info: { email: 'a@example.invalid', phone: '08123456789' },
    status: 'menunggu',
  };
  const req = {
    method: 'POST',
    headers: { authorization: 'Bearer fixture' },
    body: {
      schema: 'public',
      table: 'orders',
      type: 'UPDATE',
      record,
      old_record: { status: 'menunggu' },
    },
  };
  await notify(req, response());
  record.info.alerts = true;
  await notify(req, response());
  assert.equal(calls.length, 0);
  record.status = 'lunas';
  await notify(req, response());
  assert.equal(calls.length, 2);
  assert.equal(calls[1].to, '628123456789');
});
test('delivery channel switches exclude disabled recipients and hide credentials', async (t) => {
  Object.assign(process.env, {
    STORE_WEBHOOK_SECRET: 'fixture',
    RESEND_API_KEY: 'fixture',
    STORE_SENDER: 'fixture',
    WA_TOKEN: 'fixture',
    WA_PHONE_ID: '1',
    WA_TEMPLATE: 'fixture',
    WA_GRAPH_VERSION: 'v1',
  });
  const mode = response();
  mode.setHeader = () => {};
  await notify({ method: 'GET' }, mode);
  assert.deepEqual(mode.data, { email_enabled: true, whatsapp_enabled: true });
  const calls = [];
  t.mock.method(global, 'fetch', async (url) => {
    calls.push(url);
    return Response.json({});
  });
  const record = {
    id: 'A',
    no: 'X-1',
    info: { alerts: true, email: null, phone: '08123456789' },
    status: 'menunggu',
  };
  const req = {
    method: 'POST',
    headers: { authorization: 'Bearer fixture' },
    body: { schema: 'public', table: 'orders', type: 'INSERT', record },
  };
  await notify(req, response());
  assert.equal(calls.length, 1);
  assert.match(calls[0], /facebook/);
  record.info = { alerts: true, email: 'a@example.invalid', phone: null };
  await notify(req, response());
  assert.equal(calls.length, 2);
  assert.match(calls[1], /resend/);
});
