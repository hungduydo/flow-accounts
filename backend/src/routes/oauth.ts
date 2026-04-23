import { Router } from 'express';
import { log } from '../utils/logger';
import { v4 as uuidv4 } from 'uuid';
import IORedis from 'ioredis';
import { authenticate, requireRole } from '../middleware/auth';
import { getFacebookOAuthUrl, getFacebookPages, pendingPageToResult, type FacebookPendingPage } from '../services/oauthProviders/facebook';
import { getInstagramOAuthUrl, handleInstagramCallback } from '../services/oauthProviders/instagram';
import { getYouTubeOAuthUrl, handleYouTubeCallback } from '../services/oauthProviders/youtube';
import { getMockOAuthUrl, handleMockCallback } from '../services/oauthProviders/mock';
import prisma from '../utils/db';
import { logAudit } from '../services/auditLog';

const router = Router();
const OAUTH_MODE = process.env.OAUTH_MODE || 'mock';
const PENDING_TTL = 300; // 5 minutes

let redis: IORedis | null = null;
function getRedis() {
  if (!redis) redis = new IORedis(process.env.REDIS_URL || 'redis://localhost:6379', { maxRetriesPerRequest: null });
  return redis;
}

// GET /api/oauth/connect/:platform — returns redirect URL (admin only)
router.get('/connect/:platform', authenticate, requireRole('ADMIN'), (req, res) => {
  const { platform } = req.params;
  const state = Buffer.from(JSON.stringify({ userId: req.user!.id, platform })).toString('base64url');

  let url: string;
  if (OAUTH_MODE === 'mock') {
    url = getMockOAuthUrl(platform, state);
  } else if (platform === 'facebook') {
    url = getFacebookOAuthUrl(state);
  } else if (platform === 'instagram') {
    url = getInstagramOAuthUrl(state);
  } else if (platform === 'youtube') {
    url = getYouTubeOAuthUrl(state);
  } else {
    return res.status(400).json({ error: `Unsupported platform: ${platform}` });
  }

  return res.json({ url });
});

// GET /api/oauth/callback/:platform — OAuth provider redirects here
router.get('/callback/:platform', async (req, res) => {
  const { platform } = req.params;
  const { code, state, error } = req.query as Record<string, string>;
  const FRONTEND = process.env.FRONTEND_URL || 'http://localhost:5173';

  if (error) {
    log.warn(`[OAuth] Provider returned error for platform=${platform}`, { error });
    return res.redirect(`${FRONTEND}/accounts?error=${encodeURIComponent(error)}`);
  }

  log.debug(`[OAuth] Callback received`, { platform, hasCode: !!code, hasState: !!state });

  let stateData: { userId: string; platform: string };
  try {
    stateData = JSON.parse(Buffer.from(state, 'base64url').toString());
    log.debug('[OAuth] Decoded state', stateData);
  } catch {
    log.error('[OAuth] Failed to decode state param', { state });
    return res.redirect(`${FRONTEND}/accounts?error=invalid_state`);
  }

  try {
    // Facebook — show page picker
    if (OAUTH_MODE !== 'mock' && platform === 'facebook') {
      log.info(`[OAuth] Starting Facebook page fetch for user=${stateData.userId}`);
      const pages = await getFacebookPages(code);

      if (pages.length === 0) {
        log.warn('[OAuth] No Facebook pages found for user');
        return res.redirect(`${FRONTEND}/accounts?error=no_pages_found`);
      }

      log.info(`[OAuth] Got ${pages.length} pages, storing pending key`);

      // Store pending pages in Redis for 5 minutes
      const pendingKey = uuidv4();
      await getRedis().set(
        `fb_pending:${pendingKey}`,
        JSON.stringify({ pages, userId: stateData.userId }),
        'EX',
        PENDING_TTL
      );

      return res.redirect(`${FRONTEND}/accounts?fb_pending=${pendingKey}`);
    }

    // Instagram / YouTube + mock flow — save directly
    let result;
    if (OAUTH_MODE === 'mock') {
      log.debug('[OAuth] Using mock provider');
      result = await handleMockCallback(code, stateData.platform);
    } else if (platform === 'instagram') {
      log.info('[OAuth] Starting Instagram direct callback');
      result = await handleInstagramCallback(code);
    } else {
      log.info('[OAuth] Starting YouTube callback');
      result = await handleYouTubeCallback(code);
    }

    log.info(`[OAuth] Saving account: ${result.name} (${result.platform})`);
    await upsertAccount(result, stateData.userId);
    await logAudit(stateData.userId, 'CONNECT_ACCOUNT', result.platformAccountId, { platform: result.platform, name: result.name });

    return res.redirect(`${FRONTEND}/accounts?connected=${result.platform}`);
  } catch (err) {
    log.error('[OAuth] Callback failed', err);
    return res.redirect(`${FRONTEND}/accounts?error=oauth_failed`);
  }
});

// GET /api/oauth/facebook/pending/:key — returns pending page list for picker UI
router.get('/facebook/pending/:key', authenticate, async (req, res) => {
  const raw = await getRedis().get(`fb_pending:${req.params.key}`);
  if (!raw) return res.status(404).json({ error: 'Pending session expired or not found' });

  const { pages } = JSON.parse(raw) as { pages: FacebookPendingPage[]; userId: string };

  // Strip encrypted tokens before sending to client
  const safe = pages.map(({ encryptedAccessToken: _t, tokenExpiresAt: _e, ...rest }) => rest);
  return res.json({ pages: safe });
});

// POST /api/oauth/facebook/confirm — save selected pages
router.post('/facebook/confirm', authenticate, requireRole('ADMIN'), async (req, res) => {
  const { key, selections } = req.body as {
    key: string;
    selections: Array<{ pageId: string; platform: 'facebook' | 'instagram' }>;
  };

  if (!key || !Array.isArray(selections) || selections.length === 0) {
    return res.status(400).json({ error: 'key and selections are required' });
  }

  const raw = await getRedis().get(`fb_pending:${key}`);
  if (!raw) return res.status(404).json({ error: 'Pending session expired. Please reconnect.' });

  const { pages, userId } = JSON.parse(raw) as { pages: FacebookPendingPage[]; userId: string };

  // Verify the pending session belongs to the authenticated user
  if (userId !== req.user!.id) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const connected: string[] = [];

  log.info(`[OAuth] Confirming ${selections.length} selection(s) for user=${req.user!.id}`);

  for (const { pageId, platform } of selections) {
    const page = pages.find((p) => p.id === pageId);
    if (!page) {
      log.warn(`[OAuth] Page ${pageId} not found in pending list`);
      continue;
    }

    const result = pendingPageToResult(page, platform);
    log.debug(`[OAuth] Saving ${platform} account: ${result.name}`);
    await upsertAccount(result, userId);
    await logAudit(userId, 'CONNECT_ACCOUNT', result.platformAccountId, { platform: result.platform, name: result.name });
    connected.push(result.name);
  }

  log.info(`[OAuth] Connected: ${connected.join(', ')}`);

  // Clear the pending key
  await getRedis().del(`fb_pending:${key}`);

  return res.json({ connected });
});

// DELETE /api/oauth/disconnect/:accountId (admin only)
router.delete('/disconnect/:accountId', authenticate, requireRole('ADMIN'), async (req, res) => {
  const account = await prisma.socialAccount.findUnique({ where: { id: req.params.accountId } });
  if (!account) return res.status(404).json({ error: 'Account not found' });

  await prisma.socialAccount.update({ where: { id: req.params.accountId }, data: { deletedAt: new Date() } });
  await logAudit(req.user!.id, 'DISCONNECT_ACCOUNT', req.params.accountId, { platform: account.platform });

  return res.json({ success: true });
});

// ─── helpers ─────────────────────────────────────────────────────────────────

async function upsertAccount(
  result: Awaited<ReturnType<typeof pendingPageToResult>>,
  connectedById: string
) {
  log.debug('[OAuth] Upserting account', {
    platform: result.platform,
    platformAccountId: result.platformAccountId,
    name: result.name,
    hasToken: !!result.encryptedAccessToken,
    connectedById,
  });

  try {
    const saved = await prisma.socialAccount.upsert({
      where: { platform_platformAccountId: { platform: result.platform, platformAccountId: result.platformAccountId } },
      create: {
        platform: result.platform,
        platformAccountId: result.platformAccountId,
        name: result.name,
        avatarUrl: result.avatarUrl,
        followerCount: result.followerCount,
        encryptedAccessToken: result.encryptedAccessToken,
        encryptedRefreshToken: result.encryptedRefreshToken,
        tokenExpiresAt: result.tokenExpiresAt,
        refreshTokenExpiresAt: result.refreshTokenExpiresAt,
        connectedById,
        deletedAt: null,  // Ensure it's not deleted
      },
      update: {
        name: result.name,
        avatarUrl: result.avatarUrl,
        followerCount: result.followerCount,
        encryptedAccessToken: result.encryptedAccessToken,
        encryptedRefreshToken: result.encryptedRefreshToken ?? undefined,
        tokenExpiresAt: result.tokenExpiresAt,
        refreshTokenExpiresAt: result.refreshTokenExpiresAt,
        connectedById,
        deletedAt: null,  // Clear deleted flag when reconnecting
      },
    });
    log.info('[OAuth] Account saved successfully', { id: saved.id, platform: saved.platform });
  } catch (err) {
    log.error('[OAuth] Failed to save account', err);
    throw err;
  }
}

export default router;
