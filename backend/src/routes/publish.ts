import { Router } from 'express';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';
import prisma from '../utils/db';
import { authenticate, requireRole } from '../middleware/auth';
import { logAudit } from '../services/auditLog';
import { publishToFacebook } from '../services/publishers/facebook';
import { publishToInstagram } from '../services/publishers/instagram';
import { publishToYouTube } from '../services/publishers/youtube';
import { Platform, PublishStatus } from '@prisma/client';

const router = Router();

const publishSchema = z.object({
  caption: z.string().max(2200).optional().default(''),
  mediaUrls: z.array(z.string().url()).max(10).optional().default([]),
  mediaType: z.enum(['image', 'video', 'text']).default('text'),
  accountIds: z.array(z.string()).min(1, 'Select at least one account'),
});

// POST /api/publish — editors and admins can publish
router.post('/', authenticate, requireRole('ADMIN', 'EDITOR'), async (req, res) => {
  const parsed = publishSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { caption, mediaUrls, mediaType, accountIds } = parsed.data;

  // Load target accounts
  const accounts = await prisma.socialAccount.findMany({
    where: { id: { in: accountIds } },
  });

  if (accounts.length === 0) {
    return res.status(404).json({ error: 'No valid accounts found' });
  }

  // Create post record
  const post = await prisma.post.create({
    data: {
      caption,
      mediaUrls,
      mediaType,
      createdById: req.user!.id,
      results: {
        create: accounts.map((a) => ({
          socialAccountId: a.id,
          platform: a.platform,
          status: PublishStatus.PENDING,
        })),
      },
    },
    include: { results: true },
  });

  // Publish to each platform — best-effort, don't fail all if one fails
  const results: Record<string, { status: string; platformPostId?: string; error?: string }> = {};

  await Promise.allSettled(
    accounts.map(async (account) => {
      // Row-level lock: check if another publish is active for this account
      const activePublish = await prisma.postResult.findFirst({
        where: {
          socialAccountId: account.id,
          status: PublishStatus.PENDING,
          postId: { not: post.id },
        },
      });

      if (activePublish) {
        await prisma.postResult.update({
          where: { postId_socialAccountId: { postId: post.id, socialAccountId: account.id } },
          data: { status: PublishStatus.FAILED, errorMessage: 'Another publish is in progress for this account' },
        });
        results[account.id] = { status: 'failed', error: 'Another publish is in progress' };
        return;
      }

      try {
        let platformPostId: string;

        if (account.platform === Platform.FACEBOOK) {
          const r = await publishToFacebook(
            account.encryptedAccessToken,
            account.platformAccountId,
            caption,
            mediaUrls,
            mediaType
          );
          platformPostId = r.platformPostId;
        } else if (account.platform === Platform.INSTAGRAM) {
          const r = await publishToInstagram(
            account.encryptedAccessToken,
            account.platformAccountId,
            caption,
            mediaUrls,
            mediaType
          );
          platformPostId = r.platformPostId;
        } else if (account.platform === Platform.YOUTUBE) {
          const r = await publishToYouTube(
            account.encryptedAccessToken,
            account.encryptedRefreshToken,
            caption,
            mediaUrls,
            mediaType
          );
          platformPostId = r.platformPostId;
        } else {
          throw new Error(`Platform ${account.platform} not yet supported`);
        }

        await prisma.postResult.update({
          where: { postId_socialAccountId: { postId: post.id, socialAccountId: account.id } },
          data: {
            status: PublishStatus.SUCCESS,
            platformPostId,
            publishedAt: new Date(),
          },
        });

        results[account.id] = { status: 'success', platformPostId };
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : 'Unknown error';
        await prisma.postResult.update({
          where: { postId_socialAccountId: { postId: post.id, socialAccountId: account.id } },
          data: { status: PublishStatus.FAILED, errorMessage },
        });
        results[account.id] = { status: 'failed', error: errorMessage };
      }
    })
  );

  await logAudit(req.user!.id, 'PUBLISH', post.id, { accountIds, platforms: accounts.map((a) => a.platform) });

  return res.json({ post_id: post.id, results });
});

// POST /api/publish/:postId/retry/:accountId
router.post('/:postId/retry/:accountId', authenticate, requireRole('ADMIN', 'EDITOR'), async (req, res) => {
  const { postId, accountId } = req.params;

  const [post, account, postResult] = await Promise.all([
    prisma.post.findUnique({ where: { id: postId } }),
    prisma.socialAccount.findUnique({ where: { id: accountId } }),
    prisma.postResult.findUnique({
      where: { postId_socialAccountId: { postId, socialAccountId: accountId } },
    }),
  ]);

  if (!post || !account || !postResult) {
    return res.status(404).json({ error: 'Post, account, or result not found' });
  }
  if (postResult.status === PublishStatus.SUCCESS) {
    return res.status(400).json({ error: 'Already published successfully' });
  }

  // Reset to pending
  await prisma.postResult.update({
    where: { postId_socialAccountId: { postId, socialAccountId: accountId } },
    data: { status: PublishStatus.PENDING, errorMessage: null },
  });

  try {
    let platformPostId: string;

    if (account.platform === Platform.FACEBOOK) {
      const r = await publishToFacebook(account.encryptedAccessToken, account.platformAccountId, post.caption || '', post.mediaUrls, post.mediaType);
      platformPostId = r.platformPostId;
    } else if (account.platform === Platform.INSTAGRAM) {
      const r = await publishToInstagram(account.encryptedAccessToken, account.platformAccountId, post.caption || '', post.mediaUrls, post.mediaType);
      platformPostId = r.platformPostId;
    } else if (account.platform === Platform.YOUTUBE) {
      const r = await publishToYouTube(account.encryptedAccessToken, account.encryptedRefreshToken, post.caption || '', post.mediaUrls, post.mediaType);
      platformPostId = r.platformPostId;
    } else {
      throw new Error(`Platform ${account.platform} not yet supported`);
    }

    await prisma.postResult.update({
      where: { postId_socialAccountId: { postId, socialAccountId: accountId } },
      data: { status: PublishStatus.SUCCESS, platformPostId, publishedAt: new Date() },
    });

    await logAudit(req.user!.id, 'RETRY_PUBLISH', postId, { accountId, platform: account.platform });

    return res.json({ status: 'success', platformPostId });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Unknown error';
    await prisma.postResult.update({
      where: { postId_socialAccountId: { postId, socialAccountId: accountId } },
      data: { status: PublishStatus.FAILED, errorMessage },
    });
    return res.status(500).json({ status: 'failed', error: errorMessage });
  }
});

export default router;
