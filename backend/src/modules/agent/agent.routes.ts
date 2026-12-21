import { Router } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { AppError } from '../../utils/AppError.js';
import { limit, ResilientRateLimitStore } from '../../utils/endpoint.js';
import { actor, requireAuth, requireVerified } from '../auth/session.js';
import * as controller from './agent.controller.js';

const messageRateLimit = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => (req.user?.id ? actor(req).id : ipKeyGenerator(req.ip || '127.0.0.1')),
  store: new ResilientRateLimitStore('agent-msg-20-5m', () => null),
  handler: (_req, _res, next) =>
    next(new AppError(429, 'RATE_LIMIT', 'Too many agent messages. Wait a few minutes before trying again.')),
});

export const agentRouter = Router();
agentRouter.use(requireAuth);

agentRouter.get('/conversations', limit(60), controller.getConversations);
agentRouter.post('/conversations', limit(30), controller.postConversation);
agentRouter.patch('/conversations/:id', limit(30), controller.patchConversation);
agentRouter.delete('/conversations/:id', limit(30), controller.deleteConversation);
agentRouter.get('/conversations/:id/messages', limit(60), controller.getMessages);
agentRouter.post('/conversations/:id/messages', requireVerified, messageRateLimit, controller.postMessage);

agentRouter.post('/actions/:id/confirm', requireVerified, limit(30), controller.postConfirmAction);
agentRouter.post('/actions/:id/cancel', limit(30), controller.postCancelAction);

agentRouter.get('/memory', limit(60), controller.getMemory);
agentRouter.post('/memory', limit(30), controller.postMemory);
agentRouter.patch('/memory/:id', limit(30), controller.patchMemory);
agentRouter.delete('/memory/:id', limit(30), controller.deleteMemoryOne);
agentRouter.delete('/memory', limit(10), controller.deleteMemoryAll);

agentRouter.get('/settings', limit(60), controller.getSettings);
agentRouter.patch('/settings', limit(30), controller.patchSettings);

agentRouter.get('/plan', limit(60), controller.getPlan);
agentRouter.get('/roadmap', limit(60), controller.getRoadmap);
agentRouter.get('/prompts', limit(60), controller.getPrompts);
