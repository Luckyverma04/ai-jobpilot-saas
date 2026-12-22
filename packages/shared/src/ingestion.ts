import { z } from 'zod';

/** ISO weekday numbers: 1 is Monday. */
export const weekdayNames = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;
export const historyDayOptions = [7, 30, 90] as const;
export const defaultDigestRoles = [
  'Full Stack Developer',
  'MERN Stack Developer',
  'Software Engineer',
  'Software Development Engineer',
  'Python Developer',
  'Backend Developer',
  'Frontend Developer',
  'AI Engineer',
  'AI Integration Developer',
  'Graduate Engineer Trainee',
  'Software Intern',
];

const count = z.number().int().nonnegative();
const time = z.string().datetime();
const weekday = z.number().int().min(1).max(7);
// The scheduler wakes every 15 minutes at best, so other times could not be honoured.
const clock = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):(?:00|15|30|45)$/, 'Use a time on the quarter hour, such as 08:00');

export const IngestionSettingsSchema = z.strictObject({
  syncPaused: z.boolean(),
  syncDays: z
    .array(weekday)
    .min(1, 'Choose at least one day')
    .max(7)
    .transform((days) => [...new Set(days)].sort((a, b) => a - b)),
  syncTime: clock,
  historyDays: z.union([z.literal(7), z.literal(30), z.literal(90)]),
  retentionDays: z.number().int().min(30).max(365),
  digestEnabled: z.boolean(),
  digestDay: weekday,
  digestTime: clock,
  /** Null sends the digest to the administrator's own account email. */
  digestRecipient: z.email().max(320).nullable(),
  digestRoles: z.array(z.string().trim().min(2).max(80)).min(1, 'Add at least one role').max(30),
});
export type IngestionSettingsDto = z.infer<typeof IngestionSettingsSchema>;
export const UpdateIngestionSettingsSchema = IngestionSettingsSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  'Nothing to update',
);
export type UpdateIngestionSettingsDto = z.infer<typeof UpdateIngestionSettingsSchema>;
export const defaultIngestionSettings: IngestionSettingsDto = {
  syncPaused: false,
  syncDays: [1, 4],
  syncTime: '08:00',
  historyDays: 90,
  retentionDays: 90,
  digestEnabled: true,
  digestDay: 1,
  digestTime: '08:00',
  digestRecipient: null,
  digestRoles: defaultDigestRoles,
};

export const RecruitmentCategories = [
  'CONFIRMED_ALERTS',
  'POSSIBLE',
  'REGISTRATION',
  'APPLICATION_UPDATES',
] as const;
export const RecruitmentCategorySchema = z.enum(RecruitmentCategories);
export type RecruitmentCategoryDto = z.infer<typeof RecruitmentCategorySchema>;

export const RecruitmentSourceSchema = z.strictObject({
  id: z.string().uuid(),
  companyName: z.string(),
  senderEmail: z.string(),
  senderDomain: z.string(),
  category: RecruitmentCategorySchema,
  reviewed: z.boolean(),
  enabled: z.boolean(),
  alertEmails: count,
  jobs: count,
  /** Null until job links have been checked. */
  directLinks: z.boolean().nullable(),
  /** Average days between alerts. Null when there are fewer than three to compare. */
  averageGapDays: z.number().nonnegative().nullable(),
  lastEmailAt: time.nullable(),
  lastSyncedAt: time.nullable(),
});
export type RecruitmentSourceDto = z.infer<typeof RecruitmentSourceSchema>;
export const UpdateRecruitmentSourceSchema = z
  .strictObject({ enabled: z.boolean().optional(), category: RecruitmentCategorySchema.optional() })
  .refine((value) => Object.keys(value).length > 0, 'Nothing to update');
export type UpdateRecruitmentSourceDto = z.infer<typeof UpdateRecruitmentSourceSchema>;

export const GmailStatuses = ['NOT_CONNECTED', 'CONNECTED', 'NEEDS_RECONNECT'] as const;
export const IngestionOverviewSchema = z.strictObject({
  /** False when the code is deployed but the database migration has not been applied. */
  databaseReady: z.boolean(),
  /** Whether OAuth tokens could be stored encrypted. */
  encryptionReady: z.boolean(),
  gmail: z.strictObject({
    status: z.enum(GmailStatuses),
    emailAddress: z.string().nullable(),
    connectedAt: time.nullable(),
  }),
  settings: IngestionSettingsSchema,
  accountEmail: z.string(),
  /** The next configured slot, or null when paused or not connected. */
  nextSyncAt: time.nullable(),
  nextDigestAt: time.nullable(),
  lastSyncAt: time.nullable(),
  totals: z.strictObject({
    jobs: count,
    jobsThisWeek: count,
    alertCompanies: count,
    emailsProcessed: count,
    emailsFailed: count,
    duplicatesPrevented: count,
  }),
  sources: z.array(RecruitmentSourceSchema),
});
export type IngestionOverviewDto = z.infer<typeof IngestionOverviewSchema>;

export const ExtractedJobsQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  q: z.string().trim().max(120).default(''),
  sourceId: z.string().uuid().optional(),
});
export type ExtractedJobsQuery = z.infer<typeof ExtractedJobsQuerySchema>;
export const ExtractedJobSchema = z.strictObject({
  id: z.string().uuid(),
  title: z.string(),
  companyName: z.string().nullable(),
  location: z.string().nullable(),
  applyUrl: z.string(),
  externalJobId: z.string().nullable(),
  confidence: z.number().int(),
  loginRequired: z.boolean(),
  matchScore: z.number().nullable(),
  closed: z.boolean(),
  foundAt: time,
});
export type ExtractedJobDto = z.infer<typeof ExtractedJobSchema>;
export const ExtractedJobsPageSchema = z.strictObject({
  items: z.array(ExtractedJobSchema),
  total: count,
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
});

export const IngestionActivitySchema = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.string().uuid(),
      at: time,
      kind: z.enum(['SYNC', 'ADMIN']),
      status: z.enum(['RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED']).nullable(),
      summary: z.string(),
    }),
  ),
});
