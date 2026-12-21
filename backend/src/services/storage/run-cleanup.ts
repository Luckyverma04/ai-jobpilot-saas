import { disconnectPrisma } from '../../config/prisma.js';
import { db } from '../../modules/auth/session.js';
import { drainStorage } from './cleanup.js';

try {
  const result = await drainStorage(db());
  console.log('Storage cleanup', result);
  if (result.failed) process.exitCode = 1;
} catch {
  console.error('Storage cleanup could not run');
  process.exitCode = 1;
} finally {
  await disconnectPrisma();
}
