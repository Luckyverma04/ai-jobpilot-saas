import { z } from 'zod';

const id = z.string().uuid();
const time = z.string().datetime();

// Phase 23A: Evidence Vault — analysis of public GitHub repositories.
export const ProjectAnalysisVersion = '1';

export const ProjectFactCategories = [
  'stack',
  'route',
  'middleware',
  'model',
  'relation',
  'auth',
  'cache',
  'queue',
  'docker',
  'ci',
  'deploy',
  'config',
  'testing',
] as const;
export const ProjectFactStatuses = ['IMPLEMENTED', 'SUGGESTED', 'ASSUMED'] as const;
export type ProjectFactStatus = (typeof ProjectFactStatuses)[number];

export const ProjectEvidenceSchema = z.strictObject({
  path: z.string().min(1).max(300),
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1),
  snippet: z.string().max(300),
});
export type ProjectEvidenceDto = z.infer<typeof ProjectEvidenceSchema>;

// IMPLEMENTED facts must carry evidence; SUGGESTED and ASSUMED facts must explain why instead.
export const ProjectFactSchema = z
  .strictObject({
    id: z.string().min(1).max(120),
    category: z.enum(ProjectFactCategories),
    label: z.string().min(1).max(160),
    detail: z.string().max(400),
    status: z.enum(ProjectFactStatuses),
    evidence: z.array(ProjectEvidenceSchema).max(5),
    reason: z.string().max(300).nullable(),
  })
  .refine((fact) => (fact.status === 'IMPLEMENTED' ? fact.evidence.length > 0 : !!fact.reason), {
    message: 'IMPLEMENTED facts need evidence; SUGGESTED and ASSUMED facts need a reason',
  });
export type ProjectFactDto = z.infer<typeof ProjectFactSchema>;

const factIds = z.array(z.string()).max(60);
export const ProjectSectionSchema = z.strictObject({
  title: z.string().max(120),
  summary: z.string().max(1500),
  factIds,
});
export type ProjectSectionDto = z.infer<typeof ProjectSectionSchema>;

export const ProjectViewsSchema = z.strictObject({
  overview: ProjectSectionSchema,
  requestLifecycle: z.array(
    z.strictObject({
      step: z.number().int().min(1),
      title: z.string().max(120),
      detail: z.string().max(400),
      factIds,
    }),
  ),
  dataModel: z.strictObject({
    models: z.array(
      z.strictObject({
        name: z.string().max(120),
        fields: z.array(z.string().max(120)).max(40),
        factId: z.string(),
      }),
    ),
    relations: z.array(
      z.strictObject({
        from: z.string().max(120),
        to: z.string().max(120),
        via: z.string().max(120),
        factId: z.string(),
      }),
    ),
  }),
  auth: ProjectSectionSchema,
  cachingAndQueues: ProjectSectionSchema,
  docker: ProjectSectionSchema,
  deployment: ProjectSectionSchema,
  risks: z.array(
    z.strictObject({
      title: z.string().max(160),
      detail: z.string().max(400),
      factId: z.string(),
    }),
  ),
});
export type ProjectViewsDto = z.infer<typeof ProjectViewsSchema>;

export const ProjectQuestionSchema = z.strictObject({
  id: z.string().min(1).max(120),
  question: z.string().max(400),
  difficulty: z.enum(['EASY', 'MEDIUM', 'HARD']),
  category: z.enum(ProjectFactCategories),
  kind: z.enum(['IMPLEMENTED', 'SUGGESTION']),
  evidenceRefs: z.array(z.string()).max(6),
  answerOutline: z.array(z.string().max(400)).max(8),
});
export type ProjectQuestionDto = z.infer<typeof ProjectQuestionSchema>;

export const ProjectStatsSchema = z.strictObject({
  fileCount: z.number().int().min(0),
  skippedCount: z.number().int().min(0),
  bytesStored: z.number().int().min(0),
  skipped: z.record(z.string(), z.number().int().min(0)),
});

export const ProjectAnalysisSchema = z.strictObject({
  facts: z.array(ProjectFactSchema),
  views: ProjectViewsSchema,
  questions: z.array(ProjectQuestionSchema).max(25),
  stats: ProjectStatsSchema,
});
export type ProjectAnalysisDto = z.infer<typeof ProjectAnalysisSchema>;

export const ProjectAiSummarySchema = z.strictObject({
  commitSha: z.string(),
  sections: z.array(
    z.strictObject({
      title: z.string().max(160),
      body: z.string().max(2000),
      factIds: z.array(z.string()).min(1).max(20),
    }),
  ),
});
export type ProjectAiSummaryDto = z.infer<typeof ProjectAiSummarySchema>;

export const ProjectRepositoryItemSchema = z.strictObject({
  visibility: z.enum(['PRIVATE', 'PUBLIC']).optional(),
  provider: z.enum(['GITHUB_APP', 'GITHUB_PUBLIC']).optional(),
  id,
  owner: z.string(),
  name: z.string(),
  displayName: z.string(),
  url: z.string(),
  defaultBranch: z.string(),
  commitSha: z.string(),
  status: z.enum(['READY', 'FAILED']),
  fileCount: z.number().int(),
  skippedCount: z.number().int(),
  bytesStored: z.number().int(),
  hasAiSummary: z.boolean(),
  analyzedAt: time,
  createdAt: time,
});
export type ProjectRepositoryItemDto = z.infer<typeof ProjectRepositoryItemSchema>;

export const ProjectRepositoryDetailSchema = ProjectRepositoryItemSchema.extend({
  analysis: ProjectAnalysisSchema,
  aiSummary: ProjectAiSummarySchema.nullable(),
});
export type ProjectRepositoryDetailDto = z.infer<typeof ProjectRepositoryDetailSchema>;

export const ConnectRepositorySchema = z.strictObject({ url: z.string().trim().min(1).max(300) });
export type ConnectRepositoryDto = z.infer<typeof ConnectRepositorySchema>;

export const RefreshRepositoryResponseSchema = z.strictObject({
  unchanged: z.boolean(),
  repository: ProjectRepositoryDetailSchema,
});
export type RefreshRepositoryResponseDto = z.infer<typeof RefreshRepositoryResponseSchema>;

export const AskRepositorySchema = z.strictObject({
  question: z.string().trim().min(3).max(500),
});
export type AskRepositoryDto = z.infer<typeof AskRepositorySchema>;

export const AskRepositoryResponseSchema = z.strictObject({
  status: z.enum(['GROUNDED', 'NOT_FOUND']),
  answer: z.string(),
  citations: z.array(ProjectEvidenceSchema),
  factIds: z.array(z.string()),
});
export type AskRepositoryResponseDto = z.infer<typeof AskRepositoryResponseSchema>;

export const ProjectAiSummaryResponseSchema = z.strictObject({
  mode: z.enum(['AI', 'DETERMINISTIC']),
  cached: z.boolean(),
  creditsCharged: z.number().int().min(0),
  sections: z.array(
    z.strictObject({
      title: z.string(),
      body: z.string(),
      factIds: z.array(z.string()),
    }),
  ),
});
export type ProjectAiSummaryResponseDto = z.infer<typeof ProjectAiSummaryResponseSchema>;

export const ProjectRepositoryListSchema = z.strictObject({
  github: z
    .object({ connected: z.boolean(), needsReauth: z.boolean(), installUrl: z.string().url() })
    .optional(),
  repositories: z.array(ProjectRepositoryItemSchema),
  limit: z.number().int(),
});
export type ProjectRepositoryListDto = z.infer<typeof ProjectRepositoryListSchema>;

export const GuideRepositorySchema = z.strictObject({
  projectRepositoryId: z.string().uuid().nullable(),
});
const proof = z.object({
  owner: z.string(),
  name: z.string(),
  commitSha: z.string(),
  repositoryId: z.string(),
  evidence: ProjectEvidenceSchema,
});
const technology = z.object({
  skill: z.string(),
  claims: z.array(z.string()),
  proofs: z.array(proof),
});
export const ConsistencySchema = z.object({
  repositories: z.number(),
  items: z.array(
    technology.extend({ status: z.enum(['SUPPORTED', 'UNSUPPORTED_CLAIM', 'UNCLAIMED_STRENGTH']) }),
  ),
});
export const KnowledgeGapsSchema = z.object({
  jobs: z.number(),
  gaps: z.array(
    z.object({
      skill: z.string(),
      count: z.number(),
      actions: z.array(z.string()),
      suggestion: z.string(),
    }),
  ),
  strengths: z.array(technology.extend({ count: z.number() })),
});
export const GitHubCallbackSchema = z.strictObject({
  code: z.string().min(1).max(512),
  state: z.string().max(200),
});
export const GitHubStartSchema = z.object({ url: z.string().url() });
export const GitHubChoicesSchema = z.object({
  repositories: z.array(z.string()),
  more: z.boolean(),
  nextInstallation: z.boolean(),
});
export const PrivateRepositorySchema = z.strictObject({
  fullName: z.string().regex(/^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9._-]{1,100}$/),
});
export type ConsistencyDto = z.infer<typeof ConsistencySchema>;
export type KnowledgeGapsDto = z.infer<typeof KnowledgeGapsSchema>;
