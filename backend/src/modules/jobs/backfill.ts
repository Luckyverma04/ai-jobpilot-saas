import { backfillBatch, backfillDeadlineBatch } from './search.js';
import { backfillIndiaFieldsBatch } from './indiaFields.js';
import { disconnectPrisma } from '../../config/prisma.js';
try {
  let total = 0;
  for (;;) {
    const n = await backfillBatch();
    total += n;
    if (n < 200) break;
  }
  console.log('Indexed jobs', total);
  let cursor: string | null = null;
  for (;;) {
    const page: { count: number; last: string | null } = await backfillDeadlineBatch(cursor);
    if (page.count < 200 || !page.last) break;
    cursor = page.last;
  }
  let indiaCursor: string | null = null;
  for (;;) {
    const page = await backfillIndiaFieldsBatch({ after: indiaCursor, limit: 200 });
    if (!page.hasMore || !page.last) break;
    indiaCursor = page.last;
  }
} finally {
  await disconnectPrisma();
}
