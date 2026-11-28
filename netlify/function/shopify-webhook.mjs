// Shopify calls this URL whenever an order event happens.
import { verifyShopifyHmac, eventFromWebhook, recordEvent } from '../../lib/events.mjs';

export default async (req) => {
  if (req.method !== 'POST') return new Response('POST only', { status: 405 });
  const raw = await req.text();
  if (!verifyShopifyHmac(raw, req.headers.get('x-shopify-hmac-sha256'))) {
    return new Response('Invalid signature', { status: 401 });
  }
  const topic = req.headers.get('x-shopify-topic');
  // Same event id on Shopify's retries → used to avoid duplicates.
  const id = req.headers.get('x-shopify-event-id') || req.headers.get('x-shopify-webhook-id');
  try {
    const event = await eventFromWebhook(topic, JSON.parse(raw));
    if (!event) return new Response('ignored', { status: 200 });
    const r = await recordEvent(`${topic.replace('/', '_')}_${id}`, event);
    console.log(JSON.stringify({ topic, order: event.orderName, type: event.type, ...r }));
    return new Response('ok', { status: 200 });
  } catch (err) {
    console.error(topic, err.message);
    // 500 → Shopify retries later (up to 8 times over 4 hours).
    return new Response('error', { status: 500 });
  }
};
