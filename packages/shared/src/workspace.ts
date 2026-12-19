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
    '/interview',
    '/interview/questions',
    '/interview/jobs',
    '/interview/library',
    '/interview/projects',
    '/interview/mock',
  ]),
  action: z.enum([
    'visit',
    'search',
    'filter',
    'sync',
    'match',
    'import',
    'assistant',
    'settings',
    'INTERVIEW_DASHBOARD_VIEWED',
    'INTERVIEW_PROFILE_CREATED',
    'INTERVIEW_PROFILE_UPDATED',
    'INTERVIEW_PROFILE_DELETED',
    'INTERVIEW_PROFILE_ANALYZED',
    'INTERVIEW_CORRECTIONS_SAVED',
    'INTERVIEW_QUESTIONS_GENERATED',
    'INTERVIEW_QUESTION_UPDATED',
    'INTERVIEW_JOB_PREP_VIEWED',
    'INTERVIEW_JOB_MANUAL_CREATED',
    'INTERVIEW_RAG_DOCUMENT_ADDED',
    'INTERVIEW_RAG_SEARCHED',
    'INTERVIEW_RAG_DELETED',
    'INTERVIEW_RAG_REINDEXED',
    'INTERVIEW_PROJECT_GUIDE_SAVED',
    'INTERVIEW_PROJECT_GUIDE_DELETED',
    'INTERVIEW_MOCK_STARTED',
    'INTERVIEW_MOCK_TURN_SUBMITTED',
    'INTERVIEW_MOCK_PAUSED',
    'INTERVIEW_MOCK_RESUMED',
    'INTERVIEW_MOCK_COMPLETED',
    'INTERVIEW_MOCK_DELETED',
    'INTERVIEW_ANSWER_EVALUATED',
    'INTERVIEW_ANSWER_RETRIED',
  ]),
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
export const FootprintBucket = z.strictObject({
  label: z.string(),
  count: z.number().int().nonnegative(),
});
export const FootprintDailyPoint = z.strictObject({
  date: z.string(),
  events: z.number().int().nonnegative(),
  activeUsers: z.number().int().nonnegative(),
});
export const AdminFootprintReport = z.strictObject({
  available: z.boolean(),
  days: z.number().int().min(1).max(30),
  totalEvents: z.number().int().nonnegative(),
  activeUsers: z.number().int().nonnegative(),
  routes: z.array(FootprintBucket),
  actions: z.array(FootprintBucket),
  devices: z.array(FootprintBucket),
  daily: z.array(FootprintDailyPoint),
});
export type AdminFootprintDto = z.infer<typeof AdminFootprintReport>;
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
