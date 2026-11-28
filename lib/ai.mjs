import { config } from './config.mjs';

async function claude(system, user, maxTokens = 1200) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': config.ai.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({ model: config.ai.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`AI error: ${JSON.stringify(json)}`);
  return json.content.map((c) => c.text || '').join('').trim();
}

export const INTENTS = [
  'track_order', 'order_status', 'cancel_request', 'refund', 'shipping_info',   // about their order
  'product_info',            // price, details, material, stones, size, stock, discount of a specific product
  'product_images',          // more photos / videos of a product
  'product_recommendation',  // "show me rings under 2000", "gift for my wife", "similar to this"
  'store_question',          // shipping time, COD, payment, returns policy, sizing guide, care, gifting
  'abandoned_cart', 'other',
];

export async function classify(email) {
  const system = `You sort customer emails for ${config.brand}, an online jewellery store (${config.storeUrl}).
Return ONLY a JSON object, no other text:
{"intents": [one or more of ${INTENTS.map((i) => `"${i}"`).join(', ')}],
 "order_numbers": [order numbers mentioned, e.g. "#1234", else []],
 "product_query": "2-5 search words for the product(s) they mean, e.g. 'moon pendant silver', else empty",
 "min_price": number or null, "max_price": number or null,
 "escalate": true/false,
 "escalate_reason": "why, else empty",
 "language": "language the customer wrote in (e.g. English, Hindi, Hinglish)"}
Notes:
- Product questions of any kind (price, material, purity, stone, weight, size, colour, availability, offers, photos) → product_info and/or product_images.
- "Under ₹2000", "budget 3k", "gift ideas", "something like this" → product_recommendation with prices filled in.
- Policies, delivery time, COD, payment, returns, exchange, size guide, care → store_question.
Set escalate=true for: complaints, damaged/wrong item, legal or chargeback threats, abuse, wholesale/bulk/corporate deals,
custom design requests, address changes or cancelling an order that has already shipped.
Spam, newsletters and automated notifications: intents ["other"], escalate=false, and add "ignore": true.`;
  const text = await claude(system, `From: ${email.from}\nSubject: ${email.subject}\n\n${email.text.slice(0, 4000)}`, 400);
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`Could not read AI classification: ${text}`);
  const r = JSON.parse(m[0]);
  r.intents = (r.intents || []).filter((i) => INTENTS.includes(i));
  if (!r.intents.length) r.intents = ['other'];
  return r;
}

export async function writeReply(email, facts) {
  const system = `You are the customer care team of ${config.brand} (${config.storeUrl}), an Indian jewellery brand.
Write the email reply to the customer.
Rules:
- Use ONLY the facts in DATA (orders, products, storeFaq, policies). Never invent prices, discounts, stock, materials, sizes,
  delivery times, tracking numbers or policies. If something they asked isn't in DATA, say the team will confirm it shortly.
- Products: give the name, price (and MRP / % off if given), what it's made of and key details from "details",
  available sizes/options, whether it's in stock, and the product link. Answer exactly what they asked first.
- Recommendations: suggest up to 3 products from DATA with price and link, one line each on why it fits.
- If DATA has no matching product, say so kindly and share ${config.storeUrl}/collections/all.
- If DATA has no matching order, say you couldn't find an order under this email and ask for the order number and the
  email used at checkout. Never reveal anything about orders not in DATA.
- Cancel/change requests: say the team has received it and will confirm shortly; don't promise it's done.
- Product photos are added automatically under your text — just say "photos below" when DATA has product images.
- Reply in the customer's language (${facts.language || 'English'}); if they wrote Hinglish, reply in simple English.
  Warm, clear, short (under 220 words). Plain text, no markdown symbols, no subject line.
- Start with "Hi <first name>," if known, else "Hi,". End with exactly:
${config.signature}`;
  const user = `CUSTOMER EMAIL\nFrom: ${email.from}\nSubject: ${email.subject}\n\n${email.text.slice(0, 4000)}\n\nDATA (from the store, JSON):\n${JSON.stringify(facts, null, 2)}`;
  return claude(system, user, 1100);
}
