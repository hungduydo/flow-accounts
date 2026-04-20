import { Router } from 'express';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import IORedis from 'ioredis';
import prisma from '../utils/db';
import { authenticate, requireRole } from '../middleware/auth';
import { logAudit } from '../services/auditLog';
import { sendEmail } from '../services/notify';
import { log } from '../utils/logger';

const router = Router();

let redis: IORedis | null = null;
function getRedis(): IORedis {
  if (!redis) redis = new IORedis(process.env.REDIS_URL || 'redis://localhost:6379', { maxRetriesPerRequest: null });
  return redis;
}

const patchUserSchema = z.object({
  name: z.string().min(1).optional(),
  role: z.enum(['ADMIN', 'EDITOR', 'VIEWER']).optional(),
});

const inviteSchema = z.object({
  email: z.string().email(),
  role: z.enum(['ADMIN', 'EDITOR', 'VIEWER']),
});

// GET /api/users — list active users (admin only)
router.get('/', authenticate, requireRole('ADMIN'), async (_req, res) => {
  const users = await prisma.user.findMany({
    where: { deletedAt: null },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return res.json({ data: users });
});

// PATCH /api/users/:id — change name or role (admin only)
router.patch('/:id', authenticate, requireRole('ADMIN'), async (req, res) => {
  const parsed = patchUserSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }

  const { id } = req.params;
  const { name, role } = parsed.data;

  // Admin cannot change their own role
  if (role !== undefined && id === req.user!.id) {
    return res.status(400).json({ error: 'You cannot change your own role' });
  }

  const target = await prisma.user.findUnique({ where: { id } });
  if (!target || target.deletedAt) {
    return res.status(404).json({ error: 'User not found' });
  }

  const updated = await prisma.user.update({
    where: { id },
    data: {
      ...(name !== undefined ? { name } : {}),
      ...(role !== undefined ? { role } : {}),
    },
    select: { id: true, email: true, name: true, role: true, updatedAt: true },
  });

  if (role !== undefined && role !== target.role) {
    await logAudit(req.user!.id, 'CHANGE_ROLE', id, { from: target.role, to: role });
  }

  return res.json({ data: updated });
});

// DELETE /api/users/:id — soft delete + revoke tokens (admin only)
router.delete('/:id', authenticate, requireRole('ADMIN'), async (req, res) => {
  const { id } = req.params;

  if (id === req.user!.id) {
    return res.status(400).json({ error: 'You cannot delete your own account' });
  }

  const target = await prisma.user.findUnique({ where: { id } });
  if (!target || target.deletedAt) {
    return res.status(404).json({ error: 'User not found' });
  }

  await prisma.$transaction([
    prisma.user.update({ where: { id }, data: { deletedAt: new Date() } }),
    prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
  ]);

  await logAudit(req.user!.id, 'REMOVE_USER', id, { email: target.email });

  return res.json({ ok: true });
});

// POST /api/users/invite — send invite email (admin only)
router.post('/invite', authenticate, requireRole('ADMIN'), async (req, res) => {
  const parsed = inviteSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }

  const { email, role } = parsed.data;

  // Check if user already exists and is active
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && !existing.deletedAt) {
    return res.status(409).json({ error: 'A user with this email already exists' });
  }

  const token = randomUUID();
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
  const inviteLink = `${frontendUrl}/accept-invite?token=${token}`;

  // Store in Redis for 24 hours
  await getRedis().set(`invite:${token}`, JSON.stringify({ email, role }), 'EX', 24 * 3600);

  log.info('[users] Invite created', { email, role, token });

  await sendEmail({
    to: email,
    subject: 'You have been invited to Flow Accounts',
    html: `
      <h2>You're invited!</h2>
      <p>You've been invited to join Flow Accounts as <strong>${role}</strong>.</p>
      <p>Click the link below to set up your account (expires in 24 hours):</p>
      <p><a href="${inviteLink}">${inviteLink}</a></p>
    `,
  });

  await logAudit(req.user!.id, 'INVITE_USER', undefined, { email, role });

  return res.json({ ok: true });
});

export default router;
