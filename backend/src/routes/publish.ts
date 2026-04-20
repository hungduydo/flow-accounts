import { Router } from 'express';
import { z } from 'zod';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import prisma from '../utils/db';
import { authenticate, requireRole } from '../middleware/auth';
import { logAudit } from '../services/auditLog';
import { notifyPublishFailure } from '../services/notify';
import { publishToFacebook } from '../services/publishers/facebook';
import { publishToInstagram } from '../services/publishers/instagram';
import { publishToYouTube } from '../services/publishers/youtube';
import { Platform, PublishStatus, PostStatus } from '@prisma/client';
import { log } from '../utils/logger';

const router = Router();

let redisConn: IORedis | null = null;
function getRedis(): IORedis {
  if (!redisConn) redisConn = new IORedis(process.env.REDIS_URL || 'redis://localhost:6379', { maxRetriesPerRequest: null });
  return redisConn;
}

function getScheduledQueue(): Queue {
  return new Queue('scheduled-publish', { connection: getRedis() });
}

const publishSchema = z.object({
  caption: z.string().max(2200).optional().default(''),
  mediaUrls: z.array(z.string().url()).max(10).optional().default([]),
  mediaType: z.enum(['image', 'video', 'text']).default('text'),
  accountIds: z.array(z.string()).min(1, 'Select at least one account'),
  scheduledAt: z.string().datetime().optional(),
});

/** Publish to a single account and return result */
async function publishToAccount(
  account: { id: string; platform: Platform; platformAccountId: string; encryptedAccessToken: string; encryptedRefreshToken: string | null },
  postId: string,
  caption: string,
  mediaUrls: string[],
  mediaType: string
): Promise<{ status: 'success' | 'failed'; platformPostId?: string; error?: string }> {
  // Row-level lock: check if another publish is active for this account
  const activePublish = await prisma.postResult.findFirst({
    where: {
      socialAccountId: account.id,
      status: PublishStatus.PENDING,
      postId: { not: postId },
    },
  });

  if (activePublish) {
    await prisma.postResult.update({
      where: { postId_socialAccountId: { postId, socialAccountId: account.id } },
      data: { status: PublishStatus.FAILED, errorMessage: 'Another publish is in progress for this account' },
    });
    return { status: 'failed', error: 'Another publish is in progress' };
  }

  try {
    let platformPostId: string;

    if (account.platform === Platform.FACEBOOK) {
      const r = await publishToFacebook(account.encryptedAccessToken, account.platformAccountId, caption, mediaUrls, mediaType);
      platformPostId = r.platformPostId;
    } else if (account.platform === Platform.INSTAGRAM) {
      const r = await publishToInstagram(account.encryptedAccessToken, account.platformAccountId, caption, mediaUrls, mediaType);
      platformPostId = r.platformPostId;
    } else if (account.platform === Platform.YOUTUBE) {
      const r = await publishToYouTube(account.encryptedAccessToken, account.encryptedRefreshToken, caption, mediaUrls, mediaType);
      platformPostId = r.platformPostId;
    } else {
      throw new Error(`Platform ${account.platform} not yet supported`);
    }

    await prisma.postResult.update({
      where: { postId_socialAccountId: { postId, socialAccountId: account.id } },
      data: { status: PublishStatus.SUCCESS, platformPostId, publishedAt: new Date() },
    });

    return { status: 'success', platformPostId };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Unknown error';
    await prisma.postResult.update({
      where: { postId_socialAccountId: { postId, socialAccountId: account.id } },
      data: { status: PublishStatus.FAILED, errorMessage },
    });
    return { status: 'failed', error: errorMessage };
  }
}

/** Get all admin emails for failure notifications */
async function getAdminEmails(): Promise<string[]> {
  const admins = await prisma.user.findMany({
    where: { role: 'ADMIN', deletedAt: null },
    select: { email: true },
  });
  return admins.map((a) => a.email);
}

// POST /api/publish — editors and admins can publish
router.post('/', authenticate, requireRole('ADMIN', 'EDITOR'), async (req, res) => {
  const parsed = publishSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { caption, mediaUrls, mediaType, accountIds, scheduledAt } = parsed.data;

  // Load target accounts
  const accounts = await prisma.socialAccount.findMany({
    where: { id: { in: accountIds }, deletedAt: null },
  });

  if (accounts.length === 0) {
    return res.status(404).json({ error: 'No valid accounts found' });
  }

  // Scheduled posting
  if (scheduledAt) {
    const scheduledDate = new Date(scheduledAt);
    if (scheduledDate > new Date()) {
      const post = await prisma.post.create({
        data: {
          caption,
          mediaUrls,
          mediaType,
          status: PostStatus.SCHEDULED,
          scheduledAt: scheduledDate,
          createdById: req.user!.id,
          results: {
            create: accounts.map((a) => ({
              socialAccountId: a.id,
              platform: a.platform,
              status: PublishStatus.PENDING,
            })),
          },
        },
      });

      const delay = scheduledDate.getTime() - Date.now();
      await getScheduledQueue().add('publish', { postId: post.id }, { delay, jobId: `scheduled-${post.id}` });

      await logAudit(req.user!.id, 'PUBLISH', post.id, { accountIds, platforms: accounts.map((a) => a.platform), scheduledAt });

      return res.json({ post_id: post.id, scheduled: true, scheduledAt });
    }
  }

  // Immediate publish
  const post = await prisma.post.create({
    data: {
      caption,
      mediaUrls,
      mediaType,
      status: PostStatus.DRAFT,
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

  const results: Record<string, { status: string; platformPostId?: string; error?: string }> = {};
  const failures: Array<{ accountId: string; platform: string; error: string }> = [];

  await Promise.allSettled(
    accounts.map(async (account) => {
      const result = await publishToAccount(account, post.id, caption, mediaUrls, mediaType);
      results[account.id] = result;
      if (result.status === 'failed' && result.error) {
        failures.push({ accountId: account.id, platform: account.platform, error: result.error });
      }
    })
  );

  // Determine overall post status
  const allFailed = Object.values(results).every((r) => r.status === 'failed');
  await prisma.post.update({
    where: { id: post.id },
    data: { status: allFailed ? PostStatus.FAILED : PostStatus.PUBLISHED },
  });

  await logAudit(req.user!.id, 'PUBLISH', post.id, { accountIds, platforms: accounts.map((a) => a.platform) });

  // Notify admins of failures (don't block response)
  if (failures.length > 0) {
    getAdminEmails().then((adminEmails) => {
      return Promise.all(
        failures.map((f) =>
          notifyPublishFailure({ postId: post.id, platform: f.platform, errorMessage: f.error, toEmails: adminEmails })
        )
      );
    }).catch((err) => log.error('[publish] Failed to send failure notifications', err));
  }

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

  const result = await publishToAccount(account, postId, post.caption || '', post.mediaUrls, post.mediaType);

  if (result.status === 'success') {
    await logAudit(req.user!.id, 'RETRY_PUBLISH', postId, { accountId, platform: account.platform });
    return res.json({ status: 'success', platformPostId: result.platformPostId });
  } else {
    // Notify admins of retry failure (don't block response)
    getAdminEmails().then((adminEmails) =>
      notifyPublishFailure({
        postId,
        platform: account.platform,
        errorMessage: result.error ?? 'Unknown error',
        toEmails: adminEmails,
      })
    ).catch((err) => log.error('[publish] Failed to send retry failure notification', err));

    return res.status(500).json({ status: 'failed', error: result.error });
  }
});

export default router;
