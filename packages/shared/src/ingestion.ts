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
/**
 * IST times the scheduler can honour. Each one has a daily cron entry in vercel.json, because the
 * free Vercel plan runs every entry at most once a day.
 */
export const ingestionTimes = ['08:00', '09:00', '12:00', '15:00', '18:00', '21:00'] as const;
const clock = z.enum(ingestionTimes);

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
  .strictObject({
    enabled: z.boolean().optional(),
    category: RecruitmentCategorySchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Nothing to update');
export type UpdateRecruitmentSourceDto = z.infer<typeof UpdateRecruitmentSourceSchema>;

export const SyncStatuses = ['RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED'] as const;
export const GmailStatuses = ['NOT_CONNECTED', 'CONNECTED', 'NEEDS_RECONNECT'] as const;
export const IngestionOverviewSchema = z.strictObject({
  /** False when the code is deployed but the database migration has not been applied. */
  databaseReady: z.boolean(),
  /** Whether OAuth tokens could be stored encrypted. */
  encryptionReady: z.boolean(),
  /** Whether the Google OAuth client is configured on the server. */
  oauthReady: z.boolean(),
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
  lastDigestAt: time.nullable(),
  /** The run in progress, or the reason the latest one failed. */
  run: z
    .strictObject({
      status: z.enum(SyncStatuses),
      errorCode: z.string().nullable(),
      sourceId: z.string().uuid().nullable(),
      emailsChecked: count,
      jobsAdded: count,
    })
    .nullable(),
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

export const GmailCallbackSchema = z.strictObject({
  state: z.string().min(1).max(200),
  code: z.string().min(1).max(2048),
});
export const GmailDisconnectSchema = z.strictObject({
  /** Also removes discovered companies, email references and private jobs that were not saved or applied to. */
  deleteData: z.boolean(),
});
export const SyncRequestSchema = z.strictObject({
  sourceId: z.string().uuid().optional(),
  /** Reads the whole "first scan" period again instead of only new email. */
  history: z.boolean().optional(),
});
export const SyncResultSchema = z.strictObject({
  status: z.enum(SyncStatuses),
  errorCode: z.string().nullable(),
  /** Above zero: send the same request again to continue. */
  remaining: count,
  retryInSeconds: count,
  emailsChecked: count,
  jobsAdded: count,
});
export type SyncResultDto = z.infer<typeof SyncResultSchema>;
export const DigestResultSchema = z.strictObject({
  status: z.enum(['SENT', 'NOTHING_NEW', 'FAILED', 'BUSY']),
  jobs: count,
});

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
  experience: z.string().nullable(),
  skills: z.array(z.string()),
  deadline: time.nullable(),
  confidence: z.number().int(),
  loginRequired: z.boolean(),
  /** Compared with the administrator's resume. Empty until the job is scored. */
  matchedSkills: z.array(z.string()),
  missingSkills: z.array(z.string()),
  matchScore: z.number().nullable(),
  closed: z.boolean(),
  /** When the latest alert that mentioned the job arrived. */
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
      status: z.enum(SyncStatuses).nullable(),
      summary: z.string(),
    }),
  ),
});
