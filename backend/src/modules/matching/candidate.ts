import { ParsedResumeContentSchema, type JobPreferenceDto } from '@jobpilot/shared';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db, active, denied } from '../auth/session.js';
import { preferences } from '../job-preferences/preferences.service.js';

export interface Candidate {
  skills: string[];
  evidence: string[];
  titles: string[];
  years: number | null;
  preference: JobPreferenceDto;
  resumeVersionId: string | null;
}
export function hasEvidence(candidate: Candidate) {
  return (
    candidate.skills.length > 0 ||
    candidate.evidence.some((s) => s.trim().length > 0) ||
    candidate.years != null
  );
}
export async function snapshot(userId: string, resumeId?: string): Promise<Candidate> {
  const preference = await preferences(userId);
  const where = { userId };
  const client = db();
  const person = await client.user.findFirst({
    where: { id: userId, ...active },
    select: {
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
  const selected = resumeId ?? preference.defaultResumeId;
  const resume = await client.resume.findFirst({
    where: { userId, deletedAt: null, ...(selected ? { id: selected } : { isDefault: true }) },
    select: {
      userId: true,
      activeVersion: {
        select: {
          id: true,
          userId: true,
          extractedText: true,
          parsedData: { select: { userId: true, structuredData: true, userEdited: true } },
        },
      },
    },
  });
  if (selected || resume) assertOwnership(userId, resume);
  const version = resume?.activeVersion;
  if (version) assertOwnership(userId, version);
  const record = version?.parsedData;
  if (record) assertOwnership(userId, record);
  const parsed = ParsedResumeContentSchema.safeParse(record?.structuredData).data;
  const priorTitles = [
    ...experience.map((e) => e.title),
    ...(parsed?.experience.map((e) => e.title) ?? []),
  ];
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
    titles: preference.jobTitles.length ? preference.jobTitles : priorTitles,
    years: profile?.yearsOfExperience ?? parsed?.totalYearsExperience ?? null,
    resumeVersionId: version?.id ?? null,
  };
}
