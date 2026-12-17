import { literalRoles, tenure, statedYears } from './tenure.js';
import { ParsedResumeContentSchema, type JobPreferenceDto } from '@jobpilot/shared';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, active, denied } from '../auth/session.js';
import { preferences } from '../job-preferences/preferences.service.js';

export interface Candidate {
  skills: string[];
  evidence: string[];
  titles: string[];
  workHistory?: ReturnType<typeof tenure>['history'];
  years: number | null;
  profileLocation?: string | null;
  emailVerified?: boolean;
  preference: JobPreferenceDto;
  resumeVersionId: string | null;
}
export function hasEvidence(candidate: Candidate) {
  return (
    candidate.skills.length > 0 ||
    candidate.evidence.some((s) => s.trim().length > 0) ||
    candidate.titles.some((t) => t.trim().length > 0) ||
    candidate.years != null
  );
}
const cleanTitle = (value: string | null | undefined) =>
  value?.replace(/\.(pdf|docx)$/i, '').trim() || '';
export async function snapshot(
  userId: string,
  resumeId?: string,
  roleQuery?: string,
): Promise<Candidate> {
  const preference = await preferences(userId);
  const where = { userId };
  const client = db();
  const person = await client.user.findFirst({
    where: { id: userId, ...active },
    select: {
      emailVerified: true,
      profile: true,
      skills: { where, orderBy: { id: 'asc' } },
      education: { where, orderBy: { id: 'asc' } },
      experience: { where, orderBy: { id: 'asc' } },
    },
  });
  if (!person) throw denied();
  const { profile, skills, education, experience } = person;
  if (profile) assertOwnership(userId, profile);
  for (const row of [...skills, ...education, ...experience]) assertOwnership(userId, row);
  const resumeSelect = {
    userId: true,
    title: true,
    targetRole: true,
    activeVersion: {
      select: {
        id: true,
        userId: true,
        extractedText: true,
        parsedData: { select: { userId: true, structuredData: true, userEdited: true } },
      },
    },
  } as const;
  let resume = resumeId
    ? await client.resume.findFirst({
        where: { userId, id: resumeId, deletedAt: null },
        select: resumeSelect,
      })
    : preference.defaultResumeId
      ? await client.resume.findFirst({
          where: { userId, id: preference.defaultResumeId, deletedAt: null },
          select: resumeSelect,
        })
      : null;
  if (resumeId) assertOwnership(userId, resume);
  if (!resumeId && !resume) {
    resume = await client.resume.findFirst({
      where: { userId, deletedAt: null },
      orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
      select: resumeSelect,
    });
  }
  if (resume) assertOwnership(userId, resume);
  const version = resume?.activeVersion;
  if (version) assertOwnership(userId, version);
  const record = version?.parsedData;
  if (record) assertOwnership(userId, record);
  const parsed = ParsedResumeContentSchema.safeParse(record?.structuredData).data;
  const resumeTitles = [cleanTitle(resume?.targetRole), cleanTitle(resume?.title)].filter(Boolean);
  const raw = record?.userEdited ? '' : (version?.extractedText ?? '');
  const resumeRoles = parsed?.experience.length ? parsed.experience : literalRoles(raw);
  const { history, months } = tenure([...experience, ...resumeRoles]);
  const priorTitles = [...history.map((e) => e.title), ...resumeTitles];
  const baseTitles = preference.jobTitles.length ? preference.jobTitles : priorTitles;
  const titles = [...new Set([...(roleQuery?.trim() ? [roleQuery.trim()] : []), ...baseTitles])];
  const evidence = [
    profile?.summary,
    ...experience.flatMap((e) => [e.title, e.description]),
    ...education.flatMap((e) => [e.degree, e.fieldOfStudy]),
    // An edited version is authoritative. Do not reintroduce removed claims.
    !record?.userEdited ? version?.extractedText : null,
    parsed?.basics.summary,
    ...(parsed?.experience.flatMap((e) => [e.title, ...e.bullets]) ?? []),
    ...(parsed?.education.flatMap((e) => [e.degree, e.fieldOfStudy]) ?? []),
    ...(parsed?.projects.flatMap((e) => [e.description, ...e.technologies]) ?? []),
    ...(parsed?.certifications.map((e) => e.name) ?? []),
  ].filter((s): s is string => !!s);
  return {
    preference,
    skills: [...skills.map((s) => s.name), ...(parsed?.skills.map((s) => s.name) ?? [])],
    evidence,
    titles,
    workHistory: history,
    years:
      months == null
        ? (profile?.yearsOfExperience ??
          parsed?.totalYearsExperience ??
          statedYears(parsed?.basics.summary ?? '') ??
          statedYears(profile?.summary ?? '') ??
          statedYears(raw))
        : months / 12,
    profileLocation: profile?.location ?? null,
    emailVerified: person.emailVerified,
    resumeVersionId: version?.id ?? null,
  };
}
