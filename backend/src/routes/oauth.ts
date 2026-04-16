import { Router } from 'express';
import { authenticate, requireRole } from '../middleware/auth';
import { getFacebookOAuthUrl, handleFacebookCallback } from '../services/oauthProviders/facebook';
import { getYouTubeOAuthUrl, handleYouTubeCallback } from '../services/oauthProviders/youtube';
import { getMockOAuthUrl, handleMockCallback } from '../services/oauthProviders/mock';
import prisma from '../utils/db';
import { logAudit } from '../services/auditLog';

const router = Router();
const OAUTH_MODE = process.env.OAUTH_MODE || 'mock';

// GET /api/oauth/connect/:platform — returns redirect URL
// Admin only — only admins can connect new accounts
router.get('/connect/:platform', authenticate, requireRole('ADMIN'), (req, res) => {
  const { platform } = req.params;
  const state = Buffer.from(JSON.stringify({ userId: req.user!.id, platform })).toString('base64url');

  let url: string;
  if (OAUTH_MODE === 'mock') {
    url = getMockOAuthUrl(platform, state);
  } else if (platform === 'facebook' || platform === 'instagram') {
    url = getFacebookOAuthUrl(state);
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

  if (error) {
    return res.redirect(`${process.env.FRONTEND_URL}/accounts?error=${encodeURIComponent(error)}`);
  }

  try {
    let stateData: { userId: string; platform: string };
    try {
      stateData = JSON.parse(Buffer.from(state, 'base64url').toString());
    } catch {
      return res.redirect(`${process.env.FRONTEND_URL}/accounts?error=invalid_state`);
    }

    let result;
    if (OAUTH_MODE === 'mock') {
      result = await handleMockCallback(code, stateData.platform);
    } else if (platform === 'facebook' || platform === 'instagram') {
      result = await handleFacebookCallback(code, stateData.platform);
    } else if (platform === 'youtube') {
      result = await handleYouTubeCallback(code);
    } else {
      return res.redirect(`${process.env.FRONTEND_URL}/accounts?error=unsupported_platform`);
    }

    // Upsert social account
    await prisma.socialAccount.upsert({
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
        connectedById: stateData.userId,
      },
      update: {
        name: result.name,
        avatarUrl: result.avatarUrl,
        followerCount: result.followerCount,
        encryptedAccessToken: result.encryptedAccessToken,
        encryptedRefreshToken: result.encryptedRefreshToken ?? undefined,
        tokenExpiresAt: result.tokenExpiresAt,
        refreshTokenExpiresAt: result.refreshTokenExpiresAt,
        connectedById: stateData.userId,
      },
    });

    await logAudit(stateData.userId, 'CONNECT_ACCOUNT', result.platformAccountId, { platform: result.platform, name: result.name });

    return res.redirect(`${process.env.FRONTEND_URL}/accounts?connected=${result.platform}`);
  } catch (err) {
    console.error('OAuth callback error:', err);
    return res.redirect(`${process.env.FRONTEND_URL}/accounts?error=oauth_failed`);
  }
});

// DELETE /api/oauth/disconnect/:accountId
router.delete('/disconnect/:accountId', authenticate, requireRole('ADMIN'), async (req, res) => {
  const account = await prisma.socialAccount.findUnique({ where: { id: req.params.accountId } });
  if (!account) return res.status(404).json({ error: 'Account not found' });

  await prisma.socialAccount.delete({ where: { id: req.params.accountId } });
  await logAudit(req.user!.id, 'DISCONNECT_ACCOUNT', req.params.accountId, { platform: account.platform });

  return res.json({ success: true });
});

export default router;
