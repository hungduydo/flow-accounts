import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';

import authRoutes from './routes/auth';
import oauthRoutes from './routes/oauth';
import accountRoutes from './routes/accounts';
import publishRoutes from './routes/publish';
import auditRoutes from './routes/audit';
import { startTokenRefreshJob } from './jobs/tokenRefresh';
import { log } from './utils/logger';

const app = express();
const PORT = process.env.PORT || 4000;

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

// Rate limiting
app.use('/api/auth', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: 'Too many requests, please try again later' },
}));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/oauth', oauthRoutes);
app.use('/api/accounts', accountRoutes);
app.use('/api/publish', publishRoutes);
app.use('/api/audit', auditRoutes);

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', ts: new Date().toISOString() });
});

// Global error handler
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  log.error('Unhandled error', err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  log.info(`Flow Accounts API running on port ${PORT} [DEBUG=${process.env.DEBUG ?? 'false'}]`);
  startTokenRefreshJob();
});

export default app;
