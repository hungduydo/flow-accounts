import prisma from '../utils/db';

type AuditAction =
  | 'LOGIN'
  | 'CONNECT_ACCOUNT'
  | 'DISCONNECT_ACCOUNT'
  | 'PUBLISH'
  | 'RETRY_PUBLISH'
  | 'INVITE_USER'
  | 'REMOVE_USER'
  | 'CHANGE_ROLE';

export async function logAudit(
  userId: string,
  action: AuditAction,
  targetId?: string,
  metadata?: Record<string, unknown>
) {
  await prisma.auditLog.create({
    data: { userId, action, targetId, metadata: (metadata ?? undefined) as object | undefined },
  });
}
