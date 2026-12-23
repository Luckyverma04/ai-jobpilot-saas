import { Router } from 'express';
import { actor, requireAuth, requireFreshLogin } from '../auth/session.js';
import { limit } from '../../utils/endpoint.js';
import * as controller from './profile.controller.js';
export const profileRouter = Router();
profileRouter.use(requireAuth);
profileRouter.get('/', controller.getProfile);
profileRouter.put('/', controller.putProfile);
profileRouter.patch('/password', limit(10), controller.patchPassword);
profileRouter.get('/ai-privacy', controller.getAiPrivacy);
profileRouter.put('/ai-privacy', limit(20), controller.putAiPrivacy);
profileRouter.post('/accept-terms', limit(20), controller.postAcceptTerms);
// The password check comes first, so being asked for it does not use up one of the three downloads.
const exportLimit = limit(3, false, {
  windowMs: 60 * 60 * 1000,
  keyGenerator: (req) => actor(req).id,
});
profileRouter.get('/export', requireFreshLogin, exportLimit, controller.getExport);
profileRouter.delete('/account', controller.deleteAccount);
profileRouter.get('/skills', controller.getSkills);
profileRouter.get('/skills/:id', controller.getSkillsId);
profileRouter.post('/skills', controller.postSkills);
profileRouter.put('/skills/:id', controller.putSkillsId);
profileRouter.delete('/skills/:id', controller.deleteSkillsId);
profileRouter.get('/education', controller.getEducation);
profileRouter.get('/education/:id', controller.getEducationId);
profileRouter.post('/education', controller.postEducation);
profileRouter.put('/education/:id', controller.putEducationId);
profileRouter.delete('/education/:id', controller.deleteEducationId);
profileRouter.get('/experience', controller.getExperience);
profileRouter.get('/experience/:id', controller.getExperienceId);
profileRouter.post('/experience', controller.postExperience);
profileRouter.put('/experience/:id', controller.putExperienceId);
profileRouter.delete('/experience/:id', controller.deleteExperienceId);
