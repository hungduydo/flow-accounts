import { Router } from 'express';
import prisma from '../utils/db';
import { authenticate, requireRole } from '../middleware/auth';

const router = Router();

// GET /api/audit — admin only
router.get('/', authenticate, requireRole('ADMIN'), async (req, res) => {
  const page = parseInt(req.query.page as string) || 1;
  const limit = Math.min(parseInt(req.query.limit as string) || 50, 100);

  const [logs, total] = await Promise.all([
    prisma.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        user: { select: { id: true, email: true, name: true } },
      },
    }),
    prisma.auditLog.count(),
  ]);

  return res.json({ logs, total, page, limit });
});

export default router;
