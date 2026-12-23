import type { Request } from 'express';
import { z } from 'zod';
import {
  ChangePasswordSchema,
  UpdateUserProfileSchema,
  UserSkillSchema,
  EducationSchema,
  ExperienceSchema,
  AiPrivacyStatusSchema,
  UpdateAiPrivacySchema,
} from '@jobpilot/shared';
import { privacyStatus, setAiConsent } from '../ai/privacy.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, actor, lock, cookie, options } from '../auth/session.js';
import { complete, update, change, remove, serialize } from './profile.service.js';

import { endpoint } from '../../utils/endpoint.js';
const key = (req: Request) => ({
  id: z.string().uuid().parse(req.params.id),
  userId: actor(req).id,
});

export const getProfile = endpoint(async (req) => complete(actor(req).id));
export const putProfile = endpoint(async (req) =>
  update(actor(req).id, UpdateUserProfileSchema.parse(req.body)),
);

export const getAiPrivacy = endpoint(async (req) =>
  AiPrivacyStatusSchema.parse(await privacyStatus(actor(req).id)),
);
export const putAiPrivacy = endpoint(async (req) =>
  AiPrivacyStatusSchema.parse(
    await setAiConsent(actor(req).id, UpdateAiPrivacySchema.parse(req.body).consent),
  ),
);

export const patchPassword = endpoint(async (req, res) => {
  await change(actor(req).id, ChangePasswordSchema.parse(req.body));
  res.clearCookie(cookie, options);
  return { ok: true };
});
export const deleteAccount = endpoint(async (req, res) => {
  await remove(actor(req).id);
  res.clearCookie(cookie, options);
  return { ok: true };
});

export const getSkills = endpoint(async (req) => (await complete(actor(req).id)).skills);
export const getSkillsId = endpoint(async (req) => {
  const where = key(req);
  const row = await db().userSkill.findFirst({ where });
  assertOwnership(where.userId, row);
  return row;
});
export const postSkills = endpoint(async (req) => {
  const userId = actor(req).id;
  const input = UserSkillSchema.parse(req.body);
  return db().$transaction(async (tx) => {
    await lock(tx, userId);
    return await tx.userSkill.create({ data: { ...input, userId } });
  });
}, 201);
export const putSkillsId = endpoint(async (req) => {
  const where = key(req);
  const input = UserSkillSchema.parse(req.body);
  return db().$transaction(async (tx) => {
    await lock(tx, where.userId);
    assertOwnership(where.userId, await tx.userSkill.findFirst({ where }));
    return await tx.userSkill.update({ where, data: input });
  });
});
export const deleteSkillsId = endpoint(async (req) => {
  const where = key(req);
  const result = await db().userSkill.deleteMany({ where });
  if (!result.count) assertOwnership(where.userId, null);
  return { ok: true };
});

export const getEducation = endpoint(async (req) => (await complete(actor(req).id)).education);
export const getEducationId = endpoint(async (req) => {
  const where = key(req);
  const row = await db().education.findFirst({ where });
  assertOwnership(where.userId, row);
  return serialize(row);
});
export const postEducation = endpoint(async (req) => {
  const userId = actor(req).id;
  const input = EducationSchema.parse(req.body);
  return db().$transaction(async (tx) => {
    await lock(tx, userId);
    return serialize(
      await tx.education.create({
        data: {
          ...{
            ...input,
            startDate: new Date(input.startDate),
            endDate: input.endDate ? new Date(input.endDate) : null,
          },
          userId,
        },
      }),
    );
  });
}, 201);
export const putEducationId = endpoint(async (req) => {
  const where = key(req);
  const input = EducationSchema.parse(req.body);
  return db().$transaction(async (tx) => {
    await lock(tx, where.userId);
    assertOwnership(where.userId, await tx.education.findFirst({ where }));
    return serialize(
      await tx.education.update({
        where,
        data: {
          ...input,
          startDate: new Date(input.startDate),
          endDate: input.endDate ? new Date(input.endDate) : null,
        },
      }),
    );
  });
});
export const deleteEducationId = endpoint(async (req) => {
  const where = key(req);
  const result = await db().education.deleteMany({ where });
  if (!result.count) assertOwnership(where.userId, null);
  return { ok: true };
});

export const getExperience = endpoint(async (req) => (await complete(actor(req).id)).experience);
export const getExperienceId = endpoint(async (req) => {
  const where = key(req);
  const row = await db().experience.findFirst({ where });
  assertOwnership(where.userId, row);
  return serialize(row);
});
export const postExperience = endpoint(async (req) => {
  const userId = actor(req).id;
  const input = ExperienceSchema.parse(req.body);
  return db().$transaction(async (tx) => {
    await lock(tx, userId);
    return serialize(
      await tx.experience.create({
        data: {
          ...{
            ...input,
            startDate: new Date(input.startDate),
            endDate: input.endDate ? new Date(input.endDate) : null,
          },
          userId,
        },
      }),
    );
  });
}, 201);
export const putExperienceId = endpoint(async (req) => {
  const where = key(req);
  const input = ExperienceSchema.parse(req.body);
  return db().$transaction(async (tx) => {
    await lock(tx, where.userId);
    assertOwnership(where.userId, await tx.experience.findFirst({ where }));
    return serialize(
      await tx.experience.update({
        where,
        data: {
          ...input,
          startDate: new Date(input.startDate),
          endDate: input.endDate ? new Date(input.endDate) : null,
        },
      }),
    );
  });
});
export const deleteExperienceId = endpoint(async (req) => {
  const where = key(req);
  const result = await db().experience.deleteMany({ where });
  if (!result.count) assertOwnership(where.userId, null);
  return { ok: true };
});
