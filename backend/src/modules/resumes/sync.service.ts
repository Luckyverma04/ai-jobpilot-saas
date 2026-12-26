import {
  ParsedResumeContentSchema,
  UpdateUserProfileSchema,
  UserSkillSchema,
  ExperienceSchema,
  EducationSchema,
  type ApplyResumeToProfileDto,
} from '@jobpilot/shared';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { AppError } from '../../utils/AppError.js';
import { serialized, version, type VersionKey } from './resume.service.js';

export function apply(key: VersionKey, { sections, overwrite }: ApplyResumeToProfileDto) {
  const { userId } = key;
  return serialized(userId, async (tx) => {
    await version(key, tx);
    const record = await tx.resumeParsedData.findFirst({
      where: { userId, resumeVersionId: key.id },
    });
    if (!record) throw new AppError(400, 'NO_DATA', 'Save parsed content first');
    assertOwnership(userId, record);
    const data = ParsedResumeContentSchema.parse(record.structuredData);
    let applied = 0,
      skipped = 0;
    if (sections.includes('basics')) {
      const profile = await tx.userProfile.findUnique({ where: { userId } });
      assertOwnership(userId, profile);
      const { email: _email, ...basics } = data.basics;
      const patch: Record<string, unknown> = {};
      const existing: Record<string, unknown> = profile;
      for (const [field, value] of Object.entries({
        ...basics,
        yearsOfExperience: data.totalYearsExperience,
      })) {
        if (value == null) continue;
        if (
          (!overwrite && existing[field] != null) ||
          !UpdateUserProfileSchema.safeParse({ [field]: value }).success
        ) {
          skipped++;
          continue;
        }
        patch[field] = value;
        applied++;
      }
      const validated = UpdateUserProfileSchema.parse(patch);
      if (validated.fullName)
        await tx.user.update({ where: { id: userId }, data: { fullName: validated.fullName } });
      if (Object.keys(patch).length)
        await tx.userProfile.update({ where: { userId }, data: validated });
    }
    if (sections.includes('skills')) {
      const rows = await tx.userSkill.findMany({ where: { userId } });
      const seen = new Map(rows.map((r) => [r.name.toLowerCase(), r]));
      for (const skill of data.skills) {
        const parsed = UserSkillSchema.safeParse({
          name: skill.name,
          proficiency: skill.proficiency,
          years: skill.yearsOfExperience,
        });
        if (!parsed.success) {
          skipped++;
          continue;
        }
        const old = seen.get(skill.name.toLowerCase());
        if (old) {
          assertOwnership(userId, old);
          const proficiency =
            skill.proficiency && (overwrite || !old.proficiency) ? skill.proficiency : undefined;
          const years =
            skill.yearsOfExperience != null && (overwrite || old.years == null)
              ? skill.yearsOfExperience
              : undefined;
          if (proficiency == null && years == null) {
            skipped++;
            continue;
          }
          await tx.userSkill.update({
            where: { id: old.id, userId },
            data: { proficiency: proficiency ?? undefined, years },
          });
        } else {
          const created = await tx.userSkill.create({ data: { userId, ...parsed.data } });
          seen.set(skill.name.toLowerCase(), created);
        }
        applied++;
      }
    }
    if (sections.includes('education')) {
      for (const item of data.education) {
        const parsed = EducationSchema.safeParse({
          institution: item.institution,
          degree: item.degree,
          fieldOfStudy: item.fieldOfStudy,
          startDate: item.startDate,
          endDate: item.endDate,
          current: item.current ?? (item.endDate ? false : undefined),
        });
        if (!parsed.success) {
          skipped++;
          continue;
        }
        const v = parsed.data;
        const startDate = new Date(v.startDate);
        const endDate = v.endDate ? new Date(v.endDate) : null;
        const old = await tx.education.findFirst({
          where: { userId, startDate, institution: v.institution, degree: v.degree ?? null },
        });
        if (old) {
          assertOwnership(userId, old);
          if (!overwrite) {
            skipped++;
            continue;
          }
          await tx.education.update({
            where: { id: old.id, userId },
            data: {
              fieldOfStudy: v.fieldOfStudy ?? undefined,
              current: v.current,
              endDate: v.current ? null : (endDate ?? undefined),
            },
          });
        } else await tx.education.create({ data: { ...v, startDate, endDate, userId } });
        applied++;
      }
    }
    if (sections.includes('experience')) {
      for (const item of data.experience) {
        const parsed = ExperienceSchema.safeParse({
          company: item.company,
          title: item.title,
          location: item.location,
          description: item.bullets.join('\n') || null,
          startDate: item.startDate,
          endDate: item.endDate,
          current: item.current ?? (item.endDate ? false : undefined),
        });
        if (!parsed.success) {
          skipped++;
          continue;
        }
        const v = parsed.data;
        const startDate = new Date(v.startDate);
        const endDate = v.endDate ? new Date(v.endDate) : null;
        const old = await tx.experience.findFirst({
          where: { userId, startDate, company: v.company, title: v.title },
        });
        if (old) {
          assertOwnership(userId, old);
          if (!overwrite) {
            skipped++;
            continue;
          }
          await tx.experience.update({
            where: { id: old.id, userId },
            data: {
              location: v.location ?? undefined,
              description: v.description ?? undefined,
              current: v.current,
              endDate: v.current ? null : (endDate ?? undefined),
            },
          });
        } else await tx.experience.create({ data: { ...v, startDate, endDate, userId } });
        applied++;
      }
    }
    return { applied, skipped };
  });
}
