import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import prisma from '../utils/db';
import { decrypt, encrypt } from '../utils/encryption';
import { google } from 'googleapis';
import { log } from '../utils/logger';

const REFRESH_QUEUE = 'token-refresh';
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

let connection: IORedis | null = null;

function getRedis(): IORedis {
  if (!connection) {
    connection = new IORedis(process.env.REDIS_URL || 'redis://localhost:6379', {
      maxRetriesPerRequest: null,
    });
  }
  return connection;
}

export function startTokenRefreshJob() {
  const redis = getRedis();
  const queue = new Queue(REFRESH_QUEUE, { connection: redis });

  // Schedule the check every 30 minutes
  queue.add('check-tokens', {}, {
    repeat: { every: 30 * 60 * 1000 },
    jobId: 'token-refresh-recurring',
  });

  const worker = new Worker(REFRESH_QUEUE, async () => {
    await refreshExpiringTokens();
  }, { connection: redis });

  worker.on('failed', (_job, err) => {
    log.error('Token refresh job failed', err);
  });

  log.info('Token refresh job started (every 30 minutes)');
}

async function refreshExpiringTokens() {
  const soon = new Date(Date.now() + TWO_HOURS_MS);
  const fbSoon = new Date(Date.now() + SEVEN_DAYS_MS);

  // Find accounts that need refresh, segmented by platform rules
  const expiring = await prisma.socialAccount.findMany({
    where: {
      deletedAt: null,
      OR: [
        // YouTube: use refresh token to get new access token
        {
          platform: 'YOUTUBE',
          tokenExpiresAt: { lte: soon },
          encryptedRefreshToken: { not: null },
        },
        // Facebook / Instagram: long-lived tokens can be re-exchanged using the existing token
        {
          platform: { in: ['FACEBOOK', 'INSTAGRAM'] },
          tokenExpiresAt: { lte: fbSoon },
        },
      ],
    },
  });

  for (const account of expiring) {
    try {
      if (account.platform === 'YOUTUBE') {
        await refreshYouTubeToken(account.id, account.encryptedRefreshToken!);
      } else if (account.platform === 'FACEBOOK' || account.platform === 'INSTAGRAM') {
        await refreshFacebookToken(account.id, account.encryptedAccessToken);
      }
    } catch (err) {
      log.error(`Failed to refresh token for account ${account.id}`, err);
      // Mark token as expired so UI shows "needs reconnect"
      await prisma.socialAccount.update({
        where: { id: account.id },
        data: { tokenExpiresAt: new Date(0) },
      });
    }
  }
}

async function refreshYouTubeToken(accountId: string, encryptedRefreshToken: string) {
  const refreshToken = decrypt(encryptedRefreshToken);

  const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET
  );
  oauth2Client.setCredentials({ refresh_token: refreshToken });

  const { credentials } = await oauth2Client.refreshAccessToken();

  await prisma.socialAccount.update({
    where: { id: accountId },
    data: {
      encryptedAccessToken: encrypt(credentials.access_token!),
      tokenExpiresAt: credentials.expiry_date
        ? new Date(credentials.expiry_date)
        : new Date(Date.now() + 3600 * 1000),
    },
  });

  log.info(`[tokenRefresh] Refreshed YouTube token for account ${accountId}`);
}

async function refreshFacebookToken(accountId: string, encryptedAccessToken: string) {
  const currentToken = decrypt(encryptedAccessToken);

  const appId = process.env.FACEBOOK_APP_ID;
  const appSecret = process.env.FACEBOOK_APP_SECRET;

  if (!appId || !appSecret) {
    throw new Error('FACEBOOK_APP_ID and FACEBOOK_APP_SECRET must be set');
  }

  const url = new URL('https://graph.facebook.com/v25.0/oauth/access_token');
  url.searchParams.set('grant_type', 'fb_exchange_token');
  url.searchParams.set('client_id', appId);
  url.searchParams.set('client_secret', appSecret);
  url.searchParams.set('fb_exchange_token', currentToken);

  const res = await fetch(url.toString());
  const raw = await res.text();

  if (!res.ok) {
    throw new Error(`Facebook token exchange failed (${res.status}): ${raw}`);
  }

  const data = JSON.parse(raw) as { access_token: string; expires_in?: number };

  await prisma.socialAccount.update({
    where: { id: accountId },
    data: {
      encryptedAccessToken: encrypt(data.access_token),
      tokenExpiresAt: new Date(Date.now() + (data.expires_in ?? 60 * 24 * 3600) * 1000),
    },
  });

  log.info(`[tokenRefresh] Refreshed Facebook/Instagram token for account ${accountId}`);
}
