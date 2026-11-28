// Firebase (Firestore + Cloud Messaging) over REST, signed with a service account.
// No heavy SDK, so Netlify functions stay small and fast.
import crypto from 'node:crypto';

const fb = () => ({
  projectId: process.env.FIREBASE_PROJECT_ID || '',
  clientEmail: process.env.FIREBASE_CLIENT_EMAIL || '',
  // Netlify stores the key with literal "\n"; turn them back into newlines.
  privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
});

export const firebaseReady = () => { const c = fb(); return Boolean(c.projectId && c.clientEmail && c.privateKey); };

let cached = { token: null, expires: 0 };
async function accessToken() {
  if (cached.token && Date.now() < cached.expires - 60_000) return cached.token;
  const { clientEmail, privateKey } = fb();
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: clientEmail, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
  })}`;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(privateKey, 'base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`Firebase auth failed: ${JSON.stringify(j)}`);
  cached = { token: j.access_token, expires: Date.now() + j.expires_in * 1000 };
  return cached.token;
}

// ---- Firestore value encoding ----
function enc(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
}
function dec(v) {
  if (!v) return null;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(dec);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)]));
  return null;
}
const docToObj = (d) => ({ id: d.name.split('/').pop(), ...Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, dec(v)])) });

const base = () => `https://firestore.googleapis.com/v1/projects/${fb().projectId}/databases/(default)/documents`;
const headers = async () => ({ Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' });

// Creates a document only if it doesn't exist yet. Returns false if it already existed (duplicate).
export async function createDoc(collection, id, data) {
  const res = await fetch(`${base()}/${collection}?documentId=${encodeURIComponent(id)}`, {
    method: 'POST', headers: await headers(),
    body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, enc(v)])) }),
  });
  if (res.status === 409) return false;
  if (!res.ok) throw new Error(`Firestore write failed: ${res.status} ${await res.text()}`);
  return true;
}

export async function updateDoc(collection, id, data) {
  const mask = Object.keys(data).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  const res = await fetch(`${base()}/${collection}/${encodeURIComponent(id)}?${mask}`, {
    method: 'PATCH', headers: await headers(),
    body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, enc(v)])) }),
  });
  if (!res.ok) throw new Error(`Firestore update failed: ${res.status} ${await res.text()}`);
}

export async function deleteDoc(collection, id) {
  await fetch(`${base()}/${collection}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: await headers() });
}

// Simple query: optional equality filter, newest first.
export async function query(collection, { where, orderBy = 'createdAt', limit = 50 } = {}) {
  const structuredQuery = {
    from: [{ collectionId: collection }],
    limit,
    ...(where ? { where: { fieldFilter: { field: { fieldPath: where[0] }, op: 'EQUAL', value: enc(where[1]) } } } : {}),
    ...(where ? {} : { orderBy: [{ field: { fieldPath: orderBy }, direction: 'DESCENDING' }] }),
  };
  const res = await fetch(`${base()}:runQuery`, { method: 'POST', headers: await headers(), body: JSON.stringify({ structuredQuery }) });
  if (!res.ok) throw new Error(`Firestore query failed: ${res.status} ${await res.text()}`);
  const rows = (await res.json()).filter((r) => r.document).map((r) => docToObj(r.document));
  // Equality queries are sorted here, so no composite index is needed in Firestore.
  return where ? rows.sort((a, b) => String(b[orderBy]).localeCompare(String(a[orderBy]))) : rows;
}

// ---- Push notifications to the team (Firebase Cloud Messaging, web push) ----
export async function pushToTeam({ title, body, link }) {
  const tokens = await query('pushTokens', { limit: 100, orderBy: 'createdAt' });
  let sent = 0;
  for (const t of tokens) {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${fb().projectId}/messages:send`, {
      method: 'POST', headers: await headers(),
      body: JSON.stringify({ message: {
        token: t.token,
        data: { title, body, link: link || '/dashboard.html' },
        webpush: { headers: { Urgency: 'high' }, fcm_options: { link: link || '/dashboard.html' } },
      } }),
    });
    if (res.ok) sent++;
    else if ([400, 404].includes(res.status)) await deleteDoc('pushTokens', t.id); // device unsubscribed
  }
  return sent;
}
