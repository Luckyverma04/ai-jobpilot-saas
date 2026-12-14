import { AutomationSettingsSchema, UpdateJobPreferenceSchema } from '@jobpilot/shared';
import { actor } from '../auth/session.js';
import { endpoint } from '../../utils/endpoint.js';
import { preferences } from './preferences.service.js';
export const getPreferences = endpoint(async (req) => preferences(actor(req).id));
export const putPreferences = endpoint(async (req) =>
  preferences(actor(req).id, UpdateJobPreferenceSchema.parse(req.body)),
);
export const patchAutomation = endpoint(async (req) =>
  preferences(actor(req).id, AutomationSettingsSchema.parse(req.body)),
);
