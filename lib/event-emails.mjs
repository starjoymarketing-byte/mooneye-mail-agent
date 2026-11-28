// Branded customer emails, one per order event.
import { config } from './config.mjs';

const siteUrl = () => (process.env.SITE_URL || process.env.URL || config.storeUrl).replace(/\/$/, '');
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function layout({ heading, intro, rows = [], button, note }) {
  const brand = esc(config.brand);
  const rowsHtml = rows.filter(([, v]) => v).map(([k, v]) =>
    `<tr><td style="padding:6px 0;color:#777;width:140px">${esc(k)}</td><td style="padding:6px 0;color:#222">${v}</td></tr>`).join('');
  return `<!DOCTYPE html><html><body style="margin:0;background:#f6f3ef;font-family:Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f6f3ef;padding:24px 0"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:10px;overflow:hidden;max-width:560px">
<tr><td style="background:#2b2b2b;color:#fff;padding:18px 28px;font-size:20px;letter-spacing:2px">${brand.toUpperCase()}</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 12px;font-size:22px;color:#222">${esc(heading)}</h1>
<p style="margin:0 0 18px;font-size:15px;line-height:1.55;color:#444">${intro}</p>
${rowsHtml ? `<table width="100%" style="font-size:14px;border-top:1px solid #eee;border-bottom:1px solid #eee;margin-bottom:20px">${rowsHtml}</table>` : ''}
${button ? `<a href="${esc(button.url)}" style="display:inline-block;background:#7a5c3e;color:#fff;text-decoration:none;padding:12px 22px;border-radius:6px;font-size:15px">${esc(button.label)}</a>` : ''}
${note ? `<p style="margin:20px 0 0;font-size:13px;color:#777;line-height:1.5">${note}</p>` : ''}
</td></tr>
<tr><td style="padding:18px 28px;background:#faf8f5;font-size:12px;color:#888;line-height:1.5">
Questions? Just reply to this email or write to <a href="mailto:${esc(config.supportEmail)}" style="color:#7a5c3e">${esc(config.supportEmail)}</a>.<br>
<a href="${esc(config.storeUrl)}" style="color:#7a5c3e">${esc(config.storeUrl.replace(/^https?:\/\//, ''))}</a>
</td></tr></table></td></tr></table></body></html>`;
}

const items = (list = []) => list.map(esc).join('<br>');
const trackLink = (e) => `${siteUrl()}/track.html?order=${encodeURIComponent(e.orderName || '')}`;
const hi = (e) => `Hi ${esc(e.customerName || 'there')},`;

// Returns { subject, html, text } or null when this event type has no customer email.
export function emailFor(e) {
  const T = {
    order_confirmed: () => ({
      subject: `Order ${e.orderName} confirmed — thank you!`,
      heading: 'Thank you for your order 💛',
      intro: `${hi(e)} we've received your order and our team is getting it ready with care. We'll email you again as soon as it ships.`,
      rows: [['Order', esc(e.orderName)], ['Items', items(e.items)], ['Total', esc(e.total)]],
      button: { label: 'View your order', url: e.orderStatusUrl || trackLink(e) },
    }),
    shipped: () => ({
      subject: `Your order ${e.orderName} is on its way 🚚`,
      heading: 'Your order has shipped',
      intro: `${hi(e)} good news — your jewellery is on its way to you.`,
      rows: [['Order', esc(e.orderName)], ['Courier', esc(e.tracking?.company)], ['Tracking ID', esc(e.tracking?.number)], ['Items', items(e.items)]],
      button: { label: 'Track your package', url: e.tracking?.url || trackLink(e) },
    }),
    out_for_delivery: () => ({
      subject: `Arriving today: order ${e.orderName}`,
      heading: 'Out for delivery today 📦',
      intro: `${hi(e)} your package is out for delivery and should reach you today. Please keep your phone handy for the delivery partner.`,
      rows: [['Order', esc(e.orderName)], ['Courier', esc(e.tracking?.company)], ['Tracking ID', esc(e.tracking?.number)]],
      button: { label: 'Track live', url: e.tracking?.url || trackLink(e) },
    }),
    delivery_attempted: () => ({
      subject: `We tried to deliver order ${e.orderName}`,
      heading: 'Delivery attempted',
      intro: `${hi(e)} the courier tried to deliver your package but couldn't complete it. They will usually try again on the next working day. If you'd like to change anything, just reply to this email.`,
      rows: [['Order', esc(e.orderName)], ['Courier', esc(e.tracking?.company)], ['Tracking ID', esc(e.tracking?.number)]],
      button: { label: 'Track your package', url: e.tracking?.url || trackLink(e) },
    }),
    delivered: () => ({
      subject: `Delivered: order ${e.orderName} ✨`,
      heading: 'Your order has been delivered',
      intro: `${hi(e)} your order has been delivered. We hope you love it! If anything isn't perfect, reply to this email and we'll make it right.`,
      rows: [['Order', esc(e.orderName)], ['Items', items(e.items)]],
      button: { label: `Shop more at ${config.brand}`, url: config.storeUrl },
      note: 'Loved your piece? A photo or a quick review means the world to our small team.',
    }),
    cancelled: () => ({
      subject: `Order ${e.orderName} has been cancelled`,
      heading: 'Your order was cancelled',
      intro: `${hi(e)} your order ${esc(e.orderName)} has been cancelled${e.detail ? ` (${esc(e.detail)})` : ''}. If you paid online, any refund will be processed to your original payment method and you'll get a separate email when it's done.`,
      rows: [['Order', esc(e.orderName)], ['Items', items(e.items)]],
      note: "Didn't ask for this? Reply to this email and we'll sort it out right away.",
    }),
    refunded: () => ({
      subject: `Refund of ${e.amount} processed for order ${e.orderName}`,
      heading: 'Your refund is on its way',
      intro: `${hi(e)} we've processed a refund of <b>${esc(e.amount)}</b> for order ${esc(e.orderName)}. It usually shows in your account within 5–7 working days, depending on your bank.`,
      rows: [['Order', esc(e.orderName)], ['Refund amount', esc(e.amount)]],
    }),
    abandoned_cart: () => ({
      subject: 'You left something beautiful behind',
      heading: 'Still thinking it over?',
      intro: `${hi(e)} your cart is saved. Complete your order whenever you're ready — and reply here if you have any questions about sizing or materials.`,
      rows: [['In your cart', items(e.items)], ['Total', esc(e.total)]],
      button: { label: 'Complete your order', url: e.checkoutUrl },
    }),
  };
  const make = T[e.type];
  if (!make) return null;
  const m = make();
  const text = `${m.heading}\n\n${m.intro.replace(/<[^>]+>/g, '')}\n\n${(m.rows || []).filter(([, v]) => v).map(([k, v]) => `${k}: ${String(v).replace(/<br>/g, ', ').replace(/<[^>]+>/g, '')}`).join('\n')}${m.button ? `\n\n${m.button.label}: ${m.button.url}` : ''}\n\n${config.signature}`;
  return { subject: m.subject, html: layout(m), text };
}
