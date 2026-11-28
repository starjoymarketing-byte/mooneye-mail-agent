// Team dashboard data. GET → latest events. POST {token} → register this browser for push.
import crypto from 'node:crypto';
import { query, createDoc } from '../../lib/firebase.mjs';

export default async (req) => {
  if (!process.env.ADMIN_KEY || req.headers.get('x-admin-key') !== process.env.ADMIN_KEY) {
    return new Response(JSON.stringify({ error: 'Wrong admin key' }), { status: 401 });
  }
  if (req.method === 'POST') {
    const { token, device } = await req.json();
    if (!token) return new Response(JSON.stringify({ error: 'token missing' }), { status: 400 });
    const id = crypto.createHash('sha256').update(token).digest('hex').slice(0, 40);
    await createDoc('pushTokens', id, { token, device: device || '', createdAt: new Date().toISOString() });
    return new Response(JSON.stringify({ ok: true }));
  }
  const events = await query('events', { limit: 100 });
  return new Response(JSON.stringify({ events }), { headers: { 'content-type': 'application/json' } });
};
