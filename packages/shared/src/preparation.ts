import { z } from 'zod';

const date = z.iso.date();
export const planRequest = z
  .strictObject({
    profileId: z.uuid(),
    jobId: z.uuid().optional(),
    days: z.union([z.literal(3), z.literal(7), z.literal(14), z.literal(30)]).optional(),
    targetDate: date.optional(),
    timezone: z
      .string()
      .min(1)
      .max(80)
      .refine((v) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: v });
          return true;
        } catch {
          return false;
        }
      }),
    minutes: z.number().int().min(10).max(180),
    reminders: z.boolean(),
    version: z.number().int().nonnegative(),
  })
  .refine(
    (v) => Boolean(v.days) !== Boolean(v.targetDate),
    'Choose a duration or an interview date',
  );
export const planUpdate = z.intersection(
  z.object({ version: z.number().int().positive() }),
  z.union([
    z.strictObject({ version: z.number(), reminders: z.boolean() }),
    z.strictObject({ version: z.number(), taskId: z.uuid(), done: z.boolean() }),
    z.strictObject({ version: z.number(), taskId: z.uuid(), date }),
  ]),
);
export const studyTask = z.strictObject({
  id: z.uuid(),
  date,
  topic: z.string(),
  objective: z.string(),
  minutes: z.number().int().positive(),
  priority: z.enum(['High', 'Normal']),
  question: z.string(),
  done: z.boolean(),
  resource: z.string().startsWith('/interview/'),
});
export const studyPlan = z.strictObject({
  profileId: z.uuid(),
  targetDate: date,
  timezone: z.string(),
  reminders: z.boolean(),
  version: z.number().int(),
  tasks: studyTask.array().max(90),
});
export const planWorkspace = z.strictObject({
  plan: studyPlan.nullable(),
  jobs: z.array(z.object({ id: z.uuid(), title: z.string(), company: z.string() })),
});
export const reviewRequest = z.strictObject({
  requestId: z.uuid(),
  exerciseId: z.string().regex(/^[a-z-]{1,50}$/),
  answer: z.string().trim().min(1).max(12000),
});
export const practiceReview = z.object({
  strengths: z.array(z.string()),
  missingConcepts: z.array(z.string()),
  suggestedImprovements: z.array(z.string()),
  incorrectClaims: z.array(z.string()),
  score: z.number(),
  dimensions: z.array(z.object({ name: z.string(), covered: z.boolean() })),
});
export const practiceAttempt = reviewRequest.extend({
  createdAt: z.iso.datetime(),
  review: practiceReview,
});
export type StudyTask = z.infer<typeof studyTask>;
export type StudyPlan = z.infer<typeof studyPlan>;
export type PlanRequest = z.infer<typeof planRequest>;
export type PlanUpdate = z.infer<typeof planUpdate>;
export type PracticeAttempt = z.infer<typeof practiceAttempt>;
export const reminderTitle = 'Interview study reminder';
