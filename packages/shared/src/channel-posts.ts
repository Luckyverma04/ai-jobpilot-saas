import { z } from 'zod';

/** Identifies the shared source that holds admin-reviewed channel posts. It is never requested. */
export const CHANNEL_POSTS_URL = 'https://channel-posts.invalid/';
export const CHANNEL_POSTS_MAX_LINKS = 20;

const date = z.string().datetime().nullable();
export const ChannelJobSchema = z.strictObject({
  title: z.string().trim().min(1).max(240),
  companyName: z.string().trim().min(1).max(160),
  location: z.string().trim().max(240).nullable(),
  // 20 jobs of this size stay below the API body limit.
  description: z.string().trim().min(30).max(30000),
  applyUrl: z.string().trim().url().max(4096),
  postedAt: date,
  applicationDeadline: date,
});
export const ChannelPreviewRequestSchema = z.strictObject({
  text: z.string().trim().min(1).max(50000),
});
export const ChannelPreviewItemSchema = z.strictObject({
  status: z.enum(['READY', 'NEEDS_DETAILS', 'DUPLICATE', 'CLOSED']),
  message: z.string().nullable(),
  /** The part of the pasted message that belongs to this link. */
  postText: z.string(),
  title: z.string(),
  companyName: z.string(),
  location: z.string().nullable(),
  description: z.string(),
  applyUrl: z.string(),
  postedAt: date,
  applicationDeadline: date,
  riskLevel: z.string().nullable(),
  riskReasons: z.array(z.string()),
});
export const ChannelPreviewResultSchema = z.strictObject({
  items: z.array(ChannelPreviewItemSchema),
  ignoredLinks: z.number().int().nonnegative(),
  omittedLinks: z.number().int().nonnegative(),
});
export const ChannelPublishRequestSchema = z.strictObject({
  jobs: z.array(ChannelJobSchema).min(1).max(CHANNEL_POSTS_MAX_LINKS),
});
export const ChannelPublishResultSchema = z.strictObject({
  added: z.number().int().nonnegative(),
  refreshed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});
export type ChannelJobDto = z.infer<typeof ChannelJobSchema>;
export type ChannelPreviewItemDto = z.infer<typeof ChannelPreviewItemSchema>;
