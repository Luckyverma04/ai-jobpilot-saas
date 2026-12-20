import { useState } from 'react';
import type { InterviewProfileDto } from '@jobpilot/shared';
import { Pencil, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/Loader';

interface Props {
  profiles: InterviewProfileDto[];
  selectedProfileId: string | null;
  deletingId: string | null;
  onSelect: (profile: InterviewProfileDto) => void;
  onEdit: (profile: InterviewProfileDto) => void;
  onDelete: (profileId: string) => Promise<void>;
}

const LANGUAGE_LABELS: Record<InterviewProfileDto['preferredLanguage'], string> = {
  ENGLISH: 'English',
  HINDI: 'Hindi',
  HINGLISH: 'Hinglish',
};

const DIFFICULTY_LABELS: Record<InterviewProfileDto['preferredDifficulty'], string> = {
  BEGINNER: 'Beginner',
  INTERMEDIATE: 'Intermediate',
  ADVANCED: 'Advanced',
};

export function InterviewProfileList({
  profiles,
  selectedProfileId,
  deletingId,
  onSelect,
  onEdit,
  onDelete,
}: Props) {
  const [confirmId, setConfirmId] = useState<string | null>(null);

  return (
    <Card className="border-border shadow-sm">
      <CardHeader>
        <CardTitle className="text-foreground">Saved preparation profiles</CardTitle>
        <CardDescription>
          Profiles link your resume version with target role, difficulty, and interview language.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {profiles.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            No preparation profiles created yet. Use the form above to configure your first role.
          </p>
        ) : (
          <ul className="space-y-3">
            {profiles.map((profile) => {
              const isConfirming = confirmId === profile.id;
              const isDeleting = deletingId === profile.id;
              const isSelected = selectedProfileId === profile.id;
              return (
                <li
                  key={profile.id}
                  className={`flex flex-col justify-between gap-3 rounded-xl border p-4 sm:flex-row sm:items-center ${
                    isSelected ? 'border-primary/50 bg-primary/10' : 'border-border bg-muted/35'
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-foreground">{profile.targetRole}</span>
                      <Badge variant="outline" className="border-primary/30 bg-primary/10 text-primary">
                        {DIFFICULTY_LABELS[profile.preferredDifficulty]}
                      </Badge>
                      <Badge variant="violet">
                        {LANGUAGE_LABELS[profile.preferredLanguage]}
                      </Badge>
                      {profile.experienceLevel && (
                        <Badge variant="secondary">{profile.experienceLevel}</Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {profile.structuredProfile?.resumeTitle
                        ? `Resume: ${profile.structuredProfile.resumeTitle}${
                            profile.structuredProfile.resumeVersionNumber != null
                              ? ` (v${profile.structuredProfile.resumeVersionNumber})`
                              : ''
                          } · ${profile.structuredProfile.skillCount} indexed skills`
                        : 'Role-only preparation profile'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={isSelected ? 'default' : 'secondary'}
                      onClick={() => onSelect(profile)}
                      disabled={Boolean(deletingId)}
                    >
                      {isSelected ? 'Selected' : 'Inspect intelligence'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => onEdit(profile)}
                      disabled={Boolean(deletingId)}
                    >
                      <Pencil className="mr-1.5 h-3.5 w-3.5" />
                      Edit
                    </Button>
                    {isConfirming ? (
                      <div className="flex items-center gap-1.5" role="alertdialog" aria-label={`Confirm deleting ${profile.targetRole}`}>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={isDeleting}
                          onClick={async () => {
                            await onDelete(profile.id);
                            setConfirmId(null);
                          }}
                        >
                          {isDeleting ? <Spinner /> : null}
                          Confirm delete
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={isDeleting}
                          onClick={() => setConfirmId(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmId(profile.id)}
                        disabled={Boolean(deletingId)}
                        aria-label={`Delete ${profile.targetRole}`}
                      >
                        <Trash2 className="mr-1.5 h-3.5 w-3.5 text-destructive" />
                        Delete
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
