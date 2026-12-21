import { backfillBatch } from './search.js';
import { disconnectPrisma } from '../../config/prisma.js';
try {
  let total = 0;
  for (;;) {
    const n = await backfillBatch();
    total += n;
    if (n < 200) break;
  }
  console.log('Indexed jobs', total);
} finally {
  await disconnectPrisma();
}
