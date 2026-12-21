import { progress } from './progress.js';
import { adminControls, loadPolicy, exclusive } from './controls.js';
import { learning } from './learning.js';
import { Router } from 'express';
import { endpoint, limit } from '../../utils/endpoint.js';
import { z } from 'zod';
import { GuideRepositorySchema } from '@jobpilot/shared';
import { linkGuide } from '../projects/reports.js';
import { actor, requireAuth, requireVerified } from '../auth/session.js';
import { requireInterviewPrepEnabled, requireInterviewRagEnabled } from './interview.policy.js';
import { uploadKnowledgeMiddleware } from './retrieval.js';
import * as controller from './interview.controller.js';

export const interviewRouter = Router();

interviewRouter.use(requireAuth, loadPolicy);
interviewRouter.use('/admin', adminControls);

interviewRouter.get('/features', limit(120), endpoint(controller.getFeatures));

interviewRouter.use(requireVerified, requireInterviewPrepEnabled);
interviewRouter.use(learning, progress);

interviewRouter.get('/dashboard', limit(60), endpoint(controller.getDashboard));
interviewRouter.get('/profile', limit(60), endpoint(controller.getProfiles));
interviewRouter.post('/profile', limit(20), endpoint(controller.postProfile, 201));
interviewRouter.post('/profile/analyze', limit(30), endpoint(controller.postAnalyzeProfile));
interviewRouter.patch('/profile/:profileId', limit(30), endpoint(controller.patchProfile));
interviewRouter.patch(
  '/profile/:profileId/corrections',
  limit(30),
  endpoint(controller.patchProfileCorrections),
);
interviewRouter.delete('/profile/:profileId', limit(20), endpoint(controller.removeProfile));
interviewRouter.get('/question-sets', limit(60), endpoint(controller.getQuestionSets));
interviewRouter.get('/questions', limit(60), endpoint(controller.getQuestions));
interviewRouter.post(
  '/questions/generate',
  limit(20),
  endpoint(exclusive(controller.postGenerateQuestions), 201),
);
interviewRouter.patch('/questions/:questionId', limit(60), endpoint(controller.patchQuestionState));
interviewRouter.post(
  '/questions/:questionId/evaluate',
  limit(30),
  endpoint(exclusive(controller.postEvaluateQuestion)),
);
interviewRouter.get('/sessions', limit(60), endpoint(controller.getSessions));
interviewRouter.post('/sessions', limit(20), endpoint(exclusive(controller.postMockSession), 201));
interviewRouter.get('/sessions/:sessionId', limit(60), endpoint(controller.getSessionDetail));
interviewRouter.post(
  '/sessions/:sessionId/answer',
  limit(60),
  endpoint(controller.postMockSessionAnswer),
);
interviewRouter.post(
  '/sessions/:sessionId/pause',
  limit(30),
  endpoint(controller.postMockSessionPause),
);
interviewRouter.post(
  '/sessions/:sessionId/resume',
  limit(30),
  endpoint(controller.postMockSessionResume),
);
interviewRouter.post(
  '/sessions/:sessionId/end',
  limit(30),
  endpoint(controller.postMockSessionEnd),
);
interviewRouter.delete('/sessions/:sessionId', limit(20), endpoint(controller.deleteMockSession));
interviewRouter.post(
  '/sessions/:sessionId/turns/:turnId/evaluate',
  limit(30),
  endpoint(exclusive(controller.postEvaluateMockTurn)),
);
interviewRouter.post('/jobs/manual', limit(20), endpoint(controller.postManualJobPrep, 201));
interviewRouter.get('/jobs/:jobId/prep', limit(60), endpoint(controller.getJobPrep));
interviewRouter.post(
  '/jobs/:jobId/prep',
  limit(20),
  endpoint(exclusive(controller.postGenerateJobPrep), 201),
);

interviewRouter.get(
  '/library/documents',
  requireInterviewRagEnabled,
  limit(60),
  endpoint(controller.getLibraryDocuments),
);
interviewRouter.post(
  '/library/documents',
  requireInterviewRagEnabled,
  limit(20),
  endpoint(controller.postLibraryDocument, 201),
);
interviewRouter.post(
  '/library/upload',
  requireInterviewRagEnabled,
  limit(15),
  uploadKnowledgeMiddleware,
  endpoint(controller.postLibraryUpload, 201),
);
interviewRouter.post(
  '/library/search',
  requireInterviewRagEnabled,
  limit(60),
  endpoint(controller.postLibrarySearch),
);
interviewRouter.post(
  '/library/documents/:documentId/reindex',
  requireInterviewRagEnabled,
  limit(15),
  endpoint(controller.postLibraryReindex),
);
interviewRouter.post(
  '/library/documents/:documentId/save',
  requireInterviewRagEnabled,
  limit(30),
  endpoint(controller.postLibrarySave),
);
interviewRouter.delete(
  '/library/documents/:documentId/save',
  requireInterviewRagEnabled,
  limit(30),
  endpoint(controller.deleteLibrarySave),
);
interviewRouter.delete(
  '/library/documents/:documentId',
  requireInterviewRagEnabled,
  limit(20),
  endpoint(controller.deleteLibraryDocument),
);
interviewRouter.get('/projects', limit(60), endpoint(controller.getProjects));
interviewRouter.post(
  '/projects',
  limit(20),
  endpoint(exclusive(controller.postGenerateProjectGuide), 201),
);
interviewRouter.patch(
  '/projects/:guideId/repository',
  limit(30),
  endpoint((req) =>
    linkGuide(
      actor(req).id,
      z.string().uuid().parse(req.params.guideId),
      GuideRepositorySchema.parse(req.body).projectRepositoryId,
    ),
  ),
);
interviewRouter.delete('/projects/:guideId', limit(20), endpoint(controller.deleteProjectGuide));

interviewRouter.post('/star/analyze', limit(30), endpoint(controller.postAnalyzeStar));
interviewRouter.get('/reviews/due', limit(60), endpoint(controller.getDueReviews));
interviewRouter.post('/reviews/:reviewId/grade', limit(60), endpoint(controller.postGradeReview));
interviewRouter.get('/events', limit(60), endpoint(controller.getInterviewEvents));
interviewRouter.post('/events', limit(20), endpoint(controller.postInterviewEvent, 201));
interviewRouter.patch('/events/:eventId', limit(30), endpoint(controller.patchInterviewEvent));
interviewRouter.delete('/events/:eventId', limit(20), endpoint(controller.deleteInterviewEvent));
interviewRouter.get('/events/:eventId/plan', limit(60), endpoint(controller.getInterviewEventPlan));
interviewRouter.get('/readiness/trend', limit(60), endpoint(controller.getReadinessTrend));
interviewRouter.get('/company-prep', limit(60), endpoint(controller.getCompanyPrep));
interviewRouter.get('/revision-schedule', limit(60), endpoint(controller.getRevisionSchedule));
