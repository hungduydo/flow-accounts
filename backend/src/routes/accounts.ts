import { Router } from 'express';
import prisma from '../utils/db';
import { authenticate } from '../middleware/auth';
import { log } from '../utils/logger';

const router = Router();

// GET /api/accounts — all users can view
router.get('/', authenticate, async (_req, res) => {
  // Debug: check total accounts in DB
  const totalCount = await prisma.socialAccount.count();
  const notDeletedCount = await prisma.socialAccount.count({ where: { deletedAt: null } });
  log.debug('[Accounts] Database query', { totalCount, notDeletedCount });

  const accounts = await prisma.socialAccount.findMany({
    where: { deletedAt: null },
    orderBy: [{ platform: 'asc' }, { name: 'asc' }],
    select: {
      id: true,
      platform: true,
      platformAccountId: true,
      name: true,
      avatarUrl: true,
      followerCount: true,
      tokenExpiresAt: true,
      createdAt: true,
      connectedBy: { select: { id: true, name: true, email: true } },
    },
  });

  log.debug('[Accounts] Returned accounts', { count: accounts.length, names: accounts.map(a => a.name) });

  // Add connection status to each account
  const now = new Date();
  const enriched = accounts.map((a) => ({
    ...a,
    status: !a.tokenExpiresAt
      ? 'connected'
      : a.tokenExpiresAt < now
      ? 'token_expired'
      : a.tokenExpiresAt < new Date(now.getTime() + 3 * 24 * 3600 * 1000)
      ? 'expiring_soon'
      : 'connected',
  }));

  return res.json(enriched);
});

// GET /api/accounts/:id
router.get('/:id', authenticate, async (req, res) => {
  const account = await prisma.socialAccount.findUnique({
    where: { id: req.params.id },
    select: {
      id: true,
      platform: true,
      name: true,
      avatarUrl: true,
      followerCount: true,
      tokenExpiresAt: true,
      createdAt: true,
      posts: {
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true,
          status: true,
          publishedAt: true,
          errorMessage: true,
          post: { select: { id: true, caption: true, mediaType: true, createdAt: true } },
        },
      },
    },
  });

  if (!account) return res.status(404).json({ error: 'Account not found' });
  return res.json(account);
});

export default router;
