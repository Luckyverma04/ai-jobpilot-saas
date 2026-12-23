import { PrismaClient } from '@prisma/client';

const envName = process.argv.find((a) => a.startsWith('--env='))?.slice(6) || 'PROD_DIRECT_URL';
const url = process.env[envName];

if (!url) {
  console.error(`Database URL environment variable "${envName}" is not set.`);
  process.exit(1);
}

const prisma = new PrismaClient({ datasourceUrl: url });
try {
  const rows = await prisma.$queryRaw`SELECT current_setting('server_version') AS version`;
  const rawVersion = String(rows?.[0]?.version ?? '');
  const majorMatch = /^(\d+)/.exec(rawVersion.trim());
  if (!majorMatch) {
    console.error(`Unable to determine PostgreSQL server major version from "${rawVersion}".`);
    process.exit(1);
  }
  process.stdout.write(majorMatch[1]);
} catch (err) {
  const message = err instanceof Error ? err.message.split('\n')[0] : 'Database query failed';
  console.error(`Failed to inspect PostgreSQL server version: ${message}`);
  process.exit(1);
} finally {
  await prisma.$disconnect();
}
