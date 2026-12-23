import { effective } from './controls.js';
import { env } from '../../config/env.js';
import type { NextFunction, Request, Response } from 'express';
import { InterviewFeaturesSchema, type InterviewFeaturesDto } from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';

export function getPublicInterviewFeatures(): InterviewFeaturesDto {
  const features = effective();
  return InterviewFeaturesSchema.parse({
    prepEnabled: features.ENABLE_INTERVIEW_PREP,
    aiEnabled: features.ENABLE_INTERVIEW_AI,
    ragEnabled: features.ENABLE_INTERVIEW_RAG,
    voiceEnabled: features.ENABLE_INTERVIEW_VOICE,
    codingEnabled: features.ENABLE_INTERVIEW_CODING,
    maxQuestions: features.INTERVIEW_MAX_QUESTIONS,
    maxAnswerLength: features.INTERVIEW_MAX_ANSWER_LENGTH,
    maxSessionMinutes: features.INTERVIEW_MAX_SESSION_MINUTES,
    autoApplyEnabled: env.ENABLE_AUTO_APPLY,
  });
}

export function requireInterviewPrepEnabled(
  _req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (!effective().ENABLE_INTERVIEW_PREP) {
    return next(
      new AppError(403, 'INTERVIEW_PREP_DISABLED', 'Interview Preparation is currently disabled.'),
    );
  }
  next();
}

export function requireInterviewRagEnabled(
  _req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (!effective().ENABLE_INTERVIEW_RAG) {
    return next(
      new AppError(
        403,
        'INTERVIEW_RAG_DISABLED',
        'Interview Knowledge Library & RAG retrieval are currently disabled.',
      ),
    );
  }
  next();
}
