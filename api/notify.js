// Supabase Database Webhook, configured separately for orders INSERT/UPDATE.
const env = process.env;
module.exports = async function notify(req, res) {
  if (req.method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      email_enabled: !!(env.STORE_WEBHOOK_SECRET && env.RESEND_API_KEY && env.STORE_SENDER),
      whatsapp_enabled: !!(
        env.STORE_WEBHOOK_SECRET &&
        env.WA_TOKEN &&
        env.WA_PHONE_ID &&
        env.WA_TEMPLATE &&
        env.WA_GRAPH_VERSION
      ),
    });
  }
  if (req.method !== 'POST') return res.status(405).end();
  if (
    !env.STORE_WEBHOOK_SECRET ||
    req.headers.authorization !== 'Bearer ' + env.STORE_WEBHOOK_SECRET
  )
    return res.status(401).end();
  const { schema, table, type, record: o, old_record: previous } = req.body || {};
  if (schema !== 'public' || table !== 'orders' || !o?.info || !['INSERT', 'UPDATE'].includes(type))
    return res.status(400).end();
  if (previous?.status === o.status || o.info.alerts !== true) return res.status(204).end();
  const jobs = [];
  const send = async (url, key, body, extra = {}) => {
    const r = await fetch(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', ...extra },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(7000),
    });
    if (!r.ok) throw Error();
  };
  if (o.info.email && env.RESEND_API_KEY && env.STORE_SENDER) {
    jobs.push(
      send(
        'https://api.resend.com/emails',
        env.RESEND_API_KEY,
        {
          from: env.STORE_SENDER,
          to: [o.info.email],
          subject: 'Status pesanan Héritiers du Vide',
          text:
            'Pesanan ' +
            o.no +
            ' · ' +
            o.status +
            '\nLacak pesanan di https://x-official.vercel.app/#/akun',
        },
        { 'Idempotency-Key': o.id + '-' + o.status },
      ),
    );
  }
  const phone = String(o.info.phone)
    .replace(/\D/g, '')
    .replace(/^0/, o.info.country === 'Malaysia' ? '60' : '62');
  if (
    env.WA_TOKEN &&
    env.WA_PHONE_ID &&
    env.WA_TEMPLATE &&
    env.WA_GRAPH_VERSION &&
    /^\d{8,15}$/.test(phone)
  ) {
    jobs.push(
      send(
        'https://graph.facebook.com/' + env.WA_GRAPH_VERSION + '/' + env.WA_PHONE_ID + '/messages',
        env.WA_TOKEN,
        {
          messaging_product: 'whatsapp',
          to: phone,
          type: 'template',
          template: {
            name: env.WA_TEMPLATE,
            language: { code: 'id' },
            components: [
              {
                type: 'body',
                parameters: [o.no, o.status].map((text) => ({ type: 'text', text })),
              },
            ],
          },
        },
      ),
    );
  }
  if (!jobs.length) return res.status(503).end();
  const results = await Promise.allSettled(jobs);
  return res.status(results.every((r) => r.status === 'fulfilled') ? 204 : 502).end();
};
