// POST /.netlify/functions/test-reply  — shows the reply the app WOULD send. Sends nothing.
// Body: { "from": "customer@email.com", "name": "Priya", "subject": "...", "text": "..." }
// Header: x-admin-key: <ADMIN_KEY>
import { config as settings } from '../../lib/config.mjs';
import { handleEmail } from '../../lib/pipeline.mjs';

export default async (req) => {
  if (!settings.adminKey || req.headers.get('x-admin-key') !== settings.adminKey) {
    return new Response(JSON.stringify({ error: 'Wrong or missing admin key' }), { status: 401 });
  }
  if (req.method !== 'POST') return new Response('POST only', { status: 405 });
  const b = await req.json();
  const email = {
    from: `${b.name || ''} <${b.from}>`, fromAddress: b.from, fromName: b.name || '',
    subject: b.subject || '(no subject)', text: b.text || '', headers: {},
  };
  try {
    const r = await handleEmail(email);
    return new Response(JSON.stringify(r, null, 2), { headers: { 'content-type': 'application/json' } });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), { status: 500 });
  }
};
