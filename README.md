# Mooneye Mail Agent

Auto-replies to customer emails at **info@mooneye.in** using live Shopify data:
tracking ID, order status, cancellation, refund, shipping / out for delivery,
abandoned cart links, product prices, stock and product photos.

Runs on Netlify. Every 5 minutes it checks the inbox, works out what each customer
wants, looks it up in Shopify, and writes the reply.

```
Customer email → info@mooneye.in
   → AI reads it (what do they want? which order/product?)
   → Shopify lookup (only orders that belong to the sender's email)
   → reply saved to Drafts (draft mode) or sent (auto mode)
   → complaints / unclear emails → starred + forwarded to your team
```

---

## Setup (about 30 minutes)

### 1. Create the Shopify app (Dev Dashboard)
Since January 2026 private apps are created in the Dev Dashboard, not in store admin.

1. Shopify admin of **Mooneye** → Settings → Apps → **Develop apps** → *Build apps in Dev Dashboard*.
2. Create app → name it `Mooneye Mail Agent`.
3. **Configuration → Admin API scopes**, tick:
   - `read_orders` (orders, tracking, refunds, abandoned checkouts)
   - `read_products` (prices, stock, photos)
   - `read_customers` (customer email on abandoned checkouts)
   - optional `read_all_orders` (only if customers ask about orders older than 60 days; Shopify must approve it)
4. Release a version, then **Install** it on the Mooneye store.
5. Copy the **Client ID** and **Client secret** from the app's Settings.
6. Note your store handle: the part before `.myshopify.com` (e.g. `mooneye-in`).

### 2. Get the email login details for info@mooneye.in

| Provider | IMAP_HOST | SMTP_HOST | Password to use |
|---|---|---|---|
| Google Workspace (Gmail) | `imap.gmail.com` | `smtp.gmail.com` | App password (Google Account → Security → 2-Step Verification → App passwords) |
| Zoho Mail (India account) | `imap.zoho.in` | `smtp.zoho.in` | App-specific password (enable IMAP in Zoho settings) |
| Hostinger | `imap.hostinger.com` | `smtp.hostinger.com` | Mailbox password |
| GoDaddy / Microsoft 365 | `outlook.office365.com` | `smtp.office365.com` (port 587, `SMTP_SECURE=false`) | Needs IMAP/SMTP AUTH enabled by admin |

Ports: IMAP 993, SMTP 465 unless the table says otherwise.

### 3. Get an AI key
console.anthropic.com → API keys → create key.

### 4. Deploy on Netlify
1. Put this folder in a GitHub repo (or drag-and-drop deploy won't run functions — use Git).
2. Netlify → Add new site → Import from Git → pick the repo. Build settings come from `netlify.toml`.
3. Site configuration → **Environment variables**, add:

| Variable | Example | Notes |
|---|---|---|
| `SHOPIFY_SHOP` | `mooneye-in` | store handle |
| `SHOPIFY_CLIENT_ID` | from step 1 | |
| `SHOPIFY_CLIENT_SECRET` | from step 1 | keep secret |
| `ANTHROPIC_API_KEY` | `sk-ant-…` | keep secret |
| `IMAP_HOST` | `imap.gmail.com` | |
| `SMTP_HOST` | `smtp.gmail.com` | needed to send + forward |
| `MAIL_USER` | `info@mooneye.in` | |
| `MAIL_PASSWORD` | app password | keep secret |
| `SUPPORT_EMAIL` | `info@mooneye.in` | the From address |
| `ESCALATE_TO` | `team@…` | where complaints get forwarded (optional) |
| `ADMIN_KEY` | any long random text | protects the test page |
| `REPLY_MODE` | `draft` | switch to `auto` later |
| `BRAND_NAME` | `Mooneye` | |
| `STORE_URL` | `https://mooneye.in` | |
| `EMAIL_SIGNATURE` | `Warm regards,\nTeam Mooneye` | optional |

Optional: `MAX_EMAILS_PER_RUN` (default 3), `LOOKBACK_DAYS` (default 2), `AI_MODEL`,
`IMAP_DRAFTS` / `IMAP_SENT` (folder names, auto-detected normally), `IMAP_PORT`, `SMTP_PORT`, `SMTP_SECURE`.

4. Trigger a redeploy so the variables take effect.

### 5. Test, then go live
1. Open your Netlify site URL → test page. Enter the admin key and a customer email address
   that has a real order. Try: "where is my order", "price of <product>", "send more photos".
   Nothing is sent from this page.
2. With `REPLY_MODE=draft`, real replies appear in the **Drafts** folder of info@mooneye.in.
   Check them for a week or two, send the good ones yourself.
3. When you trust it, set `REPLY_MODE=auto` and redeploy. Replies then go out automatically.

Logs: Netlify → Logs → Functions → `poll-inbox` (shows every email handled and what was done).

---

## Product questions — answered automatically

Any product question gets an instant reply with live Shopify data and a product card
(photo, name, price, MRP + % off, stock, "View product" button, extra photos):

| Customer writes | What the agent does |
|---|---|
| "Price of the moon ring?" / "Is it real silver?" / "What size options?" | Finds the product → price, MRP/discount, material and details from the description, sizes (sold-out ones marked), stock, link |
| Pastes a product link | Looks up that exact product |
| "Send more photos" | Up to 4 photos of the product in the reply |
| "Rings under ₹2000" / "Gift for my wife" | Up to 3–4 matching products within the budget, each with photo, price and link |
| "Do you have COD?" / "Return policy?" / "Delivery time?" / "Ring size?" | Answers from `lib/faq.mjs` + your Shopify refund/shipping policies |

**Before going live, edit `lib/faq.mjs`** — it holds shipping times, COD, returns, sizing,
care and contact details. Every line marked `[CONFIRM]` is a placeholder to replace with your
real policy. The agent never answers beyond what's in this file, Shopify policies and product data;
anything else gets "our team will confirm shortly".

**Sending:** product and store-question replies go out immediately even while `REPLY_MODE=draft`,
because they only use public product/store data. Order-related replies stay as drafts until you
switch `REPLY_MODE=auto`. To draft everything, set `AUTO_SEND_INTENTS` to an empty value; the default is
`product_info,product_images,product_recommendation,store_question`.

Product descriptions are the agent's source for materials, purity, stone and weight details —
the better your Shopify descriptions, the better the answers.

## What it does and doesn't do

**Answers automatically:** tracking number + link, order status, out for delivery / delivered,
refund status, cancellation status, abandoned cart (resume-checkout link), product price,
sizes, stock, product links and photos.

**Never does:** cancel or refund orders, change addresses, or share any order that wasn't
placed with the sender's email address. Cancellation requests get "the team will confirm"
and are left for you.

**Sends to a person (starred in inbox + forwarded to `ESCALATE_TO`):** complaints, damaged or
wrong items, chargeback/legal threats, wholesale enquiries, anything the store data can't answer.

**Ignores:** no-reply senders, newsletters, auto-replies, Shopify/Google/Facebook notifications,
and anything from @mooneye.in itself (prevents reply loops). Every reply carries
`Auto-Submitted: auto-replied` so other auto-responders don't answer back.

**Order status emails** (confirmed, shipped, out for delivery, delivered, cancelled, refunded,
abandoned cart) are sent by Part 2 below, which replaces Shopify's own notifications.

---

# Part 2 — Order event emails, Firebase log, team push, tracking page

Every Shopify order event is saved in Firebase, emailed to the customer in Mooneye's
style, pushed to the team's phones/PCs, and shown on the dashboard and tracking page.

| Shopify event | Customer email | Team push | Saved in Firebase |
|---|---|---|---|
| New order | "Order confirmed" with items + total | ✅ | ✅ |
| Fulfillment created | "On its way" with courier + tracking ID | ✅ | ✅ |
| Courier: in transit / picked up | — | ✅ | ✅ |
| Courier: out for delivery | "Arriving today" | ✅ | ✅ |
| Courier: delivery attempted | "We tried to deliver" | ✅ | ✅ |
| Courier: delivered | "Delivered" + review nudge | ✅ | ✅ |
| Courier: failure | — (team handles it) | ✅ | ✅ |
| Order cancelled | "Order cancelled" | ✅ | ✅ |
| Refund (with money) | "Refund of ₹X processed" — one per refund | ✅ | ✅ |
| Checkout left 1–24 h (hourly check) | "You left something behind" + resume link | ✅ | ✅ |
| Customer email answered / escalated (Part 1) | — | escalations only | ✅ |

Shopify retries and repeated courier updates never cause a second email: every event and
every customer email is recorded once in Firebase before anything is sent.

**Pages**
- `/dashboard.html` — team live feed (refreshes every 15 s), today's counts, filters,
  "Enable notifications" button for push on each team phone/PC. Login = `ADMIN_KEY`.
- `/track.html` — customers enter order number + checkout email and see status, tracking
  and the event timeline. Wrong email = "not found", so nobody can look up other orders.
  Also works for orders placed before this app existed (reads live from Shopify).
- Link it from the store: add a menu link "Track order" → `https://<your-site>.netlify.app/track.html`.

## Setup for Part 2

### A. Firebase (new project)
1. console.firebase.google.com → **Add project** → e.g. `mooneye-events` (Analytics not needed).
2. **Build → Firestore Database → Create database** (production mode, region `asia-south1` Mumbai).
   Then **Rules** tab → paste `firestore.rules` from this folder → Publish.
3. **Project settings → Service accounts → Generate new private key** (downloads a JSON file).
   From it, copy into Netlify env vars:
   - `FIREBASE_PROJECT_ID` = `project_id`
   - `FIREBASE_CLIENT_EMAIL` = `client_email`
   - `FIREBASE_PRIVATE_KEY` = `private_key` (paste as-is, including `-----BEGIN PRIVATE KEY-----`)
4. **Project settings → General → Your apps → Web app (</>)** → register. Copy the config values into
   `public/firebase-web-config.js`.
5. **Project settings → Cloud Messaging → Web Push certificates → Generate key pair** → copy the key into
   `FIREBASE_VAPID_KEY` in `public/firebase-web-config.js`.

Netlify excludes only `public/firebase-web-config.js` from build secret scanning because Firebase
Messaging needs its web API key in the browser. Keep this file limited to public web settings and
the public VAPID key; never put service-account credentials in it.

### B. Shopify app — extra access
In the Dev Dashboard app from Part 1:
- Add scope `read_fulfillments` (in addition to `read_orders`, `read_products`, `read_customers`).
- **API access → Protected customer data**: request access to customer **name** and **email**
  (needed for order webhooks to include them). For your own store this is a short form.
- Release a new version and update the installation.

### C. Netlify — extra variables

| Variable | Value |
|---|---|
| `FIREBASE_PROJECT_ID` / `FIREBASE_CLIENT_EMAIL` / `FIREBASE_PRIVATE_KEY` | from step A3 |
| `EVENT_EMAIL_MODE` | `test` first → then `live` (`off` = log only) |
| `EVENT_TEST_EMAIL` | your own address; in `test` mode every customer email goes here instead |
| `SITE_URL` | your Netlify URL, e.g. `https://mooneye-events.netlify.app` (Netlify sets `URL` automatically too) |

`SMTP_HOST` from Part 1 is required — event emails are sent from info@mooneye.in through it.

Netlify functions have a 4 KB limit for all environment variables together. The Firebase key is
~1.7 KB, so keep the other values short (the Firebase web config lives in a file for this reason).

### D. Connect Shopify to the site (once)
After deploying, run this once (replace the URL and key):
```
curl -X POST https://<your-site>.netlify.app/.netlify/functions/register-webhooks -H "x-admin-key: <ADMIN_KEY>"
```
It registers 5 webhooks: new order, cancelled, refund, fulfillment created, courier status updates.
Running it again is safe (it skips ones that exist).

### E. Go live without double emails
1. Keep `EVENT_EMAIL_MODE=test` for a few days; check the emails arriving at `EVENT_TEST_EMAIL`
   and the events on `/dashboard.html`.
2. Switch to `EVENT_EMAIL_MODE=live` and redeploy.
3. **The same day**, in Shopify → Settings → Notifications → Customer notifications, turn off:
   Order confirmation, Shipping confirmation, Shipping update, Out for delivery, Delivered,
   Order canceled, Refund. Also pause the abandoned-checkout automation in Marketing.
   Otherwise customers get two emails per event.
4. Courier updates (out for delivery / delivered) only arrive if your courier or shipping app
   (Shiprocket, Delhivery, etc.) sends status updates to Shopify. If they don't, the app still sends
   "shipped" and every other event — check the dashboard after the first few deliveries.

## Limits
- Netlify scheduled functions have a 30-second time limit, so it handles up to 3 emails per run
  (every 5 minutes ≈ 36 emails/hour). Raise `MAX_EMAILS_PER_RUN` carefully.
- Handled emails are tagged `$AutoReplied` in the mailbox. If your provider doesn't support custom
  tags, it uses read/unread instead — then don't open new emails before the app has processed them.
- Customers asking about orders older than 60 days need the `read_all_orders` scope.

## Files
- `netlify/functions/poll-inbox.mjs` — scheduled inbox check (every 5 min)
- `netlify/functions/test-reply.mjs` — test endpoint used by the test page
- `lib/pipeline.mjs` — decides reply / escalate / ignore
- `lib/shopify.mjs` — Shopify lookups (orders, products, abandoned carts)
- `lib/ai.mjs` — AI classification and reply writing
- `lib/mail.mjs` — reading the inbox, saving drafts, sending
- `netlify/functions/shopify-webhook.mjs` — receives Shopify order events (signature-checked)
- `netlify/functions/abandoned-carts.mjs` — hourly abandoned-checkout reminders
- `netlify/functions/register-webhooks.mjs` — one-time webhook setup
- `netlify/functions/events-feed.mjs` — dashboard data + push device registration
- `netlify/functions/track-order.mjs` — customer tracking lookup
- `lib/events.mjs` — event rules, email-once logic, push
- `lib/event-emails.mjs` — the customer email designs
- `lib/firebase.mjs` — Firestore + Cloud Messaging (REST, service account)
- `public/dashboard.html`, `public/track.html`, `public/firebase-messaging-sw.js`, `public/firebase-web-config.js`
- `firestore.rules` — blocks all direct browser access to the database
- `tests/` — offline tests (`npm test`)
