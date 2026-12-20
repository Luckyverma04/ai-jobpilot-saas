import { getReadiness } from './modules/health/readiness.js';
import { limit } from './utils/endpoint.js';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFoundHandler } from './middleware/notFound.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { healthRouter } from './modules/health/health.routes.js';
import { apiV1Router } from './routes/index.js';

export function createApp(): express.Express {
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
    res.on('finish', () => {
      const durationMs = Math.round(performance.now() - start);
      logger.info(
        {
          requestId: req.requestId,
          method: req.method,
          route: typeof req.route?.path === 'string' ? req.route.path : 'unmatched',
          statusCode: res.statusCode,
          durationMs,
        },
        'HTTP request completed',
      );
    });
    next();
  });

  const globalLimit = limit(1800);
  const probeLimit = limit(600, true);
  app.use((req, res, next) => {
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
