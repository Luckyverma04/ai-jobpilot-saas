import { usePracticeDefaults } from './PracticePreferences';
import { useState, type FormEvent } from 'react';
import {
  ExperienceLevel,
  type InterviewDifficulty,
  type InterviewLanguage,
  type InterviewProfileCreateDto,
  type InterviewProfileDto,
  type InterviewProfileUpdateDto,
  type InterviewResumeOptionDto,
} from '@jobpilot/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/Loader';

interface Props {
  resumes: InterviewResumeOptionDto[];
  editingProfile: InterviewProfileDto | null;
  pending: boolean;
  serverError: string | null;
  onCancelEdit: () => void;
  onCreate: (payload: InterviewProfileCreateDto) => Promise<void>;
  onUpdate: (profileId: string, payload: InterviewProfileUpdateDto) => Promise<void>;
}

const EXPERIENCE_LABELS: Record<ExperienceLevel, string> = {
  [ExperienceLevel.ENTRY]: 'Entry level',
  [ExperienceLevel.MID]: 'Mid level',
  [ExperienceLevel.SENIOR]: 'Senior',
  [ExperienceLevel.LEAD]: 'Lead',
  [ExperienceLevel.EXECUTIVE]: 'Executive',
};

export function InterviewProfileForm({
  resumes,
  editingProfile,
  pending,
  serverError,
  onCancelEdit,
  onCreate,
  onUpdate,
}: Props) {
  const { value } = usePracticeDefaults();
  const requested = new URLSearchParams(window.location.search).get('resumeId');
  const defaultResume =
    resumes.find((r) => r.id === requested) ?? resumes.find((r) => r.isDefault) ?? resumes[0];
  const [resumeId, setResumeId] = useState<string>(
    editingProfile ? (editingProfile.resumeId ?? '') : (defaultResume?.id ?? ''),
  );
  const [targetRole, setTargetRole] = useState<string>(
    editingProfile?.targetRole ?? defaultResume?.targetRole ?? '',
  );
  const [experienceLevel, setExperienceLevel] = useState<string>(
    editingProfile?.experienceLevel ?? '',
  );
  const [difficulty, setDifficulty] = useState<InterviewDifficulty>(
    editingProfile?.preferredDifficulty ?? value.difficulty,
  );
  const [language, setLanguage] = useState<InterviewLanguage>(
    editingProfile?.preferredLanguage ?? value.language,
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;

    const trimmedRole = targetRole.trim();
    if (trimmedRole.length < 2 || trimmedRole.length > 120) {
      setValidationError('Enter a target role between 2 and 120 characters.');
      return;
    }
    setValidationError(null);

    if (editingProfile) {
      await onUpdate(editingProfile.id, {
        resumeId: resumeId ? resumeId : null,
        targetRole: trimmedRole,
        experienceLevel: experienceLevel ? (experienceLevel as ExperienceLevel) : null,
        preferredDifficulty: difficulty,
        preferredLanguage: language,
      });
      return;
    }

    await onCreate({
      ...(resumeId ? { resumeId } : {}),
      targetRole: trimmedRole,
      ...(experienceLevel ? { experienceLevel: experienceLevel as ExperienceLevel } : {}),
      preferredDifficulty: difficulty,
      preferredLanguage: language,
    });
  }

  return (
    <Card className="border-indigo-100 shadow-sm">
      <CardHeader>
        <CardTitle className="text-slate-900">
          {editingProfile ? 'Edit preparation profile' : 'Create preparation profile'}
        </CardTitle>
        <CardDescription>
          Choose a resume, target role, difficulty, and interview language to configure practice.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={handleSubmit} noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block space-y-1.5 text-sm">
              <span className="font-medium text-slate-700">Resume (optional)</span>
              <select
                aria-label="Resume"
                value={resumeId}
                onChange={(e) => setResumeId(e.target.value)}
                disabled={pending}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
              >
                <option value="">Role-only (no resume attached)</option>
                {resumes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                    {r.isDefault ? ' (Default)' : ''}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1.5 text-sm">
              <span className="font-medium text-slate-700">Target role *</span>
              <input
                type="text"
                aria-label="Target role"
                placeholder="e.g. Backend Engineer"
                value={targetRole}
                onChange={(e) => setTargetRole(e.target.value)}
                disabled={pending}
                maxLength={120}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
              />
            </label>

            <label className="block space-y-1.5 text-sm">
              <span className="font-medium text-slate-700">Experience level</span>
              <select
                aria-label="Experience level"
                value={experienceLevel}
                onChange={(e) => setExperienceLevel(e.target.value)}
                disabled={pending}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
              >
                <option value="">Unspecified</option>
                {Object.entries(EXPERIENCE_LABELS).map(([val, label]) => (
                  <option key={val} value={val}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1.5 text-sm">
                <span className="font-medium text-slate-700">Difficulty</span>
                <select
                  aria-label="Difficulty"
                  value={difficulty}
                  onChange={(e) => setDifficulty(e.target.value as InterviewDifficulty)}
                  disabled={pending}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
                >
                  <option value="BEGINNER">Beginner</option>
                  <option value="INTERMEDIATE">Intermediate</option>
                  <option value="ADVANCED">Advanced</option>
                </select>
              </label>

              <label className="block space-y-1.5 text-sm">
                <span className="font-medium text-slate-700">Language</span>
                <select
                  aria-label="Interview language"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as InterviewLanguage)}
                  disabled={pending}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
                >
                  <option value="ENGLISH">English</option>
                  <option value="HINDI">Hindi</option>
                  <option value="HINGLISH">Hinglish</option>
                </select>
              </label>
            </div>
          </div>

          {validationError && (
            <p
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
              role="alert"
            >
              {validationError}
            </p>
          )}

          {serverError && !validationError && (
            <p
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
              role="alert"
            >
              {serverError}
            </p>
          )}

          <div className="save-strip flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="submit"
              disabled={pending}
              className="bg-indigo-600 text-white hover:bg-indigo-700"
            >
              {pending ? <Spinner /> : null}
              {editingProfile ? 'Save changes' : 'Create profile'}
            </Button>
            {editingProfile && (
              <Button type="button" variant="outline" onClick={onCancelEdit} disabled={pending}>
                Cancel
              </Button>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
