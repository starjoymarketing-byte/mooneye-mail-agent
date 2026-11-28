// Turns Shopify webhooks into events, saves them to Firebase, emails the customer, pushes to the team.
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { config } from './config.mjs';
import { createDoc, updateDoc, pushToTeam, firebaseReady } from './firebase.mjs';
import { emailFor } from './event-emails.mjs';
import { gql } from './shopify.mjs';

// off  = log events only, no customer emails
// test = every customer email goes to EVENT_TEST_EMAIL instead of the customer
// live = customers get the emails
const emailMode = () => process.env.EVENT_EMAIL_MODE || 'test';

export function verifyShopifyHmac(rawBody, hmacHeader) {
  if (!hmacHeader || !config.shopify.clientSecret) return false;
  const digest = crypto.createHmac('sha256', config.shopify.clientSecret).update(rawBody, 'utf8').digest('base64');
  const a = Buffer.from(digest), b = Buffer.from(hmacHeader);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const money = (amount, currency = 'INR') =>
  amount == null ? null : new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(Number(amount));
const lineItems = (o) => (o.line_items || []).map((l) => `${l.quantity} × ${l.title}${l.variant_title ? ` (${l.variant_title})` : ''}`);
const customerName = (o) => o.customer?.first_name || o.billing_address?.first_name || o.shipping_address?.first_name || '';

// The fulfillment-event payload has no customer details, so fetch them from the order.
async function orderBasics(orderId) {
  const d = await gql(`query($id: ID!) { order(id: $id) { name email statusPageUrl
      customer { firstName } lineItems(first: 10) { nodes { title quantity variantTitle } } } }`,
  { id: `gid://shopify/Order/${orderId}` });
  const o = d.order || {};
  return {
    orderName: o.name, email: o.email, customerName: o.customer?.firstName || '', orderStatusUrl: o.statusPageUrl,
    items: (o.lineItems?.nodes || []).map((l) => `${l.quantity} × ${l.title}${l.variantTitle ? ` (${l.variantTitle})` : ''}`),
  };
}

const COURIER_STATUS = {
  out_for_delivery: { type: 'out_for_delivery', title: 'Out for delivery' },
  delivered: { type: 'delivered', title: 'Delivered' },
  attempted_delivery: { type: 'delivery_attempted', title: 'Delivery attempted' },
  in_transit: { type: 'in_transit', title: 'In transit' },
  confirmed: { type: 'in_transit', title: 'Picked up by courier' },
  ready_for_pickup: { type: 'in_transit', title: 'Ready for pickup' },
  failure: { type: 'delivery_failed', title: 'Delivery failed' },
};

// Webhook topic + payload → normalized event (or null to ignore).
export async function eventFromWebhook(topic, p) {
  const base = { source: 'shopify', topic };
  switch (topic) {
    case 'orders/create':
      return { ...base, type: 'order_confirmed', title: 'New order', orderId: String(p.id), orderName: p.name,
        email: p.email || p.contact_email, customerName: customerName(p), items: lineItems(p),
        total: money(p.total_price, p.currency), orderStatusUrl: p.order_status_url };
    case 'orders/cancelled':
      return { ...base, type: 'cancelled', title: 'Order cancelled', orderId: String(p.id), orderName: p.name,
        email: p.email || p.contact_email, customerName: customerName(p), items: lineItems(p), detail: p.cancel_reason || '' };
    case 'refunds/create': {
      const amount = (p.transactions || []).filter((t) => t.kind === 'refund' && t.status === 'success')
        .reduce((s, t) => s + Number(t.amount), 0);
      if (!amount) return null; // e.g. a restock-only refund with no money
      const currency = p.transactions?.[0]?.currency || 'INR';
      return { ...base, type: 'refunded', title: 'Refund processed', orderId: String(p.order_id), onceKey: `refund_${p.id}`,
        ...(await orderBasics(p.order_id)), amount: money(amount, currency) };
    }
    case 'fulfillments/create':
      return { ...base, type: 'shipped', title: 'Shipped', orderId: String(p.order_id), onceKey: `${p.order_id}_shipped_${p.id}`,
        ...(await orderBasics(p.order_id)),
        tracking: { company: p.tracking_company, number: p.tracking_number, url: p.tracking_url } };
    case 'fulfillment_events/create': {
      const s = COURIER_STATUS[p.status];
      if (!s) return null;
      const basics = await orderBasics(p.order_id);
      const f = await gql(`query($id: ID!) { fulfillment(id: $id) { trackingInfo(first: 1) { company number url } } }`,
        { id: `gid://shopify/Fulfillment/${p.fulfillment_id}` }).catch(() => null);
      return { ...base, ...s, orderId: String(p.order_id), onceKey: `${p.order_id}_${s.type}_${p.fulfillment_id}`, ...basics, detail: p.message || '',
        tracking: f?.fulfillment?.trackingInfo?.[0] || null };
    }
    default:
      return null;
  }
}

async function sendEmail(to, mail) {
  const t = nodemailer.createTransport({
    host: config.smtp.host, port: config.smtp.port, secure: config.smtp.secure,
    auth: { user: config.imap.user, pass: config.imap.pass },
  });
  await t.sendMail({ from: { name: config.brand, address: config.supportEmail }, to, subject: mail.subject, html: mail.html, text: mail.text,
    headers: { 'Auto-Submitted': 'auto-generated' } });
}

const pushText = (e) => `${e.orderName || ''} ${e.customerName ? '· ' + e.customerName : ''} ${e.total || e.amount || ''}`.trim();

/**
 * Save → email customer → push team. Safe to call twice for the same event:
 * the Firebase document id makes it run only once, and each order gets at most one email per event type.
 */
export async function recordEvent(id, e, { notifyCustomer = true, notifyTeam = true } = {}) {
  if (!firebaseReady()) throw new Error('Firebase is not configured');
  const now = new Date().toISOString();
  const doc = {
    type: e.type, title: e.title, source: e.source || 'shopify', createdAt: now,
    orderId: e.orderId || null, orderName: e.orderName || null,
    emailLower: (e.email || '').toLowerCase() || null, customerName: e.customerName || null,
    items: e.items || [], total: e.total || null, amount: e.amount || null, detail: e.detail || null,
    tracking: e.tracking || null, emailStatus: 'none',
  };
  const isNew = await createDoc('events', id, doc);
  if (!isNew) return { duplicate: true };

  let emailStatus = 'none';
  const mail = notifyCustomer ? emailFor(e) : null;
  const mode = emailMode();
  if (mail && e.email && mode !== 'off') {
    // one email per order per event type, even if Shopify fires twice
    const onceKey = e.onceKey || `${e.orderId || e.checkoutId}_${e.type}`;
    if (await createDoc('emailsSent', onceKey, { createdAt: now, eventId: id })) {
      const to = mode === 'live' ? e.email : process.env.EVENT_TEST_EMAIL;
      if (to) {
        try { await sendEmail(to, mail); emailStatus = mode === 'live' ? 'sent' : `test → ${to}`; }
        catch (err) { emailStatus = `failed: ${err.message}`; }
      } else emailStatus = 'skipped: no EVENT_TEST_EMAIL';
    } else emailStatus = 'already sent';
    await updateDoc('events', id, { emailStatus });
  }

  let pushed = 0;
  if (notifyTeam) pushed = await pushToTeam({ title: e.title, body: pushText(e) || e.detail || '', link: '/dashboard.html' }).catch(() => 0);
  return { duplicate: false, emailStatus, pushed };
}
