import { Router } from 'express';
import { requireAuth } from '../auth/session.js';
import { getPreferences, putPreferences, patchAutomation } from './preferences.controller.js';
export const preferenceRouter = Router();
preferenceRouter.use(requireAuth);
preferenceRouter.get('/', getPreferences);
preferenceRouter.put('/', putPreferences);
preferenceRouter.patch('/automation-state', patchAutomation);
