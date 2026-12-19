// Snap Redirect. Never use a browser return URL or a notification body as proof of payment.
const env = process.env;
const valid = /^X-[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

async function json(url, headers, method = 'GET', data) {
  const response = await fetch(url, {
    method,
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(8000),
    redirect: 'error',
  });
  if (!response.ok) throw Error('upstream');
  return response.json();
}

module.exports = async function payment(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const production = env.MIDTRANS_ENV === 'production';
  const enabled = !!(
    env.MIDTRANS_SERVER_KEY &&
    env.SUPABASE_SERVICE_ROLE_KEY &&
    env.SUPABASE_URL &&
    (production || env.MIDTRANS_ENV === 'sandbox')
  );
  if (req.method === 'GET')
    return res.json({
      enabled,
      sandbox: !production,
      courier: !!(
        env.BITESHIP_KEY &&
        env.ORIGIN_POSTAL_CODE &&
        env.SUPABASE_URL &&
        env.SUPABASE_SERVICE_ROLE_KEY
      ),
    });
  if (req.method !== 'POST') return res.status(405).end();
  if (!enabled) return res.status(503).end();
  const { order_id: no, action } = req.body || {};
  if (typeof no !== 'string' || !valid.test(no)) return res.status(400).end();
  const domain = production ? 'midtrans.com' : 'sandbox.midtrans.com';
  const snap = 'https://app.' + domain;
  const auth = {
    Authorization: 'Basic ' + Buffer.from(env.MIDTRANS_SERVER_KEY + ':').toString('base64'),
  };
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const db = { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'return=representation' };
  const url =
    env.SUPABASE_URL +
    '/rest/v1/orders?no=eq.' +
    no +
    '&info->>pay=eq.Midtrans&select=status,total,payment_url';
  try {
    const [order] = await json(url, db);
    if (!order) return res.status(404).end();
    const update = async (patch, filter = '') => {
      const [row] = await json(url + '&status=eq.' + order.status + filter, db, 'PATCH', patch);
      if (!row) throw Error('order changed');
      return row;
    };
    if (action === 'start') {
      if (order.status !== 'menunggu') return res.json({ status: order.status });
      if (!order.payment_url) {
        // Only one request may create the payment session.
        await update({ payment_url: 'creating' }, '&payment_url=is.null');
        try {
          const result = await json(snap + '/snap/v1/transactions', auth, 'POST', {
            transaction_details: { order_id: no, gross_amount: order.total },
          });
          if (!result.redirect_url?.startsWith(snap + '/snap/')) throw Error('redirect');
          order.payment_url = (
            await update({ payment_url: result.redirect_url }, '&payment_url=eq.creating')
          ).payment_url;
        } catch (error) {
          // A failed request never disclosed a redirect. Retry only with the same order ID.
          await update({ payment_url: null }, '&payment_url=eq.creating');
          throw error;
        }
      }
      if (!order.payment_url.startsWith(snap + '/snap/')) return res.status(409).end();
      return res.json({ url: order.payment_url });
    }
    // Notifications and manual refreshes both re-read Midtrans server to server.
    const tx = await json('https://api.' + domain + '/v2/' + no + '/status', auth);
    if (tx.order_id !== no || Number(tx.gross_amount) !== order.total || tx.currency !== 'IDR')
      return res.status(409).end();
    const state = tx.transaction_status;
    let next = order.status;
    if (order.status === 'menunggu') {
      if (
        (state === 'settlement' || state === 'capture') &&
        (!tx.fraud_status || tx.fraud_status === 'accept')
      )
        next = 'lunas';
      if (state === 'expire') next = 'kedaluwarsa';
      if (state === 'cancel') next = 'dibatalkan';
    }
    if (state === 'cancel' && ['lunas', 'diproses'].includes(order.status)) next = 'refund';
    if (
      state === 'refund' &&
      ['menunggu', 'lunas', 'diproses', 'dikirim', 'selesai', 'retur'].includes(order.status)
    )
      next = 'refund';
    if (next !== order.status) await update({ status: next });
    return res.json({ status: next });
  } catch {
    return res.status(502).json({ error: 'Pembayaran belum dapat dikonfirmasi.' });
  }
};
