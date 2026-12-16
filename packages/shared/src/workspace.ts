import { z } from 'zod';
export const ActivityInput = z.strictObject({
  route: z.enum([
    '/dashboard',
    '/profile',
    '/jobs',
    '/matches',
    '/applications',
    '/resumes',
    '/preferences',
    '/settings',
    '/billing',
    '/admin',
  ]),
  action: z.enum(['visit', 'search', 'filter', 'sync', 'match', 'import', 'assistant', 'settings']),
});
export const ActivityReport = z.strictObject({
  available: z.boolean(),
  total: z.number(),
  items: z.array(
    z.object({
      id: z.string(),
      email: z.string(),
      route: z.string(),
      action: z.string(),
      device: z.string(),
      createdAt: z.string(),
    }),
  ),
  routes: z.record(z.string(), z.number()),
  actions: z.record(z.string(), z.number()),
});
export const CoachRequest = z.strictObject({
  topic: z.enum(['prioritize', 'skills', 'prepare']),
  resumeId: z.uuid().optional(),
});
export const CoachResponse = z.strictObject({
  mode: z.enum(['guided', 'local']),
  reason: z.string(),
  title: z.string(),
  summary: z.string(),
  steps: z.array(z.string()),
  path: z.enum(['/jobs', '/resumes', '/matches', '/preferences']),
  jobId: z.string().optional(),
});
