import { PrismaClient } from '@prisma/client';
import { env } from './env.js';

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

/**
 * Returns the shared PrismaClient instance when DATABASE_URL is configured.
 * Returns null in development/test before a Neon/PostgreSQL URL is added.
 */
export function getPrismaClient(): PrismaClient | null {
  if (!env.isDatabaseConfigured) {
    return null;
  }

  if (!globalForPrisma.prisma) {
    globalForPrisma.prisma = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  }

  return globalForPrisma.prisma;
}

export async function disconnectPrisma(): Promise<void> {
  if (globalForPrisma.prisma) {
    await globalForPrisma.prisma.$disconnect();
    globalForPrisma.prisma = undefined;
  }
}
