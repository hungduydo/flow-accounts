import 'dotenv/config';

// ─── ENV validation — fail fast ───────────────────────────────────────────────
const REQUIRED_ENV = ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'ENCRYPTION_KEY', 'DATABASE_URL', 'REDIS_URL'] as const;
const missing = REQUIRED_ENV.filter((k) => !process.env[k]);
if (missing.length > 0) {
  console.error(`[startup] Missing required environment variables: ${missing.join(', ')}`);
  process.exit(1);
}

import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import IORedis from 'ioredis';

import authRoutes from './routes/auth';
import oauthRoutes from './routes/oauth';
import accountRoutes from './routes/accounts';
import publishRoutes from './routes/publish';
import auditRoutes from './routes/audit';
import usersRoutes from './routes/users';
import postsRoutes from './routes/posts';
import uploadRoutes from './routes/upload';
import { startTokenRefreshJob } from './jobs/tokenRefresh';
import { startScheduledPublishWorker } from './jobs/scheduledPublish';
import { log } from './utils/logger';
import prisma from './utils/db';

const app = express();
const PORT = process.env.PORT || 4000;

let healthRedis: IORedis | null = null;
function getHealthRedis(): IORedis {
  if (!healthRedis) healthRedis = new IORedis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1, lazyConnect: true });
  return healthRedis;
}

// Security middleware
app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:5173',
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Request logger
app.use((req: Request, _res: Response, next: NextFunction) => {
  log.debug(`→ ${req.method} ${req.path}`, req.method !== 'GET' ? req.body : undefined);
  next();
});

// Rate limiting — auth endpoints (increased for dev)
app.use('/api/auth', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,  // Increased from 20 for development
  message: { error: 'Too many requests, please try again later' },
}));

// Rate limiting — publish endpoint
app.use('/api/publish', rateLimit({
  windowMs: 60_000,
  max: 30,
  message: { error: 'Too many publish requests, please try again later' },
}));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/oauth', oauthRoutes);
app.use('/api/accounts', accountRoutes);
app.use('/api/publish', publishRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/posts', postsRoutes);
app.use('/api/upload', uploadRoutes);

// Health check — DB + Redis
app.get('/health', async (_req, res) => {
  const ts = new Date().toISOString();
  let dbStatus = 'ok';
  let redisStatus = 'ok';

  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    dbStatus = 'error';
  }

  try {
    const r = getHealthRedis();
    await r.connect().catch(() => null); // no-op if already connected
    const pong = await r.ping();
    if (pong !== 'PONG') redisStatus = 'error';
  } catch {
    redisStatus = 'error';
  }

  const allOk = dbStatus === 'ok' && redisStatus === 'ok';
  return res.status(allOk ? 200 : 503).json({
    status: allOk ? 'ok' : 'degraded',
    db: dbStatus,
    redis: redisStatus,
    ts,
  });
});

// Global error handler
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  log.error('Unhandled error', err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  log.info(`Flow Accounts API running on port ${PORT} [DEBUG=${process.env.DEBUG ?? 'false'}]`);
  startTokenRefreshJob();
  startScheduledPublishWorker();
});

export default app;
