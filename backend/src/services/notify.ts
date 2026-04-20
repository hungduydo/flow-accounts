import { log } from '../utils/logger';

interface NotifyOptions {
  to: string | string[];
  subject: string;
  html: string;
}

export async function sendEmail(opts: NotifyOptions): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL || 'noreply@flowaccounts.local';

  if (!apiKey) {
    // Dev mode: just log
    const toList = Array.isArray(opts.to) ? opts.to.join(', ') : opts.to;
    log.info('[notify] DEV MODE — would send email', { to: toList, subject: opts.subject });
    log.debug('[notify] Email HTML', opts.html);
    return;
  }

  try {
    const toList = Array.isArray(opts.to) ? opts.to : [opts.to];
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: toList,
        subject: opts.subject,
        html: opts.html,
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      log.error('[notify] Resend API error', { status: res.status, body });
    } else {
      log.info('[notify] Email sent', { to: toList, subject: opts.subject });
    }
  } catch (err) {
    log.error('[notify] Failed to send email', err);
  }
}

export async function notifyPublishFailure(params: {
  postId: string;
  platform: string;
  errorMessage: string;
  toEmails: string[];
}): Promise<void> {
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
  const { postId, platform, errorMessage, toEmails } = params;

  if (toEmails.length === 0) return;

  await sendEmail({
    to: toEmails,
    subject: `Failed to publish to ${platform}`,
    html: `
      <h2>Publish Failed</h2>
      <p>Failed to publish to <strong>${platform}</strong>:</p>
      <blockquote>${errorMessage}</blockquote>
      <p>Retry at <a href="${frontendUrl}/posts/${postId}">${frontendUrl}/posts/${postId}</a></p>
    `,
  });
}
