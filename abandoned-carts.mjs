// Every hour: finds checkouts left unfinished for 1–24 hours and sends one reminder per checkout.
// Shopify has no "cart abandoned" webhook, so this checks on a schedule.
import { gql } from '../../lib/shopify.mjs';
import { recordEvent } from '../../lib/events.mjs';

const money = (m) => m ? new Intl.NumberFormat('en-IN', { style: 'currency', currency: m.currencyCode }).format(Number(m.amount)) : null;

export default async () => {
  const d = await gql(`{ abandonedCheckouts(first: 50, reverse: true) { nodes {
      id createdAt updatedAt completedAt abandonedCheckoutUrl
      totalPriceSet { shopMoney { amount currencyCode } }
      customer { firstName defaultEmailAddress { emailAddress marketingState } }
      lineItems(first: 5) { nodes { title quantity } } } } }`);
  const now = Date.now();
  const results = [];
  for (const c of d.abandonedCheckouts.nodes) {
    const age = (now - new Date(c.updatedAt || c.createdAt).getTime()) / 36e5;
    const email = c.customer?.defaultEmailAddress?.emailAddress;
    if (c.completedAt || !email || age < 1 || age > 24) continue;
    const id = c.id.split('/').pop();
    const r = await recordEvent(`abandoned_${id}`, {
      source: 'shopify', type: 'abandoned_cart', title: 'Cart abandoned', checkoutId: `checkout${id}`,
      email, customerName: c.customer?.firstName || '', total: money(c.totalPriceSet?.shopMoney),
      items: c.lineItems.nodes.map((l) => `${l.quantity} × ${l.title}`), checkoutUrl: c.abandonedCheckoutUrl,
      // Customers who unsubscribed from marketing still see it on the dashboard but get no email.
    }, { notifyCustomer: c.customer?.defaultEmailAddress?.marketingState !== 'UNSUBSCRIBED' });
    if (!r.duplicate) results.push({ id, ...r });
  }
  console.log(JSON.stringify({ abandonedReminders: results }));
  return new Response(JSON.stringify({ ok: true, results }), { headers: { 'content-type': 'application/json' } });
};

export const config = { schedule: '@hourly' };
