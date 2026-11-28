// One-time setup: tells Shopify to send order events to this site.
// POST /.netlify/functions/register-webhooks   header x-admin-key: <ADMIN_KEY>
import { gql } from '../../lib/shopify.mjs';

const TOPICS = ['ORDERS_CREATE', 'ORDERS_CANCELLED', 'REFUNDS_CREATE', 'FULFILLMENTS_CREATE', 'FULFILLMENT_EVENTS_CREATE'];

export default async (req) => {
  if (!process.env.ADMIN_KEY || req.headers.get('x-admin-key') !== process.env.ADMIN_KEY) return new Response('Unauthorized', { status: 401 });
  const site = (process.env.SITE_URL || process.env.URL || '').replace(/\/$/, '');
  const uri = `${site}/.netlify/functions/shopify-webhook`;

  const existing = await gql(`{ webhookSubscriptions(first: 50) { nodes { id topic uri } } }`);
  const have = new Set(existing.webhookSubscriptions.nodes.filter((w) => w.uri === uri).map((w) => w.topic));
  const out = [];
  for (const topic of TOPICS) {
    if (have.has(topic)) { out.push({ topic, status: 'already registered' }); continue; }
    const r = await gql(`mutation($t: WebhookSubscriptionTopic!, $s: WebhookSubscriptionInput!) {
        webhookSubscriptionCreate(topic: $t, webhookSubscription: $s) { webhookSubscription { id } userErrors { field message } } }`,
    { t: topic, s: { uri, format: 'JSON' } });
    const errs = r.webhookSubscriptionCreate.userErrors;
    out.push({ topic, status: errs.length ? `error: ${errs.map((e) => e.message).join('; ')}` : 'registered' });
  }
  return new Response(JSON.stringify({ uri, webhooks: out }, null, 2), { headers: { 'content-type': 'application/json' } });
};
