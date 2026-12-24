import type { Request } from 'express';
import { z } from 'zod';
import {
  AnalyzeInterviewProfileRequestSchema,
  AnalyzeStarRequestSchema,
  CreateInterviewEventSchema,
  CreateInterviewSessionSchema,
  CreateKnowledgeDocumentSchema,
  EvaluateQuestionRequestSchema,
  EvaluateTurnRequestSchema,
  GenerateInterviewQuestionsSchema,
  GenerateJobPrepRequestSchema,
  GenerateProjectDeepDiveRequestSchema,
  GradeReviewRequestSchema,
  InterviewJobPrepQuerySchema,
  InterviewPaginationQuerySchema,
  InterviewProfileCreateSchema,
  InterviewProfileUpdateSchema,
  InterviewQuestionsListQuerySchema,
  InterviewUserCorrectionsSchema,
  KnowledgeSearchRequestSchema,
  KnowledgeVisibilitySchema,
  ManualJobPrepRequestSchema,
  SubmitInterviewAnswerSchema,
  UpdateInterviewEventSchema,
  UpdateInterviewQuestionStateSchema,
} from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { actor, hasAdminAccess } from '../auth/session.js';
import * as service from './interview.service.js';

const UploadKnowledgeMetaSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  topic: z.string().trim().min(1).max(120).optional(),
  videoId: z.string().trim().max(120).optional(),
  visibility: KnowledgeVisibilitySchema.optional(),
});

export const getFeatures = () => service.features();

export const getDashboard = (req: Request) =>
  service.dashboard(actor(req).id, req.get('user-agent'));

export const getProfiles = (req: Request) => service.profiles(actor(req).id);

export const postProfile = (req: Request) =>
  service.createProfile(
    actor(req).id,
    InterviewProfileCreateSchema.parse(req.body),
    req.get('user-agent'),
  );

export const patchProfile = (req: Request) =>
  service.updateProfile(
    actor(req).id,
    service.uuidParam.parse(req.params.profileId),
    InterviewProfileUpdateSchema.parse(req.body),
    req.get('user-agent'),
  );

export const removeProfile = (req: Request) =>
  service.deleteProfile(
    actor(req).id,
    service.uuidParam.parse(req.params.profileId),
    req.get('user-agent'),
  );

export const postAnalyzeProfile = (req: Request) =>
  service.analyzeProfile(
    actor(req).id,
    AnalyzeInterviewProfileRequestSchema.parse(req.body ?? {}),
    req.get('user-agent'),
  );

export const patchProfileCorrections = (req: Request) =>
  service.saveCorrections(
    actor(req).id,
    service.uuidParam.parse(req.params.profileId),
    InterviewUserCorrectionsSchema.parse(req.body),
    req.get('user-agent'),
  );

export const getQuestionSets = (req: Request) => {
  const { page, limit } = InterviewPaginationQuerySchema.parse(req.query);
  return service.questionSets(actor(req).id, page, limit);
};

export const getSessions = (req: Request) => {
  const { page, limit } = InterviewPaginationQuerySchema.parse(req.query);
  return service.sessions(actor(req).id, page, limit);
};

export const getSessionDetail = (req: Request) =>
  service.sessionDetail(actor(req).id, service.uuidParam.parse(req.params.sessionId));

export const getQuestions = (req: Request) =>
  service.listQuestions(actor(req).id, InterviewQuestionsListQuerySchema.parse(req.query));

export const postGenerateQuestions = (req: Request) =>
  service.generateQuestions(
    actor(req).id,
    GenerateInterviewQuestionsSchema.parse(req.body ?? {}),
    req.get('Idempotency-Key') ?? undefined,
    req.get('user-agent'),
  );

export const patchQuestionState = (req: Request) =>
  service.updateQuestionState(
    actor(req).id,
    service.uuidParam.parse(req.params.questionId),
    UpdateInterviewQuestionStateSchema.parse(req.body),
    req.get('user-agent'),
  );

export const getJobPrep = (req: Request) => {
  const query = InterviewJobPrepQuerySchema.parse(req.query);
  return service.getJobPrep(
    actor(req).id,
    service.uuidParam.parse(req.params.jobId),
    query.resumeId,
    req.get('user-agent'),
  );
};

export const postGenerateJobPrep = (req: Request) =>
  service.generateJobPrep(
    actor(req).id,
    service.uuidParam.parse(req.params.jobId),
    GenerateJobPrepRequestSchema.parse(req.body ?? {}),
    req.get('Idempotency-Key') ?? undefined,
    req.get('user-agent'),
  );

export const postManualJobPrep = (req: Request) =>
  service.createManualJobPrep(
    actor(req).id,
    ManualJobPrepRequestSchema.parse(req.body),
    req.get('user-agent'),
  );

export const getLibraryDocuments = (req: Request) => service.listKnowledgeDocuments(actor(req).id);

export const postLibraryDocument = async (req: Request) =>
  service.addKnowledgeDocument(
    actor(req).id,
    await hasAdminAccess(req),
    CreateKnowledgeDocumentSchema.parse(req.body),
    req.get('user-agent'),
  );

export const postLibraryUpload = async (req: Request) => {
  if (!req.file) {
    throw new AppError(400, 'INVALID_KNOWLEDGE_FILE', 'Knowledge file is required.');
  }
  const meta = UploadKnowledgeMetaSchema.parse({
    ...(req.body?.title ? { title: req.body.title } : {}),
    ...(req.body?.topic ? { topic: req.body.topic } : {}),
    ...(req.body?.videoId ? { videoId: req.body.videoId } : {}),
    ...(req.body?.visibility ? { visibility: req.body.visibility } : {}),
  });
  return service.uploadKnowledgeDocument(
    actor(req).id,
    await hasAdminAccess(req),
    req.file,
    meta,
    req.get('user-agent'),
  );
};

export const postLibrarySearch = (req: Request) =>
  service.searchKnowledgeLibrary(
    actor(req).id,
    KnowledgeSearchRequestSchema.parse(req.body),
    req.get('user-agent'),
  );

export const postLibraryReindex = (req: Request) =>
  service.reindexKnowledgeDocument(
    actor(req).id,
    service.uuidParam.parse(req.params.documentId),
    req.get('user-agent'),
  );

export const postLibrarySave = (req: Request) =>
  service.toggleSaveKnowledgeDocument(
    actor(req).id,
    service.uuidParam.parse(req.params.documentId),
    true,
  );

export const deleteLibrarySave = (req: Request) =>
  service.toggleSaveKnowledgeDocument(
    actor(req).id,
    service.uuidParam.parse(req.params.documentId),
    false,
  );

export const deleteLibraryDocument = (req: Request) =>
  service.deleteKnowledgeDocument(
    actor(req).id,
    service.uuidParam.parse(req.params.documentId),
    req.get('user-agent'),
  );

export const getProjects = (req: Request) => service.listProjectDeepDives(actor(req).id);

export const postGenerateProjectGuide = (req: Request) =>
  service.generateProjectDeepDiveGuide(
    actor(req).id,
    GenerateProjectDeepDiveRequestSchema.parse(req.body ?? {}),
    req.get('Idempotency-Key') ?? undefined,
    req.get('user-agent'),
  );

export const deleteProjectGuide = (req: Request) =>
  service.deleteProjectDeepDiveGuide(
    actor(req).id,
    service.uuidParam.parse(req.params.guideId),
    req.get('user-agent'),
  );

export const postMockSession = (req: Request) =>
  service.createMockSession(
    actor(req).id,
    CreateInterviewSessionSchema.parse(req.body ?? {}),
    req.get('Idempotency-Key') ?? undefined,
    req.get('user-agent'),
  );

export const postMockSessionAnswer = (req: Request) =>
  service.submitMockAnswer(
    actor(req).id,
    service.uuidParam.parse(req.params.sessionId),
    SubmitInterviewAnswerSchema.parse({
      ...(req.body ?? {}),
      ...(req.get('Idempotency-Key') && !req.body?.idempotencyKey
        ? { idempotencyKey: req.get('Idempotency-Key') }
        : {}),
    }),
    req.get('user-agent'),
  );

export const postMockSessionPause = (req: Request) =>
  service.pauseMockSession(
    actor(req).id,
    service.uuidParam.parse(req.params.sessionId),
    req.get('user-agent'),
  );

export const postMockSessionResume = (req: Request) =>
  service.resumeMockSession(
    actor(req).id,
    service.uuidParam.parse(req.params.sessionId),
    req.get('user-agent'),
  );

export const postMockSessionEnd = (req: Request) =>
  service.endMockSession(
    actor(req).id,
    service.uuidParam.parse(req.params.sessionId),
    req.get('user-agent'),
  );

export const deleteMockSession = (req: Request) =>
  service.deleteMockSession(
    actor(req).id,
    service.uuidParam.parse(req.params.sessionId),
    req.get('user-agent'),
  );

export const postEvaluateMockTurn = (req: Request) =>
  service.evaluateMockTurn(
    actor(req).id,
    service.uuidParam.parse(req.params.sessionId),
    service.uuidParam.parse(req.params.turnId),
    EvaluateTurnRequestSchema.parse({
      ...(req.body ?? {}),
      ...(req.get('Idempotency-Key') && !req.body?.idempotencyKey
        ? { idempotencyKey: req.get('Idempotency-Key') }
        : {}),
    }),
    req.get('user-agent'),
  );

export const postEvaluateQuestion = (req: Request) =>
  service.evaluateQuestionAnswer(
    actor(req).id,
    service.uuidParam.parse(req.params.questionId),
    EvaluateQuestionRequestSchema.parse({
      ...(req.body ?? {}),
      ...(req.get('Idempotency-Key') && !req.body?.idempotencyKey
        ? { idempotencyKey: req.get('Idempotency-Key') }
        : {}),
    }),
    req.get('user-agent'),
  );

export const postAnalyzeStar = (req: Request) =>
  service.analyzeStar(
    actor(req).id,
    AnalyzeStarRequestSchema.parse({
      ...(req.body ?? {}),
      ...(req.get('Idempotency-Key') && !req.body?.idempotencyKey
        ? { idempotencyKey: req.get('Idempotency-Key') }
        : {}),
    }),
  );

export const getDueReviews = (req: Request) => {
  const { limit } = z.strictObject({ limit: z.coerce.number().int().min(1).max(20).optional() }).parse(req.query);
  return service.dueReviews(actor(req).id, limit);
};

export const postGradeReview = (req: Request) =>
  service.gradeReview(
    actor(req).id,
    service.uuidParam.parse(req.params.reviewId),
    GradeReviewRequestSchema.parse(req.body ?? {}),
  );

export const getInterviewEvents = (req: Request) => service.listEvents(actor(req).id);

export const postInterviewEvent = (req: Request) =>
  service.createEvent(actor(req).id, CreateInterviewEventSchema.parse(req.body ?? {}));

export const patchInterviewEvent = (req: Request) =>
  service.updateEvent(
    actor(req).id,
    service.uuidParam.parse(req.params.eventId),
    UpdateInterviewEventSchema.parse(req.body ?? {}),
  );

export const deleteInterviewEvent = (req: Request) =>
  service.deleteEvent(actor(req).id, service.uuidParam.parse(req.params.eventId));

export const getInterviewEventPlan = (req: Request) =>
  service.eventPlan(actor(req).id, service.uuidParam.parse(req.params.eventId));

export const getReadinessTrend = (req: Request) => {
  const { days } = z
    .strictObject({ days: z.coerce.number().int().min(7).max(90).optional() })
    .parse(req.query);
  return service.readinessTrend(actor(req).id, days);
};

export const getCompanyPrep = (req: Request) => {
  const { jobId } = z.strictObject({ jobId: z.uuid() }).parse(req.query);
  return service.companyPrep(actor(req).id, jobId);
};

export const getRevisionSchedule = (req: Request) => service.revisionSchedule(actor(req).id);
