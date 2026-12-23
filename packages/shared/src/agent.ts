import { privacyReasonField } from './privacy.js';
import { z } from 'zod';

export const AgentIntent = z.enum([
  'FIND_JOBS',
  'EXPLAIN_MATCH_SCORES',
  'SKILLS_TO_LEARN',
  'WEEKLY_PLAN',
  'DAILY_PLAN',
  'RESUME_ADVICE',
  'INTERVIEW_PREP',
  'EXPLAIN_MY_PROJECT',
  'APPLICATION_STATUS',
  'GENERAL',
]);
export type AgentIntent = z.infer<typeof AgentIntent>;

export const AgentMessageRole = z.enum(['USER', 'ASSISTANT', 'TOOL']);
export type AgentMessageRole = z.infer<typeof AgentMessageRole>;

export const AgentEngine = z.enum(['DETERMINISTIC', 'AI']);
export type AgentEngine = z.infer<typeof AgentEngine>;

export const AgentCitationType = z.enum([
  'JOB',
  'RESUME',
  'APPLICATION',
  'REPOSITORY',
  'INTERVIEW',
  'PROFILE',
]);
export type AgentCitationType = z.infer<typeof AgentCitationType>;

export const AgentCitationSchema = z.strictObject({
  type: AgentCitationType,
  id: z.string().min(1).max(128),
  label: z.string().min(1).max(200),
  path: z.string().max(240).optional(),
});
export type AgentCitationDto = z.infer<typeof AgentCitationSchema>;

export const AgentActionType = z.enum([
  'SAVE_JOB',
  'HIDE_JOB',
  'CREATE_APPLICATION',
  'ADD_NOTE',
  'CREATE_SAVED_SEARCH',
  'FOLLOW_COMPANY',
  'CREATE_REMINDER',
]);
export type AgentActionType = z.infer<typeof AgentActionType>;

export const AgentActionStatus = z.enum(['PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED']);
export type AgentActionStatus = z.infer<typeof AgentActionStatus>;

export const AgentPendingActionSchema = z.strictObject({
  id: z.string().uuid(),
  conversationId: z.string().uuid(),
  type: AgentActionType,
  title: z.string().min(1).max(160),
  description: z.string().min(1).max(400),
  payload: z.record(z.string(), z.unknown()),
  status: AgentActionStatus,
  result: z.record(z.string(), z.unknown()).nullable(),
  expiresAt: z.string().datetime(),
  confirmedAt: z.string().datetime().nullable(),
  cancelledAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type AgentPendingActionDto = z.infer<typeof AgentPendingActionSchema>;

export const AgentMemoryKind = z.enum(['PREFERENCE', 'GOAL', 'FACT', 'CONSTRAINT']);
export type AgentMemoryKind = z.infer<typeof AgentMemoryKind>;

export const AgentMemorySource = z.enum(['USER', 'AGENT_SUGGESTED']);
export type AgentMemorySource = z.infer<typeof AgentMemorySource>;

export const AgentSuggestedMemorySchema = z.strictObject({
  kind: AgentMemoryKind,
  text: z.string().trim().min(2).max(300),
});
export type AgentSuggestedMemoryDto = z.infer<typeof AgentSuggestedMemorySchema>;

export const AgentMemorySchema = z.strictObject({
  id: z.string().uuid(),
  kind: AgentMemoryKind,
  text: z.string().min(1).max(300),
  source: AgentMemorySource,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type AgentMemoryDto = z.infer<typeof AgentMemorySchema>;

export const CreateAgentMemorySchema = z.strictObject({
  kind: AgentMemoryKind.default('PREFERENCE'),
  text: z.string().trim().min(2).max(300),
  source: AgentMemorySource.default('USER'),
});
export type CreateAgentMemoryInput = z.infer<typeof CreateAgentMemorySchema>;

export const UpdateAgentMemorySchema = z
  .strictObject({
    kind: AgentMemoryKind.optional(),
    text: z.string().trim().min(2).max(300).optional(),
  })
  .refine((v) => v.kind !== undefined || v.text !== undefined, 'Provide a field to update');
export type UpdateAgentMemoryInput = z.infer<typeof UpdateAgentMemorySchema>;

export const AgentSettingsSchema = z.strictObject({
  memoryEnabled: z.boolean(),
  memoryCount: z.number().int().nonnegative(),
  maxMemories: z.number().int().positive(),
  aiAvailable: z.boolean(),
  aiDailyUsed: z.number().int().nonnegative(),
  aiDailyLimit: z.number().int().nonnegative(),
  aiCreditsRemaining: z.number().int().nonnegative(),
  aiCreditCost: z.number().int().nonnegative(),
  privacyReason: privacyReasonField,
});
export type AgentSettingsDto = z.infer<typeof AgentSettingsSchema>;

export const UpdateAgentSettingsSchema = z.strictObject({
  memoryEnabled: z.boolean(),
});

export const AgentConversationSchema = z.strictObject({
  id: z.string().uuid(),
  title: z.string().min(1).max(120),
  archivedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type AgentConversationDto = z.infer<typeof AgentConversationSchema>;

export const CreateAgentConversationSchema = z.strictObject({
  title: z.string().trim().min(1).max(120).optional(),
});

export const UpdateAgentConversationSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(120).optional(),
    archived: z.boolean().optional(),
  })
  .refine((v) => v.title !== undefined || v.archived !== undefined, 'Provide a field to update');

export const AgentMessageSchema = z.strictObject({
  id: z.string().uuid(),
  conversationId: z.string().uuid(),
  role: AgentMessageRole,
  content: z.string(),
  fromData: z.string().nullable(),
  suggestion: z.string().nullable(),
  citations: z.array(AgentCitationSchema),
  actions: z.array(AgentPendingActionSchema),
  suggestedMemories: z.array(AgentSuggestedMemorySchema),
  intent: AgentIntent.nullable(),
  engine: AgentEngine,
  tokens: z.number().int().nonnegative().nullable(),
  createdAt: z.string().datetime(),
});
export type AgentMessageDto = z.infer<typeof AgentMessageSchema>;

export const AgentMessagesPageSchema = z.strictObject({
  conversation: AgentConversationSchema,
  items: z.array(AgentMessageSchema),
  nextCursor: z.string().uuid().nullable(),
});
export type AgentMessagesPageDto = z.infer<typeof AgentMessagesPageSchema>;

export const SendAgentMessageSchema = z.strictObject({
  text: z.string().trim().min(1).max(2000),
  useAi: z.boolean().optional(),
});
export type SendAgentMessageInput = z.infer<typeof SendAgentMessageSchema>;

export const SendAgentMessageResponseSchema = z.strictObject({
  conversation: AgentConversationSchema,
  userMessage: AgentMessageSchema,
  message: AgentMessageSchema,
  citations: z.array(AgentCitationSchema),
  proposedActions: z.array(AgentPendingActionSchema),
  suggestedMemories: z.array(AgentSuggestedMemorySchema),
  engine: AgentEngine,
  aiFallbackReason: z.string().nullable().optional(),
  privacyReason: privacyReasonField,
});
export type SendAgentMessageResponseDto = z.infer<typeof SendAgentMessageResponseSchema>;

export const ConfirmAgentActionResponseSchema = z.strictObject({
  action: AgentPendingActionSchema,
  message: z.string(),
});
export type ConfirmAgentActionResponseDto = z.infer<typeof ConfirmAgentActionResponseSchema>;

export const AgentPlanItemSchema = z.strictObject({
  id: z.string(),
  category: z.enum(['MATCH', 'FOLLOW_UP', 'INTERVIEW', 'RESUME', 'SKILL', 'SEARCH', 'PROFILE']),
  priority: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  title: z.string(),
  detail: z.string(),
  path: z.string(),
  citation: AgentCitationSchema.optional(),
});
export type AgentPlanItemDto = z.infer<typeof AgentPlanItemSchema>;

export const AgentPlanSchema = z.strictObject({
  period: z.enum(['day', 'week']),
  dateKey: z.string(),
  cached: z.boolean(),
  items: z.array(AgentPlanItemSchema),
});
export type AgentPlanDto = z.infer<typeof AgentPlanSchema>;

export const AgentRoadmapStepSchema = z.strictObject({
  order: z.number().int().min(1),
  skill: z.string(),
  status: z.enum(['HAVE', 'PARTIAL', 'MISSING']),
  demandCount: z.number().int().nonnegative(),
  evidenceNote: z.string(),
  learningStep: z.string(),
  projectIdea: z.string(),
  isSuggestion: z.literal(true),
});

export const AgentRoadmapSchema = z.strictObject({
  targetRole: z.string(),
  readinessPct: z.number().int().min(0).max(100),
  summary: z.string(),
  steps: z.array(AgentRoadmapStepSchema),
  disclaimer: z.string(),
});
export type AgentRoadmapDto = z.infer<typeof AgentRoadmapSchema>;

export const AgentStarterPromptSchema = z.strictObject({
  id: z.string(),
  label: z.string(),
  prompt: z.string(),
  intent: AgentIntent,
});
export type AgentStarterPromptDto = z.infer<typeof AgentStarterPromptSchema>;
