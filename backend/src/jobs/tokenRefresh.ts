import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import prisma from '../utils/db';
import { decrypt, encrypt } from '../utils/encryption';
import { google } from 'googleapis';

const REFRESH_QUEUE = 'token-refresh';
const FIVE_MINUTES_MS = 5 * 60 * 1000;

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

  worker.on('failed', (job, err) => {
    console.error(`Token refresh job failed:`, err);
  });

  console.log('Token refresh job started (every 30 minutes)');
}

async function refreshExpiringTokens() {
  const soon = new Date(Date.now() + FIVE_MINUTES_MS);

  // Find accounts whose access token expires within 5 minutes
  const expiring = await prisma.socialAccount.findMany({
    where: {
      tokenExpiresAt: { lte: soon },
      encryptedRefreshToken: { not: null },
    },
  });

  for (const account of expiring) {
    try {
      if (account.platform === 'YOUTUBE') {
        await refreshYouTubeToken(account.id, account.encryptedRefreshToken!);
      }
      // Facebook long-lived tokens don't use refresh tokens the same way
      // They need to be re-exchanged using the existing long-lived token
      // This is handled by the FB SDK or manual re-auth flow
    } catch (err) {
      console.error(`Failed to refresh token for account ${account.id}:`, err);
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
}
