import pino from 'pino';
import { env } from './env.js';

export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  timestamp: pino.stdTimeFunctions.isoTime,
  base: { service: env.APP_NAME, env: env.NODE_ENV },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'password',
      'apiKey',
      '*.apiKey',
      'confirmPassword',
      '*.confirmPassword',
      'encryptedApiKey',
      '*.encryptedApiKey',
      'token',
      'req.body',
      'req.query',
      'req.url',
      'email',
      'accessToken',
      'refreshToken',
      'authorization',
      'cookie',
      '*.password',
      '*.token',
      '*.email',
      '*.accessToken',
      '*.refreshToken',
      '*.authorization',
      '*.cookie',
      'err.stack',
      'err.message',
    ],
    censor: '[REDACTED]',
  },
  ...(env.NODE_ENV === 'development'
    ? {
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:standard',
            ignore: 'pid,hostname',
          },
        },
      }
    : {}),
});
