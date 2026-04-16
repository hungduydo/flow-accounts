/**
 * Seed script — creates the first admin user for local development.
 * Run with: npm run db:seed --workspace=backend
 */
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import prisma from './utils/db';

async function main() {
  const email = process.env.SEED_EMAIL || 'admin@flowaccounts.local';
  const password = process.env.SEED_PASSWORD || 'changeme123';
  const name = 'Admin';

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`User ${email} already exists.`);
    return;
  }

  const hashed = await bcrypt.hash(password, 12);
  const user = await prisma.user.create({
    data: { email, password: hashed, name, role: 'ADMIN' },
  });

  console.log(`Created admin user: ${user.email} (password: ${password})`);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
