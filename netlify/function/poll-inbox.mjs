// Runs automatically every 5 minutes on Netlify (Scheduled Function).
// Reads new emails at info@mooneye.in, answers them from live Shopify data.
import { config as settings, missingSettings } from '../../lib/config.mjs';
import { imapClient, fetchNew, markDone, deliverReply, forwardToTeam } from '../../lib/mail.mjs';
import { handleEmail } from '../../lib/pipeline.mjs';
import { useLongAIBudget } from '../../lib/ai.mjs';
import { recordEvent } from '../../lib/events.mjs';
import { firebaseReady } from '../../lib/firebase.mjs';
import crypto from 'node:crypto';

export default async () => {
  useLongAIBudget();
  const missing = missingSettings();
  if (missing.length) {
    console.error('Missing environment variables:', missing.join(', '));
    return new Response(JSON.stringify({ ok: false, missing }), { status: 500 });
  }

  const client = imapClient();
  const log = [];
  const started = Date.now();
  await client.connect();
  try {
    const { emails, canKeyword } = await fetchNew(client, settings.maxPerRun);
    for (const email of emails) {
      if (Date.now() - started > 8_000) break; // stay inside Netlify's 30-second limit; the rest wait for the next run
      try {
        const r = await handleEmail(email);
        let outcome = r.reason || '';
        if (r.action === 'reply') {
          const intents = r.classification?.intents || [];
          const forceSend = intents.length > 0 && intents.every((i) => settings.autoSendIntents.includes(i));
          outcome = await deliverReply(client, email, r.text, r.html, { forceSend });
        }
        if (r.action === 'escalate') outcome = await forwardToTeam(email, r);
        await markDone(client, email.uid, { escalated: r.action === 'escalate', canKeyword });
        if (r.action !== 'ignore' && firebaseReady()) {
          const id = 'email_' + crypto.createHash('sha1').update(email.messageId || `${email.uid}${email.subject}`).digest('hex').slice(0, 24);
          await recordEvent(id, {
            source: 'email', type: r.action === 'reply' ? 'email_answered' : 'email_escalated',
            title: r.action === 'reply' ? `Customer email answered (${outcome})` : 'Customer email needs a person',
            email: email.fromAddress, customerName: email.fromName, detail: email.subject,
            orderName: r.facts?.orders?.[0]?.order || null,
          }, { notifyCustomer: false, notifyTeam: r.action === 'escalate' }).catch((e) => console.error('firebase log', e.message));
        }
        log.push({ from: email.fromAddress, subject: email.subject, action: r.action, outcome, intents: r.classification?.intents });
      } catch (err) {
        // Leave the email unmarked so it is retried next run.
        log.push({ from: email.fromAddress, subject: email.subject, action: 'error', outcome: err.message });
      }
    }
  } finally {
    await client.logout().catch(() => {});
  }
  console.log(JSON.stringify({ mode: settings.mode, handled: log }));
  return new Response(JSON.stringify({ ok: true, mode: settings.mode, handled: log }), { headers: { 'content-type': 'application/json' } });
};

export const config = { schedule: '*/5 * * * *' };
