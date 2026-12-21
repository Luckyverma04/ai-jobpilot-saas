import { z } from 'zod';
import {
  AnalyzeInterviewProfileRequestSchema,
  AnalyzeStarRequestSchema,
  CompanyPrepResponseSchema,
  CreateInterviewEventSchema,
  CreateInterviewSessionResponseSchema,
  CreateInterviewSessionSchema,
  CreateKnowledgeDocumentSchema,
  DueReviewsResponseSchema,
  EvaluateQuestionRequestSchema,
  EvaluateTurnRequestSchema,
  EvaluateTurnResponseSchema,
  GenerateInterviewQuestionsSchema,
  GenerateJobPrepResponseSchema,
  GenerateProjectDeepDiveRequestSchema,
  GenerateProjectDeepDiveResponseSchema,
  GradeReviewRequestSchema,
  GradeReviewResponseSchema,
  InterviewDashboardResponseSchema,
  InterviewEventDtoSchema,
  InterviewEventPlanResponseSchema,
  InterviewEventsListResponseSchema,
  InterviewJobPrepReportSchema,
  InterviewPaginatedQuestionsSchema,
  InterviewPaginatedQuestionSetsSchema,
  InterviewPaginatedSessionsSchema,
  InterviewProfileListResponseSchema,
  InterviewQuestionGenerateResponseSchema,
  InterviewSessionDetailSchema,
  KnowledgeDocumentDtoSchema,
  KnowledgeLibraryListResponseSchema,
  KnowledgeSearchRequestSchema,
  KnowledgeSearchResponseSchema,
  ManualJobPrepResponseSchema,
  ProjectDeepDiveListResponseSchema,
  ReadinessTrendResponseSchema,
  RevisionScheduleResponseSchema,
  StarAnalysisSchema,
  SubmitInterviewAnswerResponseSchema,
  SubmitInterviewAnswerSchema,
  UpdateInterviewEventSchema,
  type AnalyzeInterviewProfileRequestDto,
  type AnalyzeStarRequestDto,
  type CreateInterviewEventDto,
  type CreateInterviewSessionDto,
  type CreateKnowledgeDocumentDto,
  type EvaluateQuestionRequestDto,
  type EvaluateTurnRequestDto,
  type GenerateInterviewQuestionsDto,
  type GenerateJobPrepRequestDto,
  type GenerateProjectDeepDiveRequestDto,
  type GradeReviewRequestDto,
  type InterviewProfileCreateDto,
  type InterviewProfileUpdateDto,
  type InterviewQuestionsListQueryDto,
  type InterviewUserCorrectionsDto,
  type KnowledgeSearchRequestDto,
  type KnowledgeVisibility,
  type ManualJobPrepRequestDto,
  type SubmitInterviewAnswerDto,
  type UpdateInterviewEventDto,
  type UpdateInterviewQuestionStateDto,
} from '@jobpilot/shared';
import { getPublicInterviewFeatures } from './interview.policy.js';
import * as repository from './interview.repository.js';
import * as knowledgeRepo from './knowledge.repository.js';
import * as projectRepo from './project.repository.js';
import * as sessionRepo from './session.repository.js';
import * as evaluationRepo from './evaluation.repository.js';
import * as coaching from './coaching.js';
import * as reviewsRepo from './spaced-repetition.js';
import * as eventsRepo from './events.js';
import * as readinessRepo from './readiness.js';

export const uuidParam = z.uuid('Invalid resource identifier.');

export async function features() {
  return getPublicInterviewFeatures();
}

export async function dashboard(userId: string, userAgent?: string) {
  const data = await repository.getDashboardSummary(userId);
  await repository.recordInterviewActivity(userId, 'INTERVIEW_DASHBOARD_VIEWED', userAgent);
  return InterviewDashboardResponseSchema.parse({
    features: getPublicInterviewFeatures(),
    ...data,
  });
}

export async function profiles(userId: string) {
  const [list, resumes] = await Promise.all([
    repository.listProfiles(userId),
    repository.listResumeOptions(userId),
  ]);
  return InterviewProfileListResponseSchema.parse({
    features: getPublicInterviewFeatures(),
    profiles: list,
    resumes,
  });
}

export async function createProfile(
  userId: string,
  input: InterviewProfileCreateDto,
  userAgent?: string,
) {
  const created = await repository.createProfile(userId, input);
  await repository.recordInterviewActivity(userId, 'INTERVIEW_PROFILE_CREATED', userAgent);
  return created;
}

export async function updateProfile(
  userId: string,
  profileId: string,
  input: InterviewProfileUpdateDto,
  userAgent?: string,
) {
  const updated = await repository.updateProfile(userId, profileId, input);
  await repository.recordInterviewActivity(userId, 'INTERVIEW_PROFILE_UPDATED', userAgent);
  return updated;
}

export async function deleteProfile(userId: string, profileId: string, userAgent?: string) {
  const removed = await repository.deleteProfile(userId, profileId);
  await repository.recordInterviewActivity(userId, 'INTERVIEW_PROFILE_DELETED', userAgent);
  return removed;
}

export async function analyzeProfile(
  userId: string,
  input: AnalyzeInterviewProfileRequestDto,
  userAgent?: string,
) {
  const result = await repository.analyzeProfile(userId, input);
  await repository.recordInterviewActivity(userId, 'INTERVIEW_PROFILE_ANALYZED', userAgent);
  return result;
}

export async function saveCorrections(
  userId: string,
  profileId: string,
  corrections: InterviewUserCorrectionsDto,
  userAgent?: string,
) {
  const updated = await repository.saveUserCorrections(userId, profileId, corrections);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_CORRECTIONS_SAVED',
    userAgent,
  );
  return updated;
}

export async function questionSets(userId: string, page: number, limit: number) {
  const data = await repository.listQuestionSets(userId, page, limit);
  return InterviewPaginatedQuestionSetsSchema.parse(data);
}

export async function sessions(userId: string, page: number, limit: number) {
  const data = await repository.listSessions(userId, page, limit);
  return InterviewPaginatedSessionsSchema.parse(data);
}

export async function sessionDetail(userId: string, sessionId: string) {
  return repository.getSessionDetail(userId, sessionId);
}

export async function generateQuestions(
  userId: string,
  input: GenerateInterviewQuestionsDto,
  idempotencyKey?: string,
  userAgent?: string,
) {
  const result = await repository.generateQuestionSet(
    userId,
    GenerateInterviewQuestionsSchema.parse(input),
    idempotencyKey,
  );
  if (!result.cached) {
    await repository.recordInterviewActivity(userId, 'INTERVIEW_QUESTIONS_GENERATED', userAgent);
  }
  return InterviewQuestionGenerateResponseSchema.parse(result);
}

export async function listQuestions(userId: string, query: InterviewQuestionsListQueryDto) {
  const result = await repository.listQuestions(userId, query);
  return InterviewPaginatedQuestionsSchema.parse(result);
}

export async function updateQuestionState(
  userId: string,
  questionId: string,
  input: UpdateInterviewQuestionStateDto,
  userAgent?: string,
) {
  const updated = await repository.updateQuestionState(userId, questionId, input);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_QUESTION_UPDATED',
    userAgent,
    '/interview/questions',
  );
  return updated;
}

export async function getJobPrep(
  userId: string,
  jobId: string,
  resumeId?: string,
  userAgent?: string,
) {
  const report = await repository.getJobPreparationReport(userId, jobId, resumeId);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_JOB_PREP_VIEWED',
    userAgent,
    '/interview/jobs',
  );
  return InterviewJobPrepReportSchema.parse(report);
}

export async function generateJobPrep(
  userId: string,
  jobId: string,
  input: GenerateJobPrepRequestDto,
  idempotencyKey?: string,
  userAgent?: string,
) {
  const result = await repository.prepareForJob(userId, jobId, input, idempotencyKey);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_QUESTIONS_GENERATED',
    userAgent,
    '/interview/jobs',
  );
  return GenerateJobPrepResponseSchema.parse(result);
}

export async function createManualJobPrep(
  userId: string,
  input: ManualJobPrepRequestDto,
  userAgent?: string,
) {
  const result = await repository.createManualJobPrep(userId, input);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_JOB_MANUAL_CREATED',
    userAgent,
    '/interview/jobs',
  );
  return ManualJobPrepResponseSchema.parse(result);
}

export async function listKnowledgeDocuments(userId: string) {
  const result = await knowledgeRepo.listKnowledgeLibrary(userId);
  return KnowledgeLibraryListResponseSchema.parse(result);
}

export async function addKnowledgeDocument(
  userId: string,
  isAdmin: boolean,
  input: CreateKnowledgeDocumentDto,
  userAgent?: string,
) {
  const doc = await knowledgeRepo.createKnowledgeDocument(
    userId,
    isAdmin,
    CreateKnowledgeDocumentSchema.parse(input),
  );
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_RAG_DOCUMENT_ADDED',
    userAgent,
    '/interview/library',
  );
  return KnowledgeDocumentDtoSchema.parse(doc);
}

export async function uploadKnowledgeDocument(
  userId: string,
  isAdmin: boolean,
  file: Express.Multer.File,
  meta: {
    title?: string;
    topic?: string;
    videoId?: string;
    visibility?: KnowledgeVisibility;
  },
  userAgent?: string,
) {
  const doc = await knowledgeRepo.createKnowledgeDocumentFromUpload(userId, isAdmin, file, meta);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_RAG_DOCUMENT_ADDED',
    userAgent,
    '/interview/library',
  );
  return KnowledgeDocumentDtoSchema.parse(doc);
}

export async function searchKnowledgeLibrary(
  userId: string,
  input: KnowledgeSearchRequestDto,
  userAgent?: string,
) {
  const result = await knowledgeRepo.searchKnowledgeLibrary(
    userId,
    KnowledgeSearchRequestSchema.parse(input),
  );
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_RAG_SEARCHED',
    userAgent,
    '/interview/library',
  );
  return KnowledgeSearchResponseSchema.parse(result);
}

export async function reindexKnowledgeDocument(
  userId: string,
  documentId: string,
  userAgent?: string,
) {
  const doc = await knowledgeRepo.reindexKnowledgeDocument(userId, documentId);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_RAG_REINDEXED',
    userAgent,
    '/interview/library',
  );
  return KnowledgeDocumentDtoSchema.parse(doc);
}

export async function toggleSaveKnowledgeDocument(
  userId: string,
  documentId: string,
  saved: boolean,
) {
  const doc = await knowledgeRepo.toggleSaveKnowledgeDocument(userId, documentId, saved);
  return KnowledgeDocumentDtoSchema.parse(doc);
}

export async function deleteKnowledgeDocument(
  userId: string,
  documentId: string,
  userAgent?: string,
) {
  const res = await knowledgeRepo.deleteKnowledgeDocument(userId, documentId);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_RAG_DELETED',
    userAgent,
    '/interview/library',
  );
  return res;
}

export async function listProjectDeepDives(userId: string) {
  const data = await projectRepo.listProjectDeepDives(userId);
  return ProjectDeepDiveListResponseSchema.parse(data);
}

export async function generateProjectDeepDiveGuide(
  userId: string,
  input: GenerateProjectDeepDiveRequestDto,
  idempotencyKey?: string,
  userAgent?: string,
) {
  const res = await projectRepo.createOrUpdateProjectDeepDive(
    userId,
    GenerateProjectDeepDiveRequestSchema.parse(input),
    idempotencyKey,
  );
  if (!res.cached) {
    await repository.recordInterviewActivity(
      userId,
      'INTERVIEW_PROJECT_GUIDE_SAVED',
      userAgent,
      '/interview/projects',
    );
  }
  return GenerateProjectDeepDiveResponseSchema.parse(res);
}

export async function deleteProjectDeepDiveGuide(
  userId: string,
  guideId: string,
  userAgent?: string,
) {
  const res = await projectRepo.deleteProjectDeepDive(userId, guideId);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_PROJECT_GUIDE_DELETED',
    userAgent,
    '/interview/projects',
  );
  return res;
}

export async function createMockSession(
  userId: string,
  input: CreateInterviewSessionDto,
  idempotencyKey?: string,
  userAgent?: string,
) {
  const res = await sessionRepo.createMockSession(
    userId,
    CreateInterviewSessionSchema.parse(input),
    idempotencyKey,
  );
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_MOCK_STARTED',
    userAgent,
    '/interview/mock',
  );
  return CreateInterviewSessionResponseSchema.parse(res);
}

export async function submitMockAnswer(
  userId: string,
  sessionId: string,
  input: SubmitInterviewAnswerDto,
  userAgent?: string,
) {
  const res = await sessionRepo.submitMockTurnAnswer(
    userId,
    sessionId,
    SubmitInterviewAnswerSchema.parse(input),
  );
  if (!res.idempotentReplay) {
    await repository.recordInterviewActivity(
      userId,
      res.completed ? 'INTERVIEW_MOCK_COMPLETED' : 'INTERVIEW_MOCK_TURN_SUBMITTED',
      userAgent,
      '/interview/mock',
    );
  }
  return SubmitInterviewAnswerResponseSchema.parse(res);
}

export async function pauseMockSession(
  userId: string,
  sessionId: string,
  userAgent?: string,
) {
  const res = await sessionRepo.pauseMockSession(userId, sessionId);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_MOCK_PAUSED',
    userAgent,
    '/interview/mock',
  );
  return InterviewSessionDetailSchema.parse(res);
}

export async function resumeMockSession(
  userId: string,
  sessionId: string,
  userAgent?: string,
) {
  const res = await sessionRepo.resumeMockSession(userId, sessionId);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_MOCK_RESUMED',
    userAgent,
    '/interview/mock',
  );
  return InterviewSessionDetailSchema.parse(res);
}

export async function endMockSession(
  userId: string,
  sessionId: string,
  userAgent?: string,
) {
  const res = await sessionRepo.endMockSession(userId, sessionId);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_MOCK_COMPLETED',
    userAgent,
    '/interview/mock',
  );
  return InterviewSessionDetailSchema.parse(res);
}

export async function deleteMockSession(
  userId: string,
  sessionId: string,
  userAgent?: string,
) {
  const res = await sessionRepo.deleteMockSession(userId, sessionId);
  await repository.recordInterviewActivity(
    userId,
    'INTERVIEW_MOCK_DELETED',
    userAgent,
    '/interview/mock',
  );
  return res;
}

export async function evaluateMockTurn(
  userId: string,
  sessionId: string,
  turnId: string,
  input: EvaluateTurnRequestDto,
  userAgent?: string,
) {
  const validated = EvaluateTurnRequestSchema.parse(input);
  const res = await evaluationRepo.evaluateSessionTurn(userId, sessionId, turnId, validated);
  if (!res.idempotentReplay) {
    await repository.recordInterviewActivity(
      userId,
      res.isRetry ? 'INTERVIEW_ANSWER_RETRIED' : 'INTERVIEW_ANSWER_EVALUATED',
      userAgent,
      '/interview/mock',
    );
  }
  const { isRetry: _ignored, ...payload } = res;
  return EvaluateTurnResponseSchema.parse(payload);
}

export async function evaluateQuestionAnswer(
  userId: string,
  questionId: string,
  input: EvaluateQuestionRequestDto,
  userAgent?: string,
) {
  const validated = EvaluateQuestionRequestSchema.parse(input);
  const res = await evaluationRepo.evaluateQuestionBankAnswer(userId, questionId, validated);
  if (!res.idempotentReplay) {
    await repository.recordInterviewActivity(
      userId,
      'INTERVIEW_ANSWER_EVALUATED',
      userAgent,
      '/interview/questions',
    );
  }
  return EvaluateTurnResponseSchema.parse(res);
}

export async function analyzeStar(userId: string, input: AnalyzeStarRequestDto) {
  const validated = AnalyzeStarRequestSchema.parse(input);
  const result = await coaching.analyzeStarWithOptionalAi({
    userId,
    answer: validated.answer,
    questionText: validated.questionText,
    topic: validated.topic,
    useAi: validated.useAi,
    idempotencyKey: validated.idempotencyKey,
  });
  return StarAnalysisSchema.parse(result);
}

export async function dueReviews(userId: string, limit?: number) {
  return DueReviewsResponseSchema.parse(await reviewsRepo.listDueReviews(userId, limit));
}

export async function gradeReview(userId: string, reviewId: string, input: GradeReviewRequestDto) {
  const validated = GradeReviewRequestSchema.parse(input);
  return GradeReviewResponseSchema.parse(
    await reviewsRepo.gradeReviewItem(userId, reviewId, validated),
  );
}

export async function listEvents(userId: string) {
  return InterviewEventsListResponseSchema.parse(await eventsRepo.listInterviewEvents(userId));
}

export async function createEvent(userId: string, input: CreateInterviewEventDto) {
  const validated = CreateInterviewEventSchema.parse(input);
  return InterviewEventDtoSchema.parse(await eventsRepo.createInterviewEvent(userId, validated));
}

export async function updateEvent(
  userId: string,
  eventId: string,
  input: UpdateInterviewEventDto,
) {
  const validated = UpdateInterviewEventSchema.parse(input);
  return InterviewEventDtoSchema.parse(
    await eventsRepo.updateInterviewEvent(userId, eventId, validated),
  );
}

export async function deleteEvent(userId: string, eventId: string) {
  return eventsRepo.deleteInterviewEvent(userId, eventId);
}

export async function eventPlan(userId: string, eventId: string) {
  return InterviewEventPlanResponseSchema.parse(
    await eventsRepo.buildInterviewEventPlan(userId, eventId),
  );
}

export async function readinessTrend(userId: string, days?: number) {
  return ReadinessTrendResponseSchema.parse(await readinessRepo.getReadinessTrend(userId, days));
}

export async function companyPrep(userId: string, jobId: string) {
  return CompanyPrepResponseSchema.parse(await eventsRepo.buildCompanyPrepPack(userId, jobId));
}

export async function revisionSchedule(userId: string) {
  return RevisionScheduleResponseSchema.parse(await eventsRepo.getWeeklyRevisionSchedule(userId));
}
