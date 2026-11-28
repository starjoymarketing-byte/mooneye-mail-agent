// Offline test: fakes Shopify + AI responses and checks the app's decisions.
// Run: npm test
Object.assign(process.env, {
  SHOPIFY_SHOP: 'test-shop', SHOPIFY_CLIENT_ID: 'id', SHOPIFY_CLIENT_SECRET: 'secret',
  ANTHROPIC_API_KEY: 'key', IMAP_HOST: 'imap.test', MAIL_USER: 'info@mooneye.in', MAIL_PASSWORD: 'x',
});
const { handleEmail, shouldSkip } = await import('../lib/pipeline.mjs');

const ORDER = {
  name: '#5001', email: 'priya@gmail.com', createdAt: '2026-11-20T10:00:00Z', cancelledAt: null, cancelReason: null,
  displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'FULFILLED', statusPageUrl: 'https://mooneye.in/orders/abc',
  totalPriceSet: { shopMoney: { amount: '2499', currencyCode: 'INR' } },
  lineItems: { nodes: [{ title: 'Silver Moon Ring', quantity: 1, variantTitle: '7' }] },
  fulfillments: [{ displayStatus: 'OUT_FOR_DELIVERY', status: 'SUCCESS', estimatedDeliveryAt: null, inTransitAt: '2026-11-22T00:00:00Z', deliveredAt: null,
    trackingInfo: [{ company: 'Delhivery', number: 'DL123456', url: 'https://track.delhivery.com/DL123456' }] }],
  refunds: [],
};
let aiQueue = []; let lastProductQuery = '';
const calls = [];
globalThis.fetch = async (url, opts = {}) => {
  const body = opts.body ? String(opts.body) : '';
  calls.push(url);
  const ok = (j) => ({ ok: true, json: async () => j, text: async () => JSON.stringify(j) });
  if (url.includes('/oauth/access_token')) return ok({ access_token: 'tok', expires_in: 86399 });
  if (url.includes('graphql.json')) {
    const { query, variables } = JSON.parse(body);
    if (query.includes('orders(first: 5')) return ok({ data: { orders: { nodes: variables.q.includes('priya@gmail.com') ? [ORDER] : [] } } });
    if (query.includes('orders(first: 1')) return ok({ data: { orders: { nodes: variables.q.includes('9999') ? [{ name: '#9999', email: 'someone@else.com' }] : [] } } });
    if (query.includes('products(') || query.includes('productByIdentifier')) {
      lastProductQuery = variables.q || variables.h;
      const prod = { status: 'ACTIVE', title: 'Silver Moon Ring', handle: 'moon-ring', description: 'Crafted in 925 sterling silver with a 6 mm lab-grown moonstone. Weight 2.1 g. Adjustable band.',
        productType: 'Rings', tags: [], onlineStoreUrl: 'https://mooneye.in/products/moon-ring', totalInventory: 5,
        priceRangeV2: { minVariantPrice: { amount: '2499', currencyCode: 'INR' }, maxVariantPrice: { amount: '2499', currencyCode: 'INR' } },
        compareAtPriceRange: { maxVariantCompareAtPrice: { amount: '3999', currencyCode: 'INR' } },
        collections: { nodes: [{ title: 'Rings' }] },
        variants: { nodes: [{ title: '6', price: '2499', compareAtPrice: '3999', availableForSale: true, selectedOptions: [{ name: 'Size', value: '6' }] },
                            { title: '8', price: '2499', compareAtPrice: '3999', availableForSale: false, selectedOptions: [{ name: 'Size', value: '8' }] }] },
        media: { nodes: [{ preview: { image: { url: 'https://cdn.shopify.com/a.jpg?v=1' } } }, { preview: { image: { url: 'https://cdn.shopify.com/b.jpg' } } }] } };
      if (query.includes('productByIdentifier')) return ok({ data: { productByIdentifier: variables.h === 'moon-ring' ? prod : null } });
      return ok({ data: { products: { nodes: [prod] } } });
    }
    if (query.includes('shopPolicies')) return ok({ data: { shop: { name: 'Mooneye', shopPolicies: [
      { type: 'REFUND_POLICY', body: '<p>Returns within 7 days of delivery.</p>' }, { type: 'PRIVACY_POLICY', body: 'long' }] } } });
    if (query.includes('abandonedCheckouts')) return ok({ data: { abandonedCheckouts: { nodes: [] } } });
  }
  if (url.includes('anthropic.com')) return ok({ content: [{ type: 'text', text: aiQueue.shift() }] });
  throw new Error('unexpected fetch ' + url);
};

const email = (from, subject, text, extra = {}) => ({ from, fromAddress: from, fromName: 'Priya', subject, text, headers: {}, ...extra });
let failed = 0;
const check = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) failed++; };

// 1. Tracking question from the order's own email → reply with tracking data
aiQueue = ['{"intents":["track_order"],"order_numbers":[],"product_query":"","escalate":false,"language":"English"}', 'Hi Priya, your order #5001 is out for delivery with Delhivery (DL123456)...'];
let r = await handleEmail(email('priya@gmail.com', 'Where is my order', 'When will my ring arrive?'));
check('tracking → reply', r.action === 'reply');
check('tracking data found', r.facts.orders[0].shipments[0].tracking[0].number === 'DL123456' && r.facts.orders[0].shipments[0].status === 'OUT_FOR_DELIVERY');
check('INR price format', r.facts.orders[0].total.includes('2,499'));

// 2. Someone asks about an order that belongs to another email → no details leaked
aiQueue = ['{"intents":["order_status"],"order_numbers":["#9999"],"product_query":"","escalate":false,"language":"English"}', 'Hi, we could not find...'];
r = await handleEmail(email('stranger@gmail.com', 'Order 9999', 'Status of #9999?'));
check('foreign order → no orders shared', r.facts.orders.length === 0);
check('foreign order → warning note added', /different email/.test(r.facts.note || ''));

// 3. Product photos → reply with image gallery
aiQueue = ['{"intents":["product_images","product_info"],"order_numbers":[],"product_query":"moon ring","escalate":false,"language":"Hindi"}', 'Namaste Priya, photos below...'];
r = await handleEmail(email('priya@gmail.com', 'Photos', 'Moon ring ki aur photos bhejo, price kya hai?'));
check('product → reply with product card + photos', r.action === 'reply' && (r.html.match(/<img/g) || []).length === 2 && r.html.includes('View product'));
check('card shows price, MRP and discount', r.html.includes('2,499') && r.html.includes('3,999') && r.html.includes('38% off'));
check('product details for AI include material + sizes', /925 sterling silver/.test(r.facts.products[0].details) && r.facts.products[0].options.Size.includes('8 (sold out)'));
check('image URL sizing ok', r.html.includes('a.jpg?v=1&width=400') && r.html.includes('b.jpg?width=300'));

// 3b. Budget recommendation → price filter sent to Shopify
aiQueue = ['{"intents":["product_recommendation"],"order_numbers":[],"product_query":"silver ring","min_price":null,"max_price":3000,"escalate":false,"language":"English"}', 'Here are some ideas...'];
r = await handleEmail(email('priya@gmail.com', 'Gift', 'Suggest a silver ring under 3000 for my sister'));
check('budget filter applied', /price:<=3000/.test(lastProductQuery) && r.facts.products.length === 1);

// 3c. Customer pastes a product link → exact product used
aiQueue = ['{"intents":["product_info"],"order_numbers":[],"product_query":"","escalate":false,"language":"English"}', 'This ring is...'];
r = await handleEmail(email('priya@gmail.com', 'Question', 'Is this real silver? https://mooneye.in/products/moon-ring'));
check('product link looked up by handle', lastProductQuery === 'moon-ring' && r.facts.products[0].title === 'Silver Moon Ring');

// 3d. Store question → FAQ + trimmed policies, no private data
aiQueue = ['{"intents":["store_question"],"order_numbers":[],"product_query":"","escalate":false,"language":"English"}', 'Yes, COD is available...'];
r = await handleEmail(email('new@gmail.com', 'COD?', 'Do you have cash on delivery and what is your return policy?'));
check('store question uses FAQ + policies', /Cash on Delivery/.test(r.facts.storeFaq) && /₹149/.test(r.facts.storeFaq) && /7 days/.test(r.facts.policies.refund_policy) && !r.facts.policies.privacy_policy);

// 4. Complaint → escalate, no AI reply written
aiQueue = ['{"intents":["other"],"order_numbers":["#5001"],"product_query":"","escalate":true,"escalate_reason":"damaged item","language":"English"}'];
r = await handleEmail(email('priya@gmail.com', 'Broken ring', 'My ring arrived broken!'));
check('complaint → escalate', r.action === 'escalate' && r.reason === 'damaged item');

// 5. Loop / bulk protection
check('skip noreply', shouldSkip(email('no-reply@amazon.in', 'x', 'y')) !== null);
check('skip own domain', shouldSkip(email('sales@mooneye.in', 'x', 'y')) !== null);
check('skip auto-replies', shouldSkip(email('a@b.com', 'x', 'y', { headers: { 'auto-submitted': 'auto-replied' } })) !== null);
check('skip newsletters', shouldSkip(email('a@b.com', 'x', 'y', { headers: { 'list-unsubscribe': '<mailto:x>' } })) !== null);
check('real customer not skipped', shouldSkip(email('priya@gmail.com', 'x', 'y')) === null);

console.log(failed ? `\n${failed} test(s) failed` : '\nAll tests passed');
process.exit(failed ? 1 : 0);
