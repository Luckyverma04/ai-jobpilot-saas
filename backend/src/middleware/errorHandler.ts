import { maskPath } from '@jobpilot/shared/monitoring';
import type { ErrorRequestHandler, Request } from 'express';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { captureError } from '../config/monitoring.js';
import { AppError } from '../utils/AppError.js';
import { buildErrorResponse } from '../utils/apiResponse.js';

/** The matched route pattern, such as /api/v1/applications/:id/notes. */
function routePattern(req: Request): string {
  const path = req.originalUrl.split('?')[0]!;
  if (typeof req.route?.path !== 'string') return maskPath(path);
  // req.baseUrl is already unwound here, so the prefix is taken from the request path.
  const parts = path.split('/').filter(Boolean);
  const pattern = req.route.path.split('/').filter(Boolean);
  return maskPath('/' + [...parts.slice(0, parts.length - pattern.length), ...pattern].join('/'));
}

export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, next) => {
  if (res.headersSent) return next(err);
  if (
    err instanceof Error &&
    'type' in err &&
    'status' in err &&
    (err.status === 400 || err.status === 413 || err.status === 415)
  ) {
    err = new AppError(err.status, 'INVALID_BODY', 'Invalid or unsupported request body');
  }
  if (err instanceof URIError) err = new AppError(400, 'INVALID_PATH', 'Invalid request path');
  const requestId = req.requestId;

  if (err instanceof Error && 'code' in err && err.code === 'P2002') {
    err = new AppError(409, 'CONFLICT', 'An entry with these details already exists');
  }
  if (err instanceof ZodError) {
    const paths = [...new Set(err.issues.map((issue) => issue.path.join('.') || 'body'))].slice(
      0,
      5,
    );
    res.status(400).json(
      buildErrorResponse(
        {
          code: 'VALIDATION_ERROR',
          message: paths.length
            ? `Request validation failed (${paths.join(', ')})`
            : 'Request validation failed',
          details:
            env.NODE_ENV === 'production'
              ? undefined
              : err.issues.map((issue) => ({
                  path: issue.path.join('.'),
                  message: issue.message,
                })),
        },
        requestId,
      ),
    );
    return;
  }

  if (err instanceof AppError) {
    if (
      (err.statusCode < 500 || err.statusCode === 502 || err.statusCode === 503 || err.statusCode === 504) &&
      err.isOperational
    ) {
      res.status(err.statusCode).json(
        buildErrorResponse(
          {
            code: err.code,
            message: err.message,
            details: env.NODE_ENV === 'production' ? undefined : err.details,
          },
          requestId,
        ),
      );
      return;
    }
  }

  logger.error({ requestId }, 'Unhandled server error');
  try {
    captureError(err, {
      requestId,
      method: req.method,
      path: maskPath(req.originalUrl),
      route: routePattern(req),
    });
  } catch {
    /* Reporting must never change the response. */
  }

  res.status(500).json(
    buildErrorResponse(
      {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      },
      requestId,
    ),
  );
};
