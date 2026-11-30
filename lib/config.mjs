// All settings come from Netlify environment variables (Site settings → Environment variables).
const env = (k, d) => (process.env[k] ?? d);

export const config = {
  brand: env('BRAND_NAME', 'Mooneye'),
  storeUrl: env('STORE_URL', 'https://mooneye.in'),
  supportEmail: env('SUPPORT_EMAIL', 'info@mooneye.in'),
  signature: env('EMAIL_SIGNATURE', 'Warm regards,\nTeam Mooneye\nhttps://mooneye.in'),

  // "draft" = replies are saved in the Drafts folder for you to check and send.
  // "auto"  = replies are sent straight away.
  mode: env('REPLY_MODE', 'draft'),
  // Questions answered only from product/store data are low-risk, so these are sent straight away
  // even in draft mode. Set AUTO_SEND_INTENTS to an empty value to draft everything.
  autoSendIntents: env('AUTO_SEND_INTENTS', 'product_info,product_images,product_recommendation,store_question')
    .split(',').map((x) => x.trim()).filter(Boolean),
  maxPerRun: Number(env('MAX_EMAILS_PER_RUN', '3')),
  lookbackDays: Number(env('LOOKBACK_DAYS', '2')),
  escalateTo: env('ESCALATE_TO', ''), // where complaints / unclear emails are forwarded

  shopify: {
    shop: env('SHOPIFY_SHOP', ''), // e.g. "mooneye-in" (the part before .myshopify.com)
    clientId: env('SHOPIFY_CLIENT_ID', ''),
    clientSecret: env('SHOPIFY_CLIENT_SECRET', ''),
    apiVersion: env('SHOPIFY_API_VERSION', '2026-10'),
  },

  ai: {
    apiKey: env('ANTHROPIC_API_KEY', ''),
    model: env('AI_MODEL', 'claude-sonnet-5-5'),
  },

  imap: {
    host: env('IMAP_HOST', ''),
    port: Number(env('IMAP_PORT', '993')),
    secure: env('IMAP_SECURE', 'true') !== 'false',
    user: env('MAIL_USER', ''),
    pass: env('MAIL_PASSWORD', ''),
    inbox: env('IMAP_INBOX', 'INBOX'),
    draftsFolder: env('IMAP_DRAFTS', ''), // auto-detected if empty
    sentFolder: env('IMAP_SENT', ''),     // auto-detected if empty
  },

  smtp: {
    host: env('SMTP_HOST', ''),
    port: Number(env('SMTP_PORT', '465')),
    secure: env('SMTP_SECURE', 'true') !== 'false',
  },

  adminKey: env('ADMIN_KEY', ''), // protects the test page
};

export function missingSettings() {
  const need = {
    SHOPIFY_SHOP: config.shopify.shop,
    SHOPIFY_CLIENT_ID: config.shopify.clientId,
    SHOPIFY_CLIENT_SECRET: config.shopify.clientSecret,
    'GEMINI_API_KEY or ANTHROPIC_API_KEY': process.env.GEMINI_API_KEY || config.ai.apiKey,
    IMAP_HOST: config.imap.host,
    MAIL_USER: config.imap.user,
    MAIL_PASSWORD: config.imap.pass,
  };
  if (config.mode === 'auto' || config.autoSendIntents.length) need.SMTP_HOST = config.smtp.host;
  return Object.entries(need).filter(([, v]) => !v).map(([k]) => k);
}
