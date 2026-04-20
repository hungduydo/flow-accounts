import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import IORedis from 'ioredis';
import prisma from '../utils/db';
import { authenticate } from '../middleware/auth';
import { logAudit } from '../services/auditLog';
import { sendEmail } from '../services/notify';
import { log } from '../utils/logger';

const router = Router();

let redis: IORedis | null = null;
function getRedis(): IORedis {
  if (!redis) redis = new IORedis(process.env.REDIS_URL || 'redis://localhost:6379', { maxRetriesPerRequest: null });
  return redis;
}

// ─── Schemas ─────────────────────────────────────────────────────────────────

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

const acceptInviteSchema = z.object({
  token: z.string().min(1),
  name: z.string().min(1),
  password: z.string().min(8),
});

const forgotPasswordSchema = z.object({
  email: z.string().email(),
});

const resetPasswordSchema = z.object({
  token: z.string().min(1),
  newPassword: z.string().min(8),
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Issue both tokens, persist refresh token to DB, return tokens */
async function signTokens(userId: string, email: string, role: string) {
  const accessToken = jwt.sign(
    { id: userId, email, role },
    process.env.JWT_SECRET!,
    { expiresIn: '15m' }
  );

  // Create a DB-tracked refresh token
  const rawRefreshToken = randomUUID();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

  await prisma.refreshToken.create({
    data: {
      userId,
      token: rawRefreshToken,
      expiresAt,
    },
  });

  // Also sign a JWT wrapping the raw token so clients have a single opaque value
  const refreshToken = jwt.sign(
    { id: userId, jti: rawRefreshToken },
    process.env.JWT_REFRESH_SECRET!,
    { expiresIn: '7d' }
  );

  return { accessToken, refreshToken };
}

// ─── Routes ──────────────────────────────────────────────────────────────────

// POST /api/auth/register — admin only in prod; open for first user
router.post('/register', async (req, res) => {
  // Registration check: must be enabled OR caller must be an ADMIN
  const registrationEnabled = process.env.REGISTRATION_ENABLED !== 'false';

  if (!registrationEnabled) {
    // Check if caller has valid ADMIN JWT
    const header = req.headers.authorization;
    let isAdmin = false;
    if (header?.startsWith('Bearer ')) {
      try {
        const payload = jwt.verify(header.slice(7), process.env.JWT_SECRET!) as { role?: string };
        if (payload.role === 'ADMIN') isAdmin = true;
      } catch {
        // Not a valid token
      }
    }
    if (!isAdmin) {
      return res.status(403).json({ error: 'Registration is disabled' });
    }
  }

  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { email, password, name } = parsed.data;

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return res.status(409).json({ error: 'Email already registered' });
  }

  const userCount = await prisma.user.count();
  const hashed = await bcrypt.hash(password, 12);
  const user = await prisma.user.create({
    data: {
      email,
      password: hashed,
      name,
      role: userCount === 0 ? 'ADMIN' : 'VIEWER', // first user is admin
    },
  });

  const { accessToken, refreshToken } = await signTokens(user.id, user.email, user.role);
  return res.status(201).json({ accessToken, refreshToken, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
});

// POST /api/auth/accept-invite
router.post('/accept-invite', async (req, res) => {
  const parsed = acceptInviteSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { token, name, password } = parsed.data;

  const raw = await getRedis().get(`invite:${token}`);
  if (!raw) {
    return res.status(403).json({ error: 'Invalid or expired invite token' });
  }

  const { email, role } = JSON.parse(raw) as { email: string; role: string };

  // Delete the invite key
  await getRedis().del(`invite:${token}`);

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return res.status(409).json({ error: 'Email already registered' });
  }

  const hashed = await bcrypt.hash(password, 12);
  const user = await prisma.user.create({
    data: {
      email,
      password: hashed,
      name,
      role: role as 'ADMIN' | 'EDITOR' | 'VIEWER',
    },
  });

  const { accessToken, refreshToken } = await signTokens(user.id, user.email, user.role);
  return res.status(201).json({ accessToken, refreshToken, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { email, password } = parsed.data;

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  if (user.deletedAt) {
    return res.status(403).json({ error: 'Account has been deactivated' });
  }

  await logAudit(user.id, 'LOGIN');
  const { accessToken, refreshToken } = await signTokens(user.id, user.email, user.role);
  return res.json({ accessToken, refreshToken, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
});

// POST /api/auth/refresh
router.post('/refresh', async (req, res) => {
  const { refreshToken } = req.body as { refreshToken?: string };
  if (!refreshToken) return res.status(400).json({ error: 'refreshToken required' });

  try {
    const payload = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET!) as { id: string; jti?: string };

    // Verify token exists in DB and is not revoked
    const tokenRecord = payload.jti
      ? await prisma.refreshToken.findUnique({ where: { token: payload.jti } })
      : null;

    if (!tokenRecord || tokenRecord.revokedAt || tokenRecord.expiresAt < new Date()) {
      return res.status(401).json({ error: 'Invalid or expired refresh token' });
    }

    const user = await prisma.user.findUnique({ where: { id: payload.id } });
    if (!user || user.deletedAt) return res.status(401).json({ error: 'User not found' });

    // Rotate: revoke old, create new
    await prisma.refreshToken.update({
      where: { id: tokenRecord.id },
      data: { revokedAt: new Date() },
    });

    const tokens = await signTokens(user.id, user.email, user.role);
    return res.json(tokens);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired refresh token' });
  }
});

// POST /api/auth/logout
router.post('/logout', async (req, res) => {
  const { refreshToken } = req.body as { refreshToken?: string };
  if (!refreshToken) return res.status(400).json({ error: 'refreshToken required' });

  try {
    const payload = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET!) as { id: string; jti?: string };

    if (payload.jti) {
      await prisma.refreshToken.updateMany({
        where: { token: payload.jti, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
  } catch {
    // Token invalid — still return success (idempotent logout)
  }

  return res.json({ ok: true });
});

// POST /api/auth/forgot-password
router.post('/forgot-password', async (req, res) => {
  const parsed = forgotPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { email } = parsed.data;

  const user = await prisma.user.findUnique({ where: { email } });

  if (user && !user.deletedAt) {
    const token = randomUUID();
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
    const resetLink = `${frontendUrl}/reset-password?token=${token}`;

    await getRedis().set(`pwd_reset:${token}`, user.id, 'EX', 3600); // 1 hour

    if (process.env.RESEND_API_KEY) {
      await sendEmail({
        to: email,
        subject: 'Reset your Flow Accounts password',
        html: `
          <h2>Password Reset</h2>
          <p>Click the link below to reset your password. It expires in 1 hour.</p>
          <p><a href="${resetLink}">${resetLink}</a></p>
          <p>If you didn't request this, you can safely ignore this email.</p>
        `,
      });
    } else {
      log.info('[auth] Password reset link (dev mode)', { resetLink });
    }
  }

  // Always return 200 to avoid leaking user existence
  return res.json({ ok: true });
});

// POST /api/auth/reset-password
router.post('/reset-password', async (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { token, newPassword } = parsed.data;

  const userId = await getRedis().get(`pwd_reset:${token}`);
  if (!userId) {
    return res.status(403).json({ error: 'Invalid or expired reset token' });
  }

  const hashed = await bcrypt.hash(newPassword, 12);

  await Promise.all([
    prisma.user.update({ where: { id: userId }, data: { password: hashed } }),
    // Revoke all existing refresh tokens
    prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
    // Delete Redis key
    getRedis().del(`pwd_reset:${token}`),
  ]);

  return res.json({ ok: true });
});

// GET /api/auth/me
router.get('/me', authenticate, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { id: true, email: true, name: true, role: true, createdAt: true },
  });
  if (!user) return res.status(404).json({ error: 'User not found' });
  return res.json(user);
});

export default router;
