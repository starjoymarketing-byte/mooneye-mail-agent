import { config } from './config.mjs';

// Dev Dashboard apps get a short-lived Admin API token through the
// client credentials grant (Client ID + Client Secret → access token).
let cached = { token: null, expires: 0 };

async function getToken() {
  if (cached.token && Date.now() < cached.expires - 60_000) return cached.token;
  const { shop, clientId, clientSecret } = config.shopify;
  const res = await fetch(`https://${shop}.myshopify.com/admin/oauth/access_token`, {
    method: 'POST',
    signal: AbortSignal.timeout(6000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
  });
  if (!res.ok) throw new Error(`Shopify token request failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  cached = { token: data.access_token, expires: Date.now() + (Number(data.expires_in || 86399) * 1000) };
  return cached.token;
}

export async function gql(query, variables = {}) {
  const { shop, apiVersion } = config.shopify;
  const res = await fetch(`https://${shop}.myshopify.com/admin/api/${apiVersion}/graphql.json`, {
    method: 'POST',
    signal: AbortSignal.timeout(6000),
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': await getToken() },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(`Shopify API error: ${JSON.stringify(json.errors || json)}`);
  return json.data;
}

const money = (m) => m ? new Intl.NumberFormat('en-IN', { style: 'currency', currency: m.currencyCode || 'INR' }).format(Number(m.amount)) : null;
const esc = (s) => String(s).replace(/["\\]/g, '');

const ORDER_FIELDS = `
  name email createdAt cancelledAt cancelReason
  displayFinancialStatus displayFulfillmentStatus statusPageUrl
  totalPriceSet { shopMoney { amount currencyCode } }
  lineItems(first: 10) { nodes { title quantity variantTitle } }
  fulfillments(first: 5) { displayStatus status estimatedDeliveryAt inTransitAt deliveredAt
    trackingInfo(first: 3) { company number url } }
  refunds(first: 5) { createdAt totalRefundedSet { shopMoney { amount currencyCode } } }`;

function shapeOrder(o) {
  return {
    order: o.name,
    placed: o.createdAt?.slice(0, 10),
    total: money(o.totalPriceSet?.shopMoney),
    payment: o.displayFinancialStatus,
    fulfillment: o.displayFulfillmentStatus,
    cancelled: o.cancelledAt ? { on: o.cancelledAt.slice(0, 10), reason: o.cancelReason } : null,
    items: o.lineItems.nodes.map((l) => `${l.quantity} × ${l.title}${l.variantTitle ? ` (${l.variantTitle})` : ''}`),
    shipments: o.fulfillments.map((f) => ({
      status: f.displayStatus, // e.g. IN_TRANSIT, OUT_FOR_DELIVERY, DELIVERED
      shippedOn: f.inTransitAt?.slice(0, 10) || null,
      expectedDelivery: f.estimatedDeliveryAt?.slice(0, 10) || null,
      deliveredOn: f.deliveredAt?.slice(0, 10) || null,
      tracking: f.trackingInfo.map((t) => ({ courier: t.company, number: t.number, link: t.url })),
    })),
    refunds: o.refunds.map((r) => ({ on: r.createdAt.slice(0, 10), amount: money(r.totalRefundedSet?.shopMoney) })),
    orderStatusPage: o.statusPageUrl,
  };
}

// Only ever returns orders that belong to the sender's email address.
export async function ordersForEmail(email) {
  const d = await gql(`query($q: String!) { orders(first: 5, query: $q, sortKey: CREATED_AT, reverse: true) { nodes { ${ORDER_FIELDS} } } }`,
    { q: `email:"${esc(email)}" status:any` });
  return d.orders.nodes
    .filter((o) => (o.email || '').toLowerCase() === email.toLowerCase())
    .map(shapeOrder);
}

// Checks whether an order number the customer mentioned exists under a different email.
export async function orderExistsForOtherEmail(orderNumber, email) {
  const name = String(orderNumber).replace(/^#?/, '#');
  const d = await gql(`query($q: String!) { orders(first: 1, query: $q) { nodes { name email } } }`, { q: `name:"${esc(name)}" status:any` });
  const o = d.orders.nodes[0];
  return Boolean(o && (o.email || '').toLowerCase() !== email.toLowerCase());
}

const PRODUCT_FIELDS = `
  title handle description productType tags onlineStoreUrl totalInventory
  priceRangeV2 { minVariantPrice { amount currencyCode } maxVariantPrice { amount currencyCode } }
  compareAtPriceRange { maxVariantCompareAtPrice { amount currencyCode } }
  collections(first: 3) { nodes { title } }
  variants(first: 25) { nodes { title price compareAtPrice availableForSale selectedOptions { name value } } }
  media(first: 6) { nodes { preview { image { url } } } }`;

function shapeProduct(p) {
  if (!p) return null;
  const min = p.priceRangeV2.minVariantPrice, max = p.priceRangeV2.maxVariantPrice;
  const mrp = p.compareAtPriceRange?.maxVariantCompareAtPrice;
  const options = {};
  for (const v of p.variants.nodes) for (const o of v.selectedOptions || []) {
    if (o.name === 'Title') continue;
    (options[o.name] ||= new Set()).add(o.value + (v.availableForSale ? '' : ' (sold out)'));
  }
  return {
    title: p.title,
    link: p.onlineStoreUrl,
    price: min.amount === max.amount ? money(min) : `${money(min)} – ${money(max)}`,
    mrp: mrp && Number(mrp.amount) > Number(max.amount) ? money(mrp) : null,
    discountPercent: mrp && Number(mrp.amount) > Number(min.amount) ? Math.round((1 - Number(min.amount) / Number(mrp.amount)) * 100) : null,
    inStock: p.variants.nodes.some((v) => v.availableForSale),
    options: Object.fromEntries(Object.entries(options).map(([k, v]) => [k, [...v]])),
    category: p.productType || null,
    collections: (p.collections?.nodes || []).map((c) => c.title),
    // product description = materials, stone details, dimensions, care etc.
    details: (p.description || '').replace(/\s+/g, ' ').trim().slice(0, 1500),
    images: p.media.nodes.map((m) => m.preview?.image?.url).filter(Boolean),
  };
}

// Search by words, with optional price range (in store currency).
export async function searchProducts(text, { limit = 3, minPrice, maxPrice } = {}) {
  const parts = ['status:active', 'published_status:published'];
  if (minPrice) parts.push(`price:>=${Number(minPrice)}`);
  if (maxPrice) parts.push(`price:<=${Number(maxPrice)}`);
  const run = async (words) => (await gql(`query($q: String!, $n: Int!) { products(first: $n, query: $q, sortKey: RELEVANCE) { nodes { ${PRODUCT_FIELDS} } } }`,
    { q: [...parts, esc(words || '')].join(' ').trim(), n: limit })).products.nodes;
  let nodes = await run(text);
  // Nothing found with all words? Try the most specific single words.
  if (!nodes.length && text) {
    for (const w of String(text).split(/\s+/).filter((x) => x.length > 3).sort((a, b) => b.length - a.length).slice(0, 2)) {
      nodes = await run(w); if (nodes.length) break;
    }
  }
  return nodes.map(shapeProduct);
}

// Product links pasted in the email, e.g. https://mooneye.in/products/moon-ring
export async function productsFromLinks(text) {
  const handles = [...new Set([...String(text).matchAll(/\/products\/([a-z0-9-]+)/gi)].map((m) => m[1].toLowerCase()))].slice(0, 3);
  const out = [];
  for (const handle of handles) {
    const d = await gql(`query($h: String!) { productByIdentifier(identifier: { handle: $h }) { status ${PRODUCT_FIELDS} } }`, { h: handle });
    if (d.productByIdentifier?.status === 'ACTIVE') out.push(shapeProduct(d.productByIdentifier));
  }
  return out;
}

// Store policies (returns, shipping, contact) — trimmed so the AI gets the key points.
let policyCache = null;
export async function storePolicies() {
  if (policyCache) return policyCache;
  const d = await gql(`{ shop { name shopPolicies { type body } } }`);
  const clean = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  policyCache = Object.fromEntries(d.shop.shopPolicies
    .filter((p) => ['REFUND_POLICY', 'SHIPPING_POLICY', 'CONTACT_INFORMATION'].includes(p.type))
    .map((p) => [p.type.toLowerCase(), clean(p.body).slice(0, 2500)]));
  return policyCache;
}

export async function abandonedCartsForEmail(email) {
  const d = await gql(`{ abandonedCheckouts(first: 50, reverse: true) { nodes {
      abandonedCheckoutUrl createdAt completedAt
      totalPriceSet { shopMoney { amount currencyCode } }
      customer { defaultEmailAddress { emailAddress } }
      lineItems(first: 5) { nodes { title quantity } } } } }`);
  return d.abandonedCheckouts.nodes
    .filter((c) => !c.completedAt && (c.customer?.defaultEmailAddress?.emailAddress || '').toLowerCase() === email.toLowerCase())
    .slice(0, 2)
    .map((c) => ({
      started: c.createdAt.slice(0, 10),
      total: money(c.totalPriceSet?.shopMoney),
      items: c.lineItems.nodes.map((l) => `${l.quantity} × ${l.title}`),
      resumeLink: c.abandonedCheckoutUrl,
    }));
}
