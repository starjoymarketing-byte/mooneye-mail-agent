import { config } from './config.mjs';
import { classify, writeReply } from './ai.mjs';
import { ordersForEmail, orderExistsForOtherEmail, searchProducts, productsFromLinks, storePolicies, abandonedCartsForEmail } from './shopify.mjs';
import { FAQ } from './faq.mjs';

const ORDER_INTENTS = ['track_order', 'order_status', 'cancel_request', 'refund', 'shipping_info'];

// Emails we must never auto-answer (loops, bounces, bulk mail, our own mail).
export function shouldSkip(email) {
  const from = (email.fromAddress || '').toLowerCase();
  const own = config.supportEmail.split('@')[1]?.toLowerCase();
  if (!from) return 'no sender';
  if (own && from.endsWith('@' + own)) return 'sent from our own domain';
  if (/(no-?reply|mailer-daemon|postmaster|notifications?@|bounce)/.test(from)) return 'automated sender';
  if (/shopify\.com$|facebookmail\.com$|google\.com$/.test(from)) return 'platform notification';
  const h = email.headers || {};
  if (h['auto-submitted'] && h['auto-submitted'] !== 'no') return 'auto-submitted';
  if (h['list-unsubscribe'] || /bulk|list|junk/i.test(h['precedence'] || '')) return 'newsletter or bulk mail';
  return null;
}

// Turns one incoming email into a decision: reply / escalate / ignore.
export async function handleEmail(email) {
  const skip = shouldSkip(email);
  if (skip) return { action: 'ignore', reason: skip };

  const c = await classify(email);
  if (c.ignore) return { action: 'ignore', reason: 'spam or automated', classification: c };

  const facts = { language: c.language || 'English', customerEmail: email.fromAddress, customerName: email.fromName || null };

  if (c.intents.some((i) => ORDER_INTENTS.includes(i))) {
    facts.orders = await ordersForEmail(email.fromAddress);
    // Customer quoted an order number that belongs to someone else's email: don't reveal it.
    for (const n of c.order_numbers || []) {
      const mine = facts.orders.some((o) => o.order.replace('#', '') === String(n).replace('#', ''));
      if (!mine && await orderExistsForOtherEmail(n, email.fromAddress)) {
        facts.note = `Order ${n} was placed with a different email address. Do not share its details; ask the customer to write from the email used at checkout.`;
      }
    }
    if (c.order_numbers?.length) {
      const wanted = c.order_numbers.map((n) => String(n).replace('#', ''));
      const match = facts.orders.filter((o) => wanted.includes(o.order.replace('#', '')));
      if (match.length) facts.orders = match;
    }
  }
  const wantsProduct = c.intents.some((i) => ['product_info', 'product_images'].includes(i));
  const wantsIdeas = c.intents.includes('product_recommendation');
  if (wantsProduct || wantsIdeas) {
    // 1) products they linked to, 2) products matching their words (+ budget)
    const linked = await productsFromLinks(email.text);
    const found = (wantsProduct && linked.length) ? [] : await searchProducts(c.product_query || '', {
      limit: wantsIdeas ? 4 : 3, minPrice: c.min_price, maxPrice: c.max_price,
    });
    facts.products = [...linked, ...found].slice(0, wantsIdeas ? 4 : 3);
    if (!facts.products.length) facts.productNote = `No matching product found; point them to ${config.storeUrl}/collections/all`;
  }
  if (c.intents.includes('store_question') || c.intents.includes('shipping_info') || c.intents.includes('refund')) {
    facts.storeFaq = FAQ;
    facts.policies = await storePolicies().catch(() => ({}));
  }
  if (c.intents.includes('abandoned_cart')) facts.carts = await abandonedCartsForEmail(email.fromAddress);

  if (c.escalate) {
    return { action: 'escalate', reason: c.escalate_reason || 'needs a person', classification: c, facts };
  }

  const text = await writeReply(email, facts);
  // Photos: up to 4 per product when they asked for images, else 1–2 per product.
  const perProduct = c.intents.includes('product_images') ? 4 : (facts.products || []).length > 1 ? 1 : 2;
  const images = (facts.products || []).flatMap((p) => p.images.slice(0, perProduct).map((url) => ({ url, title: p.title, link: p.link })));
  return { action: 'reply', classification: c, facts, text, html: toHtml(text, images, facts.products || []) };
}

const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const sized = (u, w) => `${u}${u.includes('?') ? '&' : '?'}width=${w}`;

export function toHtml(text, images = [], products = []) {
  const body = escHtml(text)
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#7a5c3e">$1</a>')
    .replace(/\n/g, '<br>');
  // One card per product: main photo, name, price, MRP/discount, stock, button. Extra photos below it.
  const cards = products.filter(Boolean).map((p) => {
    const pics = images.filter((i) => i.title === p.title);
    if (!pics.length) return '';
    const [main, ...more] = pics;
    const price = `<b style="font-size:16px;color:#222">${escHtml(p.price || '')}</b>` +
      (p.mrp ? ` <span style="color:#999;text-decoration:line-through;font-size:13px">${escHtml(p.mrp)}</span>` : '') +
      (p.discountPercent ? ` <span style="color:#256c3a;font-size:13px;font-weight:bold">${p.discountPercent}% off</span>` : '');
    return `<table cellpadding="0" cellspacing="0" style="width:100%;max-width:520px;margin:16px 0;border:1px solid #eee;border-radius:10px">
<tr><td style="padding:12px;width:170px;vertical-align:top"><a href="${p.link || '#'}"><img src="${sized(main.url, 400)}" width="160" alt="${escHtml(p.title)}" style="border-radius:8px;display:block"></a></td>
<td style="padding:12px 12px 12px 4px;vertical-align:top;font-family:Arial,sans-serif">
<div style="font-size:14px;font-weight:bold;color:#222;line-height:1.4">${escHtml(p.title)}</div>
<div style="margin:8px 0">${price}</div>
<div style="font-size:12px;color:${p.inStock ? '#256c3a' : '#a33a26'}">${p.inStock ? 'In stock' : 'Currently sold out'}</div>
${p.link ? `<a href="${p.link}" style="display:inline-block;margin-top:10px;background:#7a5c3e;color:#fff;text-decoration:none;padding:8px 14px;border-radius:6px;font-size:13px">View product</a>` : ''}
</td></tr>
${more.length ? `<tr><td colspan="2" style="padding:0 12px 12px">${more.map((i) => `<a href="${p.link || '#'}"><img src="${sized(i.url, 300)}" width="110" style="margin:4px 4px 0 0;border-radius:6px;border:1px solid #eee"></a>`).join('')}</td></tr>` : ''}
</table>`;
  }).join('');
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.55;color:#222">${body}${cards}</div>`;
}
