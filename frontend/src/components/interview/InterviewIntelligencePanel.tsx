import { useState } from 'react';
import type {
  InterviewProfileDto,
  InterviewUserCorrectionsDto,
  TechnologyEvidenceDto,
} from '@jobpilot/shared';
import { AlertCircle, CheckCircle2, Code2, Cpu, RefreshCw, Save, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/Loader';

interface Props {
  profile: InterviewProfileDto;
  analyzing: boolean;
  savingCorrections: boolean;
  cacheStatus: 'cached' | 'fresh' | null;
  error: string | null;
  onAnalyze: (forceRefresh: boolean) => Promise<void>;
  onSaveCorrections: (payload: InterviewUserCorrectionsDto) => Promise<void>;
}

function proficiencyBadgeClass(proficiency: TechnologyEvidenceDto['proficiency']): string {
  switch (proficiency) {
    case 'DEMONSTRATED':
      return 'border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300';
    case 'PRACTICED':
      return 'border-primary/35 bg-primary/10 text-primary';
    case 'LEARNING':
      return 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300';
    default:
      return 'border-border bg-muted/50 text-muted-foreground';
  }
}

export function InterviewIntelligencePanel({
  profile,
  analyzing,
  savingCorrections,
  cacheStatus,
  error,
  onAnalyze,
  onSaveCorrections,
}: Props) {
  const intel = profile.intelligence ?? null;
  const savedCorrections = profile.userCorrections ?? null;

  const [editing, setEditing] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState<string>(
    savedCorrections?.professionalSummary ?? intel?.professionalSummary ?? '',
  );
  const [learningKeys, setLearningKeys] = useState<string[]>(
    savedCorrections?.learningSkillKeys ?? [],
  );
  const [removedKeys, setRemovedKeys] = useState<string[]>(
    savedCorrections?.removedSkillKeys ?? [],
  );
  const [addedSkillName, setAddedSkillName] = useState('');
  const [addedSkills, setAddedSkills] = useState<
    NonNullable<InterviewUserCorrectionsDto['addedSkills']>
  >(savedCorrections?.addedSkills ?? []);

  function openEditor() {
    setSummaryDraft(savedCorrections?.professionalSummary ?? intel?.professionalSummary ?? '');
    setLearningKeys(savedCorrections?.learningSkillKeys ?? []);
    setRemovedKeys(savedCorrections?.removedSkillKeys ?? []);
    setAddedSkills(savedCorrections?.addedSkills ?? []);
    setEditing(true);
  }

  function toggleLearning(key: string) {
    setLearningKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }

  function toggleRemoved(key: string) {
    setRemovedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }

  const effectiveSkills = (intel?.technologyEvidence ?? [])
    .filter((s) => !(savedCorrections?.removedSkillKeys ?? []).includes(s.canonicalKey))
    .map((s) =>
      (savedCorrections?.learningSkillKeys ?? []).includes(s.canonicalKey)
        ? { ...s, proficiency: 'LEARNING' as const, isLearningOnly: true, source: 'USER_CORRECTION' as const }
        : s,
    );

  return (
    <Card className="border-primary/35 shadow-sm">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle className="flex flex-wrap items-center gap-2 text-foreground">
            <Cpu className="h-4 w-4 text-primary" />
            Resume Intelligence — {profile.targetRole}
            {cacheStatus === 'cached' && (
              <Badge variant="outline" className="border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300">
                Cached analysis reused
              </Badge>
            )}
            {cacheStatus === 'fresh' && (
              <Badge variant="outline" className="border-primary/35 bg-primary/10 text-primary">
                Fresh analysis completed
              </Badge>
            )}
            {savedCorrections && (
              <Badge variant="outline" className="border-violet-200 bg-violet-50 text-violet-700">
                User corrections active
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            Evidence-grounded skills, projects, and work history. Confidence reflects extraction certainty, not seniority.
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={intel ? 'outline' : 'default'}
            disabled={analyzing || savingCorrections}
            onClick={() => void onAnalyze(false)}
            className={intel ? undefined : 'bg-primary text-primary-foreground hover:bg-primary/90'}
          >
            {analyzing ? <Spinner /> : <Sparkles className="mr-1.5 h-3.5 w-3.5" />}
            {intel ? 'Analyze (cache-aware)' : 'Analyze resume intelligence'}
          </Button>
          {intel && (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={analyzing || savingCorrections}
                onClick={() => void onAnalyze(true)}
              >
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                Re-run
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={analyzing || savingCorrections}
                onClick={openEditor}
              >
                Review &amp; correct
              </Button>
            </>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-6">
        {error && (
          <div
            className="flex items-center gap-2 rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {!intel ? (
          <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            Click &ldquo;Analyze resume intelligence&rdquo; to extract categorized skills, technology evidence, and structured project details for this profile.
          </p>
        ) : (
          <>
            {editing && (
              <div className="space-y-4 rounded-xl border border-violet-200 bg-violet-50/40 p-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-semibold text-foreground">
                    Review &amp; override extracted details (original resume evidence remains preserved)
                  </h4>
                </div>
                <label className="block space-y-1 text-sm">
                  <span className="font-medium text-muted-foreground">Corrected professional summary</span>
                  <textarea
                    rows={3}
                    value={summaryDraft}
                    maxLength={2000}
                    onChange={(e) => setSummaryDraft(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                  />
                </label>

                <div className="space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">
                    Mark skills as learning-only or remove inaccurate extractions:
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {intel.technologyEvidence.map((item) => {
                      const isLearning = learningKeys.includes(item.canonicalKey);
                      const isRemoved = removedKeys.includes(item.canonicalKey);
                      return (
                        <div
                          key={item.canonicalKey}
                          className="flex items-center gap-1 rounded-lg border bg-card px-2 py-1 text-xs"
                        >
                          <span className={isRemoved ? 'line-through text-muted-foreground' : 'font-medium'}>
                            {item.name}
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleLearning(item.canonicalKey)}
                            className={`rounded px-1.5 py-0.5 text-[11px] ${
                              isLearning
                                ? 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
                                : 'bg-muted/50 text-muted-foreground'
                            }`}
                          >
                            {isLearning ? 'Learning ✓' : 'Mark learning'}
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleRemoved(item.canonicalKey)}
                            className={`rounded px-1.5 py-0.5 text-[11px] ${
                              isRemoved
                                ? 'bg-destructive/10 text-destructive'
                                : 'bg-muted/50 text-muted-foreground'
                            }`}
                          >
                            {isRemoved ? 'Restore' : 'Hide'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap items-end gap-2">
                  <label className="block flex-1 space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Add missed skill</span>
                    <input
                      type="text"
                      value={addedSkillName}
                      onChange={(e) => setAddedSkillName(e.target.value)}
                      placeholder="e.g. GraphQL"
                      className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm"
                    />
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const clean = addedSkillName.trim();
                      if (!clean) return;
                      setAddedSkills((prev) => [
                        ...prev,
                        { name: clean, category: 'OTHER', proficiency: 'PRACTICED' },
                      ]);
                      setAddedSkillName('');
                    }}
                  >
                    Add skill
                  </Button>
                </div>

                {addedSkills.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {addedSkills.map((s, idx) => (
                      <Badge key={`${s.name}-${idx}`} variant="secondary">
                        + {s.name}
                      </Badge>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={savingCorrections}
                    className="bg-primary text-primary-foreground hover:bg-primary/90"
                    onClick={async () => {
                      await onSaveCorrections({
                        professionalSummary: summaryDraft.trim() || null,
                        learningSkillKeys: learningKeys,
                        removedSkillKeys: removedKeys,
                        addedSkills,
                      });
                      setEditing(false);
                    }}
                  >
                    {savingCorrections ? <Spinner /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
                    Save corrections
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={savingCorrections}
                    onClick={() => setEditing(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {/* Summary + Categorized Skills Overview */}
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="rounded-xl border bg-muted/50 p-4 lg:col-span-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Summary ({savedCorrections?.professionalSummary !== undefined ? 'Corrected' : 'Extracted'})
                </p>
                <p className="mt-1.5 text-sm text-muted-foreground">
                  {savedCorrections?.professionalSummary ??
                    intel.professionalSummary ??
                    'No summary found in the selected resume.'}
                </p>
                {intel.relevantExperienceMonths != null && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Relevant calculated duration: {intel.relevantExperienceMonths} months
                  </p>
                )}
              </div>

              <div className="rounded-xl border bg-muted/50 p-4 space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Skill taxonomy
                </p>
                <div className="space-y-1 text-xs text-muted-foreground">
                  <p>
                    <strong>Languages:</strong>{' '}
                    {intel.categorizedSkills.languages.join(', ') || 'None'}
                  </p>
                  <p>
                    <strong>Frameworks:</strong>{' '}
                    {intel.categorizedSkills.frameworks.join(', ') || 'None'}
                  </p>
                  <p>
                    <strong>Databases:</strong>{' '}
                    {intel.categorizedSkills.databases.join(', ') || 'None'}
                  </p>
                  <p>
                    <strong>Cloud &amp; Tools:</strong>{' '}
                    {[
                      ...intel.categorizedSkills.cloudPlatforms,
                      ...intel.categorizedSkills.tools,
                    ].join(', ') || 'None'}
                  </p>
                </div>
              </div>
            </div>

            {/* Technology Evidence */}
            <div className="space-y-2">
              <h4 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <CheckCircle2 className="h-4 w-4 text-teal-700 dark:text-teal-300" />
                Technology evidence ({effectiveSkills.length + (savedCorrections?.addedSkills?.length ?? 0)})
              </h4>
              {effectiveSkills.length === 0 && !(savedCorrections?.addedSkills?.length) ? (
                <p className="text-sm text-muted-foreground">No structured technical skills detected yet.</p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {effectiveSkills.map((skill) => (
                    <div key={skill.canonicalKey} className="rounded-lg border p-3 text-xs space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-semibold text-foreground">{skill.name}</span>
                        <div className="flex flex-wrap gap-1">
                          <Badge variant="outline" className="text-[10px]">
                            {skill.evidenceType}
                          </Badge>
                          <Badge
                            variant="outline"
                            className={`text-[10px] ${proficiencyBadgeClass(skill.proficiency)}`}
                          >
                            {skill.proficiency}
                          </Badge>
                        </div>
                      </div>
                      <p className="text-muted-foreground">{skill.evidence}</p>
                      <p className="text-[11px] text-muted-foreground">
                        Extraction confidence: {Math.round(skill.confidence * 100)}% · Source: {skill.source}
                      </p>
                    </div>
                  ))}
                  {(savedCorrections?.addedSkills ?? []).map((added, idx) => (
                    <div
                      key={`${added.name}-${idx}`}
                      className="rounded-lg border border-violet-200 bg-violet-50/40 p-3 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-foreground">{added.name}</span>
                        <Badge variant="outline" className="border-violet-200 text-violet-800 text-[10px]">
                          USER_CORRECTION
                        </Badge>
                      </div>
                      <p className="text-muted-foreground">
                        {added.note || 'Added manually during candidate review.'}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Project Deep Extraction */}
            <div className="space-y-2">
              <h4 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <Code2 className="h-4 w-4 text-primary" />
                Extracted projects ({intel.projects.length})
              </h4>
              {intel.projects.length === 0 ? (
                <p className="text-sm text-muted-foreground">No structured projects found in resume.</p>
              ) : (
                <div className="space-y-3">
                  {intel.projects.map((proj) => (
                    <div key={proj.id} className="rounded-xl border p-4 text-xs space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-foreground">{proj.title}</span>
                        <div className="flex flex-wrap gap-1">
                          {proj.technicalStack.map((tech) => (
                            <Badge key={tech} variant="secondary" className="text-[10px]">
                              {tech}
                            </Badge>
                          ))}
                        </div>
                      </div>
                      <p className="text-muted-foreground">
                        <strong>Purpose:</strong> {proj.purpose}
                      </p>
                      <p className="text-muted-foreground">
                        <strong>Contribution:</strong> {proj.candidateContribution}
                      </p>
                      {proj.possibleInterviewTopics.length > 0 && (
                        <p className="text-primary">
                          <strong>Possible interview topics:</strong>{' '}
                          {proj.possibleInterviewTopics.join(' · ')}
                        </p>
                      )}
                      {proj.missingImplementationDetails.length > 0 && (
                        <p className="text-amber-800 dark:text-amber-300">
                          <strong>Missing details:</strong>{' '}
                          {proj.missingImplementationDetails.join(' · ')}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Work History, Internships, Education, Certifications & Achievements */}
            <div className="grid gap-4 sm:grid-cols-2 text-xs">
              <div className="rounded-xl border p-4 space-y-1.5">
                <p className="font-semibold text-foreground">
                  Employment &amp; Internships ({intel.employmentHistory.length} roles ·{' '}
                  {intel.internships.length} internships)
                </p>
                {[...intel.employmentHistory, ...intel.internships].length === 0 ? (
                  <p className="text-muted-foreground">No work entries extracted.</p>
                ) : (
                  <ul className="space-y-1 text-muted-foreground">
                    {[...intel.employmentHistory, ...intel.internships].map((w, i) => (
                      <li key={`${w.company}-${i}`}>
                        <strong>{w.title}</strong> — {w.company}
                        {w.isInternship ? ' (Internship)' : ''}
                        {w.period ? ` · ${w.period}` : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-xl border p-4 space-y-1.5">
                <p className="font-semibold text-foreground">
                  Education, Certifications &amp; Achievements
                </p>
                {intel.education.length === 0 &&
                intel.certifications.length === 0 &&
                intel.achievements.length === 0 ? (
                  <p className="text-muted-foreground">No education or certifications extracted.</p>
                ) : (
                  <ul className="space-y-1 text-muted-foreground">
                    {intel.education.map((edu, i) => (
                      <li key={`edu-${i}`}>
                        {edu.degree || 'Degree'} {edu.fieldOfStudy ? `in ${edu.fieldOfStudy}` : ''} —{' '}
                        {edu.institution}
                      </li>
                    ))}
                    {intel.certifications.map((c, i) => (
                      <li key={`cert-${i}`}>Cert: {c.name}</li>
                    ))}
                    {intel.achievements.slice(0, 5).map((a, i) => (
                      <li key={`ach-${i}`}>Achievement: {a}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
