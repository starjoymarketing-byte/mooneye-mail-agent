import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { config } from './config.mjs';

const DONE_FLAG = '$AutoReplied';   // marks emails this app has handled
const REVIEW_FLAG = '\\Flagged';    // escalated emails are starred for the team

export function imapClient() {
  const { host, port, secure, user, pass } = config.imap;
  return new ImapFlow({ host, port, secure, auth: { user, pass }, logger: false });
}

async function findFolder(client, specialUse, override) {
  if (override) return override;
  const list = await client.list();
  return list.find((f) => f.specialUse === specialUse)?.path;
}

// Returns up to `limit` recent emails that have not been handled yet.
export async function fetchNew(client, limit) {
  const lock = await client.getMailboxLock(config.imap.inbox);
  try {
    const since = new Date(Date.now() - config.lookbackDays * 864e5);
    const canKeyword = client.mailbox.permanentFlags?.has('\\*');
    const query = canKeyword ? { since, unKeyword: DONE_FLAG } : { since, seen: false };
    const uids = (await client.search(query, { uid: true })) || [];
    const out = [];
    for (const uid of uids.slice(-limit)) {
      const msg = await client.fetchOne(uid, { source: true }, { uid: true });
      const p = await simpleParser(msg.source);
      out.push({
        uid,
        messageId: p.messageId,
        references: p.references,
        subject: p.subject || '',
        from: p.from?.text || '',
        fromAddress: p.from?.value?.[0]?.address || '',
        fromName: p.from?.value?.[0]?.name || '',
        replyTo: p.replyTo?.value?.[0]?.address || null,
        text: (p.text || '').trim() || (p.html || '').replace(/<[^>]+>/g, ' '),
        headers: Object.fromEntries([...p.headers].map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])),
      });
    }
    return { emails: out, canKeyword };
  } finally {
    lock.release();
  }
}

export async function markDone(client, uid, { escalated = false, canKeyword = true } = {}) {
  const lock = await client.getMailboxLock(config.imap.inbox);
  try {
    const flags = canKeyword ? [DONE_FLAG] : ['\\Seen'];
    if (escalated) flags.push(REVIEW_FLAG);
    await client.messageFlagsAdd(uid, flags, { uid: true });
  } finally {
    lock.release();
  }
}

function buildReply(email, text, html) {
  const subject = /^re:/i.test(email.subject) ? email.subject : `Re: ${email.subject}`;
  const refs = [].concat(email.references || [], email.messageId || []).filter(Boolean);
  return {
    from: { name: config.brand, address: config.supportEmail },
    to: email.replyTo || email.fromAddress,
    subject,
    text,
    html,
    inReplyTo: email.messageId,
    references: refs.join(' '),
    headers: { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' },
  };
}

async function compose(message) {
  return new Promise((resolve, reject) =>
    new MailComposer(message).compile().build((err, buf) => (err ? reject(err) : resolve(buf))));
}

// draft mode → save to Drafts; auto mode → send by SMTP and keep a copy in Sent.
export async function deliverReply(client, email, text, html, { forceSend = false } = {}) {
  const message = buildReply(email, text, html);
  if (config.mode === 'auto' || forceSend) {
    const t = nodemailer.createTransport({
      host: config.smtp.host, port: config.smtp.port, secure: config.smtp.secure,
      auth: { user: config.imap.user, pass: config.imap.pass },
    });
    await t.sendMail(message);
    const sent = await findFolder(client, '\\Sent', config.imap.sentFolder);
    if (sent) await client.append(sent, await compose(message), ['\\Seen']);
    return 'sent';
  }
  const drafts = await findFolder(client, '\\Drafts', config.imap.draftsFolder);
  if (!drafts) throw new Error('No Drafts folder found; set IMAP_DRAFTS');
  await client.append(drafts, await compose(message), ['\\Draft']);
  return 'saved to Drafts';
}

export async function forwardToTeam(email, result) {
  if (!config.escalateTo) return 'flagged in inbox';
  const t = nodemailer.createTransport({
    host: config.smtp.host, port: config.smtp.port, secure: config.smtp.secure,
    auth: { user: config.imap.user, pass: config.imap.pass },
  });
  await t.sendMail({
    from: { name: `${config.brand} Auto-Reply`, address: config.supportEmail },
    to: config.escalateTo,
    subject: `[Needs a person] ${email.subject}`,
    text: `Reason: ${result.reason}\nFrom: ${email.from}\n\n${email.text}\n\n--- Store data found ---\n${JSON.stringify(result.facts || {}, null, 2)}`,
    headers: { 'Auto-Submitted': 'auto-generated' },
  });
  return `forwarded to ${config.escalateTo}`;
}
