import {
  CreateAgentConversationSchema,
  CreateAgentMemorySchema,
  SendAgentMessageSchema,
  UpdateAgentConversationSchema,
  UpdateAgentMemorySchema,
  UpdateAgentSettingsSchema,
} from '@jobpilot/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { actor } from '../auth/session.js';
import { endpoint } from '../../utils/endpoint.js';
import { cancelPendingAction, confirmPendingAction } from './actions.js';
import * as service from './agent.service.js';
import {
  clearAllMemories,
  createMemory,
  deleteMemory,
  getAgentSettingsSummary,
  listMemories,
  updateMemory,
  updateMemoryEnabled,
} from './memory.js';
import { getActionPlan, getCareerRoadmap, getSuggestedPrompts } from './planner.js';

const uuid = (v: unknown) => z.string().uuid().parse(v);
const empty = z.strictObject({});

export const getConversations = endpoint(async (req: Request) => {
  empty.parse(req.query);
  return service.listConversations(actor(req).id);
});

export const postConversation = endpoint(async (req: Request) => {
  const input = CreateAgentConversationSchema.parse(req.body ?? {});
  return service.createConversation(actor(req).id, input.title);
}, 201);

export const patchConversation = endpoint(async (req: Request) => {
  const id = uuid(req.params.id);
  const patch = UpdateAgentConversationSchema.parse(req.body);
  return service.updateConversation(actor(req).id, id, patch);
});

export const deleteConversation = endpoint(async (req: Request) => {
  const id = uuid(req.params.id);
  return service.deleteConversation(actor(req).id, id);
});

export const getMessages = endpoint(async (req: Request) => {
  const id = uuid(req.params.id);
  const { cursor } = z
    .strictObject({ cursor: z.string().uuid().optional() })
    .parse(req.query);
  return service.listMessages(actor(req).id, id, cursor);
});

export const postMessage = endpoint(async (req: Request) => {
  const id = uuid(req.params.id);
  const body = SendAgentMessageSchema.parse(req.body);
  return service.sendMessage(actor(req).id, id, body);
});

export const postConfirmAction = endpoint(async (req: Request) => {
  empty.parse(req.body ?? {});
  const id = uuid(req.params.id);
  return confirmPendingAction(actor(req).id, id);
});

export const postCancelAction = endpoint(async (req: Request) => {
  empty.parse(req.body ?? {});
  const id = uuid(req.params.id);
  return cancelPendingAction(actor(req).id, id);
});

export const getMemory = endpoint(async (req: Request) => {
  empty.parse(req.query);
  return listMemories(actor(req).id);
});

export const postMemory = endpoint(async (req: Request) => {
  const input = CreateAgentMemorySchema.parse(req.body);
  return createMemory(actor(req).id, input);
}, 201);

export const patchMemory = endpoint(async (req: Request) => {
  const id = uuid(req.params.id);
  const input = UpdateAgentMemorySchema.parse(req.body);
  return updateMemory(actor(req).id, id, input);
});

export const deleteMemoryOne = endpoint(async (req: Request) => {
  const id = uuid(req.params.id);
  return deleteMemory(actor(req).id, id);
});

export const deleteMemoryAll = endpoint(async (req: Request) => {
  empty.parse(req.body ?? {});
  return clearAllMemories(actor(req).id);
});

export const getSettings = endpoint(async (req: Request) => {
  empty.parse(req.query);
  return getAgentSettingsSummary(actor(req).id);
});

export const patchSettings = endpoint(async (req: Request) => {
  const { memoryEnabled } = UpdateAgentSettingsSchema.parse(req.body);
  return updateMemoryEnabled(actor(req).id, memoryEnabled);
});

export const getPlan = endpoint(async (req: Request) => {
  const { period } = z
    .strictObject({ period: z.enum(['day', 'week']).default('day') })
    .parse(req.query);
  return getActionPlan(actor(req).id, period);
});

export const getRoadmap = endpoint(async (req: Request) => {
  const { role } = z
    .strictObject({ role: z.string().trim().max(120).optional() })
    .parse(req.query);
  return getCareerRoadmap(actor(req).id, role || undefined);
});

export const getPrompts = endpoint(async (req: Request) => {
  empty.parse(req.query);
  return getSuggestedPrompts(actor(req).id);
});
