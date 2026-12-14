import { z } from 'zod';
import { MatchCandidateJobsRequestSchema } from './matching.js';
import {
  GenerateApplicationPackageSchema,
  TriggerBrowserApplySchema,
  AutomationTaskSchema,
} from './applications.js';
export enum QueueName {
  JOB_SYNC = 'JOB_SYNC',
  JOB_MATCHING = 'JOB_MATCHING',
  APPLICATION_PREP = 'APPLICATION_PREP',
  BROWSER_AUTOMATION = 'BROWSER_AUTOMATION',
}
export enum QueueJobState {
  WAITING = 'WAITING',
  ACTIVE = 'ACTIVE',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  DELAYED = 'DELAYED',
  PAUSED = 'PAUSED',
}
export const EnqueueJobSyncSchema = z.strictObject({ sourceId: z.string().uuid().optional() });
export const EnqueueMatchingSchema = MatchCandidateJobsRequestSchema;
export const EnqueueApplicationPrepSchema = GenerateApplicationPackageSchema;
export const EnqueueBrowserAutomationSchema = TriggerBrowserApplySchema;
export type EnqueueJobSyncDto = z.infer<typeof EnqueueJobSyncSchema>;
export type EnqueueMatchingDto = z.infer<typeof EnqueueMatchingSchema>;
export type EnqueueApplicationPrepDto = z.infer<typeof EnqueueApplicationPrepSchema>;
export type EnqueueBrowserAutomationDto = z.infer<typeof EnqueueBrowserAutomationSchema>;
export const QueueReceiptSchema = z.strictObject({
  queue: z.enum(QueueName),
  taskId: z.string().uuid(),
  jobId: z.string(),
  deduplicated: z.boolean(),
});
export type QueueReceiptDto = z.infer<typeof QueueReceiptSchema>;
export const QueueStatusSchema = z.strictObject({
  redisConnected: z.boolean(),
  workersEnabled: z.boolean(),
  queues: z.array(
    z.strictObject({
      name: z.enum(QueueName),
      counts: z.record(z.enum(QueueJobState), z.number().int().nonnegative()),
    }),
  ),
  tasks: z.array(AutomationTaskSchema),
});
export type QueueStatusDto = z.infer<typeof QueueStatusSchema>;
