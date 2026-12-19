const { test } = require('node:test');
const assert = require('node:assert/strict');
const payment = require('../api/payment.js');
const no = 'X-12345678-1234-4321-ABCD-123456789ABC';
const redirect = 'https://app.sandbox.midtrans.com/snap/v3/redirection/example';
function setup(t) {
  Object.assign(process.env, {
    MIDTRANS_ENV: 'sandbox',
    MIDTRANS_SERVER_KEY: 'fixture',
    SUPABASE_URL: 'https://db.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture',
  });
  const order = { total: 151000, status: 'menunggu', payment_url: null };
  const tx = {
    order_id: no,
    gross_amount: '151000.00',
    currency: 'IDR',
    transaction_status: 'pending',
  };
  const starts = [];
  t.mock.method(global, 'fetch', async (url, opts) => {
    const body = opts.body && JSON.parse(opts.body);
    if (url.startsWith('https://db.invalid/rest/v1/orders?')) {
      if (body) Object.assign(order, body);
      return Response.json([{ ...order }]);
    }
    if (url === 'https://app.sandbox.midtrans.com/snap/v1/transactions') {
      starts.push(body.transaction_details);
      return Response.json({ redirect_url: redirect });
    }
    assert.equal(url, 'https://api.sandbox.midtrans.com/v2/' + no + '/status');
    return Response.json(tx);
  });
  async function send(action) {
    const response = {
      code: 200,
      setHeader() {},
      status(n) {
        this.code = n;
        return this;
      },
      json(value) {
        this.value = value;
      },
      end() {},
    };
    await payment(
      {
        method: 'POST',
        body: { action, order_id: no, gross_amount: 1, transaction_status: 'settlement' },
      },
      response,
    );
    return response;
  }
  return { order, tx, starts, send };
}
test('Snap uses the stored amount and reuses the existing link', async (t) => {
  const { starts, send } = setup(t);
  for (let n = 0; n < 2; n++) assert.equal((await send('start')).value.url, redirect);
  assert.deepEqual(starts, [{ order_id: no, gross_amount: 151000 }]);
});
test('Only the verified status and matching amount can confirm payment', async (t) => {
  const { order, tx, send } = setup(t);
  await send();
  assert.equal(order.status, 'menunggu');
  tx.transaction_status = 'settlement';
  tx.gross_amount = '1';
  assert.equal((await send()).code, 409);
  assert.equal(order.status, 'menunggu');
  tx.gross_amount = '151000';
  tx.fraud_status = 'challenge';
  await send();
  assert.equal(order.status, 'menunggu');
  tx.fraud_status = 'accept';
  await send();
  assert.equal(order.status, 'lunas');
  order.status = 'dikirim';
  await send();
  assert.equal(order.status, 'dikirim');
  tx.transaction_status = 'refund';
  await send();
  assert.equal(order.status, 'refund');
});
test('Expired payments never reopen Snap', async (t) => {
  const { order, tx, starts, send } = setup(t);
  tx.transaction_status = 'expire';
  await send();
  await send('start');
  assert.equal(order.status, 'kedaluwarsa');
  assert.equal(starts.length, 0);
});
test('No payment initiation without backend configuration', async (t) => {
  const { send, starts } = setup(t);
  delete process.env.MIDTRANS_SERVER_KEY;
  assert.equal((await send('start')).code, 503);
  assert.equal(starts.length, 0);
});
