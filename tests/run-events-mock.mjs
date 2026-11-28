// Offline test of the event flow: Shopify webhook → Firebase → customer email → team push → tracking page.
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
Object.assign(process.env, {
  SHOPIFY_SHOP: 'test-shop', SHOPIFY_CLIENT_ID: 'id', SHOPIFY_CLIENT_SECRET: 'shpss_secret',
  FIREBASE_PROJECT_ID: 'proj', FIREBASE_CLIENT_EMAIL: 'svc@proj.iam.gserviceaccount.com',
  FIREBASE_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).replace(/\n/g, '\\n'),
  SMTP_HOST: 'smtp.test', MAIL_USER: 'info@mooneye.in', MAIL_PASSWORD: 'x', ADMIN_KEY: 'admin123',
  EVENT_EMAIL_MODE: 'live', SITE_URL: 'https://mooneye-events.netlify.app',
});

// Fake email sending
const sentMail = [];
nodemailer.createTransport = () => ({ sendMail: async (m) => { sentMail.push(m); return { messageId: 'x' }; } });

// Fake Firestore + Google auth + FCM + Shopify
const db = {}; const pushes = [];
const ok = (j, status = 200) => ({ ok: status < 300, status, json: async () => j, text: async () => JSON.stringify(j) });
const decode = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, 'stringValue' in v ? v.stringValue : v]));
globalThis.fetch = async (url, opts = {}) => {
  const body = opts.body ? String(opts.body) : '';
  if (url.startsWith('https://oauth2.googleapis.com/token')) return ok({ access_token: 'g', expires_in: 3600 });
  if (url.includes('fcm.googleapis.com')) { pushes.push(JSON.parse(body).message.data); return ok({ name: 'm' }); }
  if (url.includes('firestore.googleapis.com')) {
    const path = new URL(url).pathname.split('/documents')[1] || '';
    if (url.includes(':runQuery')) {
      const q = JSON.parse(body).structuredQuery; const col = q.from[0].collectionId;
      let docs = Object.entries(db).filter(([k]) => k.startsWith(col + '/')).map(([k, v]) => ({ name: 'x/' + k, fields: v }));
      const w = q.where?.fieldFilter; if (w) docs = docs.filter((d) => d.fields[w.field.fieldPath]?.stringValue === w.value.stringValue);
      return ok(docs.map((d) => ({ document: d })));
    }
    if (opts.method === 'POST') {
      const id = new URL(url).searchParams.get('documentId'); const key = path.slice(1) + '/' + id;
      if (db[key]) return ok({ error: 'exists' }, 409);
      db[key] = JSON.parse(body).fields; return ok({});
    }
    if (opts.method === 'PATCH') { const key = decodeURIComponent(path.slice(1)); Object.assign(db[key], JSON.parse(body).fields); return ok({}); }
    if (opts.method === 'DELETE') { delete db[decodeURIComponent(path.slice(1))]; return ok({}); }
  }
  if (url.includes('/oauth/access_token')) return ok({ access_token: 'tok', expires_in: 86399 });
  if (url.includes('graphql.json')) {
    const { query: q } = JSON.parse(body);
    if (q.includes('order(id:')) return ok({ data: { order: { name: '#5001', email: 'priya@gmail.com', statusPageUrl: 'https://mooneye.in/s', customer: { firstName: 'Priya' }, lineItems: { nodes: [{ title: 'Moon Ring', quantity: 1, variantTitle: '7' }] } } } });
    if (q.includes('fulfillment(id:')) return ok({ data: { fulfillment: { trackingInfo: [{ company: 'Delhivery', number: 'DL123', url: 'https://t.dl/DL123' }] } } });
    if (q.includes('orders(first: 5')) return ok({ data: { orders: { nodes: [{ name: '#5001', email: 'priya@gmail.com', createdAt: '2026-11-20T10:00:00Z', cancelledAt: null, cancelReason: null,
      displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'FULFILLED', statusPageUrl: 'https://mooneye.in/s', totalPriceSet: { shopMoney: { amount: '2499', currencyCode: 'INR' } },
      lineItems: { nodes: [{ title: 'Moon Ring', quantity: 1, variantTitle: '7' }] },
      fulfillments: [{ displayStatus: 'OUT_FOR_DELIVERY', status: 'SUCCESS', estimatedDeliveryAt: null, inTransitAt: '2026-11-22T00:00:00Z', deliveredAt: null, trackingInfo: [{ company: 'Delhivery', number: 'DL123', url: 'https://t.dl/DL123' }] }], refunds: [] }] } } });
  }
  throw new Error('unexpected fetch ' + url);
};

const webhook = (await import('../netlify/functions/shopify-webhook.mjs')).default;
const feed = (await import('../netlify/functions/events-feed.mjs')).default;
const track = (await import('../netlify/functions/track-order.mjs')).default;

const sign = (raw) => crypto.createHmac('sha256', 'shpss_secret').update(raw).digest('base64');
const send = (topic, payload, eventId, badSig = false) => {
  const raw = JSON.stringify(payload);
  return webhook(new Request('https://x/.netlify/functions/shopify-webhook', { method: 'POST', body: raw,
    headers: { 'x-shopify-topic': topic, 'x-shopify-event-id': eventId, 'x-shopify-hmac-sha256': badSig ? 'nope' : sign(raw) } }));
};
let failed = 0; const check = (n, c) => { console.log((c ? 'PASS ' : 'FAIL ') + n); if (!c) failed++; };

const ORDER = { id: 5001, name: '#5001', email: 'priya@gmail.com', currency: 'INR', total_price: '2499.00', order_status_url: 'https://mooneye.in/s',
  customer: { first_name: 'Priya' }, line_items: [{ title: 'Moon Ring', quantity: 1, variant_title: '7' }] };

// Fake team device for push
db['pushTokens/dev1'] = { token: { stringValue: 'tok-abc' }, createdAt: { stringValue: '2026-11-28T00:00:00Z' } };

check('bad signature rejected', (await send('orders/create', ORDER, 'e0', true)).status === 401);

let r = await send('orders/create', ORDER, 'e1');
check('order webhook accepted', r.status === 200);
check('order saved to Firebase', Boolean(db['events/orders_create_e1']));
check('order email sent to customer', sentMail.length === 1 && sentMail[0].to === 'priya@gmail.com' && /confirmed/.test(sentMail[0].subject));
check('order email has items + total', sentMail[0].html.includes('Moon Ring') && sentMail[0].html.includes('2,499'));
check('team push sent', pushes.length === 1 && pushes[0].title === 'New order');

await send('orders/create', ORDER, 'e1'); // Shopify retry
check('retry does not duplicate email', sentMail.length === 1);

await send('fulfillments/create', { id: 81, order_id: 5001, tracking_company: 'Delhivery', tracking_number: 'DL123', tracking_url: 'https://t.dl/DL123' }, 'e2');
check('shipped email with tracking', sentMail.length === 2 && sentMail[1].html.includes('DL123') && /on its way/.test(sentMail[1].subject));

await send('fulfillment_events/create', { order_id: 5001, fulfillment_id: 9, status: 'in_transit' }, 'e3');
check('in-transit logged, no email', Boolean(db['events/fulfillment_events_create_e3']) && sentMail.length === 2);

await send('fulfillment_events/create', { order_id: 5001, fulfillment_id: 9, status: 'out_for_delivery' }, 'e4');
check('out-for-delivery email', sentMail.length === 3 && /Arriving today/.test(sentMail[2].subject));

await send('fulfillment_events/create', { order_id: 5001, fulfillment_id: 9, status: 'out_for_delivery' }, 'e5'); // courier sends status twice
check('same status twice → one email', sentMail.length === 3);

await send('refunds/create', { id: 71, order_id: 5001, transactions: [{ kind: 'refund', status: 'success', amount: '500.00', currency: 'INR' }] }, 'e6');
check('refund email with amount', sentMail.length === 4 && sentMail[3].subject.includes('500'));

await send('refunds/create', { order_id: 5001, transactions: [] }, 'e7');
check('zero-money refund ignored', sentMail.length === 4 && !db['events/refunds_create_e7']);
await send('refunds/create', { id: 72, order_id: 5001, transactions: [{ kind: 'refund', status: 'success', amount: '300.00', currency: 'INR' }] }, 'e8');
check('second refund gets its own email', sentMail.length === 5 && sentMail[4].subject.includes('300'));

// Dashboard feed
r = await feed(new Request('https://x/f', { headers: { 'x-admin-key': 'admin123' } }));
const f = await r.json();
check('dashboard lists events', f.events.length === 7);
check('dashboard needs admin key', (await feed(new Request('https://x/f', { headers: { 'x-admin-key': 'no' } }))).status === 401);

// Customer tracking page
const t = async (order, email) => (await track(new Request('https://x/t', { method: 'POST', body: JSON.stringify({ order, email }) }))).json();
let tr = await t('5001', 'PRIYA@gmail.com');
check('tracking works with right email', tr.found && tr.timeline.length === 7 && tr.tracking[0].number === 'DL123');
tr = await t('5001', 'someone@else.com');
check('tracking hidden for wrong email', tr.found === false);

console.log(failed ? `\n${failed} test(s) failed` : '\nAll event tests passed');
process.exit(failed ? 1 : 0);
