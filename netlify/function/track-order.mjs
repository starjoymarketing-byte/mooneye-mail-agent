// Public order tracking for customers: order number + the email used at checkout.
// Returns nothing unless BOTH match, so order details can't be guessed.
import { query } from '../../lib/firebase.mjs';
import { ordersForEmail } from '../../lib/shopify.mjs';

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const NOT_FOUND = { found: false, message: "We couldn't find an order with that number and email. Please check both and try again." };

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const { order, email } = await req.json().catch(() => ({}));
  if (!order || !email) return json(NOT_FOUND);
  const orderName = '#' + String(order).trim().replace(/^#/, '');
  const emailLower = String(email).trim().toLowerCase();

  // Live status from Shopify (also covers orders placed before this app was installed).
  const orders = await ordersForEmail(emailLower).catch(() => []);
  const o = orders.find((x) => x.order === orderName);
  if (!o) return json(NOT_FOUND);

  // Event history from Firebase.
  const events = (await query('events', { where: ['orderName', orderName], limit: 50 }).catch(() => []))
    .filter((e) => e.emailLower === emailLower)
    .map((e) => ({ type: e.type, title: e.title, at: e.createdAt, detail: e.detail || null, tracking: e.tracking || null }))
    .reverse();

  // Build a timeline from Shopify data if no events were recorded yet.
  if (!events.length) {
    events.push({ type: 'order_confirmed', title: 'Order placed', at: o.placed });
    for (const s of o.shipments) {
      if (s.shippedOn) events.push({ type: 'shipped', title: 'Shipped', at: s.shippedOn, tracking: s.tracking[0] || null });
      if (s.deliveredOn) events.push({ type: 'delivered', title: 'Delivered', at: s.deliveredOn });
    }
    if (o.cancelled) events.push({ type: 'cancelled', title: 'Order cancelled', at: o.cancelled.on });
    for (const r of o.refunds) events.push({ type: 'refunded', title: `Refund of ${r.amount} processed`, at: r.on });
  }

  return json({
    found: true,
    order: o.order, placed: o.placed, items: o.items, total: o.total,
    status: o.cancelled ? 'Cancelled' : (o.shipments.at(-1)?.status || o.fulfillment || 'Processing').replace(/_/g, ' '),
    tracking: o.shipments.flatMap((s) => s.tracking),
    timeline: events,
  });
};
