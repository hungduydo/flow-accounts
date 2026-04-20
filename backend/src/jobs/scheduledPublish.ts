import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import prisma from '../utils/db';
import { publishToFacebook } from '../services/publishers/facebook';
import { publishToInstagram } from '../services/publishers/instagram';
import { publishToYouTube } from '../services/publishers/youtube';
import { Platform, PublishStatus, PostStatus } from '@prisma/client';
import { log } from '../utils/logger';

const THIRTY_MIN_MS = 30 * 60 * 1000;

let connection: IORedis | null = null;

function getRedis(): IORedis {
  if (!connection) {
    connection = new IORedis(process.env.REDIS_URL || 'redis://localhost:6379', {
      maxRetriesPerRequest: null,
    });
  }
  return connection;
}

async function runScheduledPublish(postId: string): Promise<void> {
  const post = await prisma.post.findUnique({
    where: { id: postId },
    include: {
      results: {
        include: {
          socialAccount: true,
        },
      },
    },
  });

  if (!post) {
    log.warn(`[scheduledPublish] Post ${postId} not found`);
    return;
  }

  // Check if post is still in SCHEDULED state
  if (post.status !== PostStatus.SCHEDULED) {
    log.info(`[scheduledPublish] Post ${postId} is no longer scheduled (status=${post.status}), skipping`);
    return;
  }

  // Check scheduled window: if scheduledAt is more than 30 min in the past, mark as failed
  if (post.scheduledAt && post.scheduledAt.getTime() < Date.now() - THIRTY_MIN_MS) {
    log.warn(`[scheduledPublish] Post ${postId} missed its scheduled window`);
    await prisma.post.update({
      where: { id: postId },
      data: { status: PostStatus.FAILED },
    });
    await prisma.postResult.updateMany({
      where: { postId, status: PublishStatus.PENDING },
      data: { status: PublishStatus.FAILED, errorMessage: 'Missed scheduled window' },
    });
    return;
  }

  // Publish to each platform
  let anySuccess = false;
  let allFailed = true;

  for (const result of post.results) {
    const { socialAccount: account } = result;

    if (!account || account.deletedAt) {
      await prisma.postResult.update({
        where: { id: result.id },
        data: { status: PublishStatus.FAILED, errorMessage: 'Account no longer available' },
      });
      continue;
    }

    try {
      let platformPostId: string;

      if (account.platform === Platform.FACEBOOK) {
        const r = await publishToFacebook(
          account.encryptedAccessToken,
          account.platformAccountId,
          post.caption || '',
          post.mediaUrls,
          post.mediaType
        );
        platformPostId = r.platformPostId;
      } else if (account.platform === Platform.INSTAGRAM) {
        const r = await publishToInstagram(
          account.encryptedAccessToken,
          account.platformAccountId,
          post.caption || '',
          post.mediaUrls,
          post.mediaType
        );
        platformPostId = r.platformPostId;
      } else if (account.platform === Platform.YOUTUBE) {
        const r = await publishToYouTube(
          account.encryptedAccessToken,
          account.encryptedRefreshToken,
          post.caption || '',
          post.mediaUrls,
          post.mediaType
        );
        platformPostId = r.platformPostId;
      } else {
        throw new Error(`Platform ${account.platform} not yet supported`);
      }

      await prisma.postResult.update({
        where: { id: result.id },
        data: { status: PublishStatus.SUCCESS, platformPostId, publishedAt: new Date() },
      });

      anySuccess = true;
      allFailed = false;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Unknown error';
      log.error(`[scheduledPublish] Failed to publish to account ${account.id}`, err);
      await prisma.postResult.update({
        where: { id: result.id },
        data: { status: PublishStatus.FAILED, errorMessage },
      });
    }
  }

  const finalStatus = allFailed
    ? PostStatus.FAILED
    : anySuccess
    ? PostStatus.PUBLISHED
    : PostStatus.FAILED;

  await prisma.post.update({
    where: { id: postId },
    data: { status: finalStatus },
  });

  log.info(`[scheduledPublish] Post ${postId} completed with status=${finalStatus}`);
}

export function startScheduledPublishWorker(): void {
  const redis = getRedis();

  const worker = new Worker(
    'scheduled-publish',
    async (job) => {
      const { postId } = job.data as { postId: string };
      log.info(`[scheduledPublish] Processing job for post ${postId}`);
      await runScheduledPublish(postId);
    },
    { connection: redis }
  );

  worker.on('failed', (job, err) => {
    log.error(`[scheduledPublish] Job ${job?.id} failed`, err);
  });

  worker.on('completed', (job) => {
    log.info(`[scheduledPublish] Job ${job.id} completed`);
  });

  log.info('[scheduledPublish] Worker started');
}
