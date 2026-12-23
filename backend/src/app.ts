import { getReadiness } from './modules/health/readiness.js';
import { limit } from './utils/endpoint.js';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { initMonitoring } from './config/monitoring.js';
import { logger } from './config/logger.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFoundHandler } from './middleware/notFound.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { healthRouter } from './modules/health/health.routes.js';
import { recordRequest } from './modules/monitoring/metrics.js';
import { apiV1Router } from './routes/index.js';
import { buildErrorResponse } from './utils/apiResponse.js';

export function createApp(): express.Express {
  // Does nothing without SENTRY_DSN. Covers the Vercel entry (api/index.mjs) and server.ts.
  void initMonitoring();
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', env.trustProxyHops || false);
  app.use(requestIdMiddleware);
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      frameguard: { action: 'deny' },
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );
  app.use((_req, res, next) => {
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || env.isAllowedCorsOrigin(origin)) return callback(null, true);
        return callback(null, false);
      },
      exposedHeaders: ['X-Request-Id'],
      credentials: true,
    }),
  );

  app.use((req, res, next) => {
    const start = performance.now();
    const isMaintenance = req.path.startsWith('/api/v1/internal/maintenance');
    const timeoutMs = isMaintenance ? Math.max(env.REQUEST_TIMEOUT_MS, 55_000) : env.REQUEST_TIMEOUT_MS;
    const deadline = setTimeout(() => {
      if (!res.headersSent) {
        res.status(503).json(
          buildErrorResponse(
            { code: 'REQUEST_TIMEOUT', message: 'Request timed out' },
            req.requestId,
          ),
        );
      }
    }, timeoutMs);
    deadline.unref();

    const clearDeadline = () => clearTimeout(deadline);
    res.on('close', clearDeadline);
    res.on('finish', () => {
      clearDeadline();
      const durationMs = Math.round(performance.now() - start);
      const route =
        typeof req.route?.path === 'string'
          ? `${req.baseUrl || ''}${req.route.path === '/' ? '' : req.route.path}` || '/'
          : 'unmatched';
      const slow = durationMs >= env.SLOW_REQUEST_MS;
      recordRequest({
        method: req.method,
        route,
        statusCode: res.statusCode,
        durationMs,
        slow,
      });
      logger.info(
        {
          requestId: req.requestId,
          method: req.method,
          route,
          statusCode: res.statusCode,
          durationMs,
        },
        'HTTP request completed',
      );
      if (slow) {
        logger.warn(
          {
            requestId: req.requestId,
            method: req.method,
            route,
            statusCode: res.statusCode,
            durationMs,
            thresholdMs: env.SLOW_REQUEST_MS,
          },
          'Slow HTTP request detected',
        );
      }
    });
    next();
  });

  const globalLimit = limit(1800);
  const probeLimit = limit(600, true);
  app.use((req, res, next) => {
    // Payment webhooks have their own, separate limit in billing.routes.ts.
    if (req.method === 'POST' && /^\/api\/v1\/billing\/webhooks\/(?:stripe|razorpay)\/?$/i.test(req.path))
      return next();
    const probe = /^(?:\/api(?:\/v1)?)?\/(?:ready|health)\/?$/i.test(req.path);
    return (probe ? probeLimit : globalLimit)(req, res, next);
  });
  app.use(
    express.json({
      limit: '1mb',
      strict: true,
      inflate: false,
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(
    express.urlencoded({ extended: false, limit: '64kb', parameterLimit: 100, inflate: false }),
  );
  app.use(cookieParser());
  app.use('/health', healthRouter);
  app.get(['/ready', '/api/ready', '/api/v1/ready'], getReadiness);
  app.use('/api/health', healthRouter);
  app.use('/api/v1', apiV1Router);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
