import { AiPrivacySettings } from '@/components/privacy/AiPrivacySettings';
import { DataExport } from '@/components/privacy/DataExport';
import { Link } from 'react-router-dom';
import { LogoutButton } from '@/components/WorkspaceTools';
import { PracticePreferences } from '@/components/interview/PracticePreferences';
import { WorkspaceSettings } from '@/components/Workspace';
import { COLOR_PALETTES, PALETTE_STORAGE_KEY, THEME_STORAGE_KEY, useTheme } from '@/components/theme/ThemeProvider';
import { Loader } from '@/components/ui/Loader';
import { lazy, Suspense, useId, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  UserSkillSchema,
  EducationSchema,
  ExperienceSchema,
  UpdateUserProfileSchema,
  CompleteProfileSchema,
  ChangePasswordSchema,
  EmploymentType,
  WorkMode,
} from '@jobpilot/shared';
import { ApiClientError, authorized, useSession, setSession, updateUser } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Sheet } from '@/components/ResultTools';
import { DiscoverySettings } from '@/components/discovery/DiscoverySettings';
import {
  CheckCircle2,
  AlertTriangle,
  KeyRound,
  Keyboard,
  Mail,
  Monitor,
  Moon,
  Palette,
  RotateCcw,
  Settings,
  Sun,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { PageHeader, Section } from '@/components/ui/PagePrimitives';

const TwoFactorCard = lazy(() => import('@/components/mfa/TwoFactorCard'));

const basic = [
  'fullName',
  'phone',
  'location',
  'linkedinUrl',
  'githubUrl',
  'portfolioUrl',
  'yearsOfExperience',
  'summary',
];
const preferences = [
  'preferredJobTitles',
  'preferredEmploymentType',
  'preferredCountries',
  'workMode',
  'salaryMin',
  'salaryMax',
  'currency',
  'workAuthorization',
  'visaSponsorshipRequired',
];
const dates = ['startDate', 'endDate', 'current'];
const collections = {
  skills: {
    title: 'Skills',
    fields: ['name', 'proficiency', 'years'],
    schema: UserSkillSchema,
  },
  experience: {
    title: 'Work experience',
    fields: ['company', 'title', 'location', ...dates, 'description'],
    schema: ExperienceSchema,
  },
  education: {
    title: 'Education',
    fields: ['institution', 'degree', 'fieldOfStudy', ...dates],
    schema: EducationSchema,
  },
};
type Kind = keyof typeof collections;
type Values = Record<string, unknown>;
const options: Record<string, string[]> = {
  preferredEmploymentType: Object.values(EmploymentType),
  workMode: Object.values(WorkMode),
  visaSponsorshipRequired: ['Yes', 'No'],
};
const label: Record<string, string> = {
  linkedinUrl: 'LinkedIn URL',
  githubUrl: 'GitHub URL',
  portfolioUrl: 'Portfolio URL',
  preferredJobTitles: 'Job titles (comma separated)',
  preferredCountries: 'Countries (comma separated)',
  currency: 'Currency (3-letter code)',
  salaryMin: 'Minimum salary',
  salaryMax: 'Maximum salary',
  visaSponsorshipRequired: 'Visa sponsorship required?',
  years: 'Years of practice',
  current: 'Currently here',
};
function fieldType(name: string) {
  if (['years', 'yearsOfExperience', 'salaryMin', 'salaryMax'].includes(name)) return 'number';
  if (name.endsWith('Date')) return 'date';
  if (name.endsWith('Url')) return 'url';
  if (name.endsWith('Password')) return 'password';
  return 'text';
}
function Form({
  fields,
  schema,
  initial = {},
  save,
  cancel,
}: {
  fields: string[];
  schema: z.ZodType<Values, Values>;
  initial?: Values;
  save: (data: Values) => Promise<void>;
  cancel?: () => void;
}) {
  const defaults = Object.fromEntries(
    fields.map((key) => {
      const v = initial[key];
      return [
        key,
        Array.isArray(v)
          ? v.join(', ')
          : key === 'current'
            ? (v ?? false)
            : typeof v === 'boolean'
              ? v
                ? 'Yes'
                : 'No'
              : (v ?? ''),
      ];
    }),
  );
  const controlId = useId();
  const {
    register,
    handleSubmit,
    formState: { errors },
    reset,
  } = useForm<Values>({
    defaultValues: defaults,
    resolver: zodResolver(schema),
  });
  const mutation = useMutation({
    mutationFn: save,
    onSuccess: () => {
      if (!Object.keys(initial).length) reset();
    },
  });
  return (
    <form
      noValidate
      className="grid gap-4 sm:grid-cols-2"
      onSubmit={handleSubmit((data) => {
        if (!mutation.isPending) mutation.mutate(data);
      })}
      onChange={() => {
        if (!mutation.isPending) mutation.reset();
      }}
    >
      {fields.map((name) => {
        const type = fieldType(name);
        const props = {
          id: controlId + name,
          'aria-invalid': !!errors[name],
          'aria-describedby': errors[name] ? controlId + name + '-error' : undefined,
          ...register(name, {
            setValueAs: (v: unknown) => {
              if (name === 'current') return Boolean(v);
              if (['preferredJobTitles', 'preferredCountries'].includes(name)) {
                if (v == null) return [];
                return String(v)
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean);
              }
              if (v == null || (typeof v === 'string' && v.trim() === '')) return null;
              if (name === 'visaSponsorshipRequired') return v === 'Yes';
              return type === 'number' ? Number(v) : v;
            },
          }),
        };
        return (
          <label htmlFor={controlId + name} key={name} className="min-w-0 text-sm font-medium">
            {label[name] ??
              name.charAt(0).toUpperCase() +
                name.slice(1).replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase())}
            {options[name] ? (
              <select className="field" {...props}>
                <option value="">Unspecified</option>
                {options[name]?.map((value) => (
                  <option key={value} value={value}>
                    {value.replace(/_/g, ' ')}
                  </option>
                ))}
              </select>
            ) : name === 'current' ? (
              <input className="ml-3" type="checkbox" {...props} />
            ) : ['summary', 'description'].includes(name) ? (
              <textarea className="field" {...props} />
            ) : (
              <input
                type={type}
                step={name === 'years' ? 'any' : undefined}
                className="field"
                {...props}
              />
            )}
            {errors[name] && (
              <span
                id={controlId + name + '-error'}
                role="alert"
                className="mt-1 block text-xs text-destructive"
              >
                {String(errors[name]?.message)}
              </span>
            )}
          </label>
        );
      })}
      <div className="save-strip flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button loading={mutation.isPending}>
          {mutation.isPending ? 'Saving…' : cancel ? 'Save entry' : 'Save changes'}
        </Button>
        {!cancel && (
          <Button
            type="button"
            variant="secondary"
            disabled={mutation.isPending}
            onClick={() => {
              reset(defaults);
              mutation.reset();
            }}
          >
            Reset changes
          </Button>
        )}
        {cancel && (
          <Button type="button" variant="secondary" onClick={cancel}>
            Cancel
          </Button>
        )}
        {mutation.isSuccess && (
          <span role="status" className="text-sm text-emerald-700 dark:text-emerald-300">
            Saved
          </span>
        )}
        {mutation.error && (
          <span role="alert" className="text-sm text-destructive">
            {mutation.error.message}
          </span>
        )}
      </div>
    </form>
  );
}
function Manager({
  kind,
  rows,
  reload,
}: {
  kind: Kind;
  rows: Array<Values & { id: string }>;
  reload: () => Promise<void>;
}) {
  const { fields, title, schema } = collections[kind];
  const [editing, setEditing] = useState<string>();
  const [message, setMessage] = useState('');
  const path = '/profile/' + kind;
  const deletion = useMutation({
    mutationFn: async (id: string) => {
      await authorized(path + '/' + id, 'DELETE');
      await reload();
      setEditing(undefined);
      setMessage('Entry removed');
    },
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {rows.map((row) => (
          <div
            key={row.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
          >
            <div className="min-w-0 flex-1 break-words text-sm">
              {fields
                .map((key) => (row[key] === true ? 'Present' : row[key]))
                .filter((v) => v != null && v !== false)
                .join(' · ')}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setEditing(row.id);
                setMessage('');
              }}
            >
              Edit
            </Button>
            <Button
              variant="ghost"
              className="text-destructive"
              size="sm"
              disabled={deletion.isPending}
              onClick={() => {
                if (window.confirm('Remove this entry?')) deletion.mutate(row.id);
              }}
            >
              Remove
            </Button>
          </div>
        ))}
        {deletion.error && (
          <p role="alert" className="text-sm text-destructive">
            {deletion.error.message}
          </p>
        )}
        {message && (
          <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">
            {message}
          </p>
        )}
        {editing ? (
          <Form
            key={editing}
            fields={fields}
            schema={schema}
            initial={rows.find((r) => r.id === editing)}
            cancel={() => setEditing(undefined)}
            save={async (data) => {
              await authorized(
                path + (editing === 'new' ? '' : '/' + editing),
                editing === 'new' ? 'POST' : 'PUT',
                data,
              );
              await reload();
              setEditing(undefined);
              setMessage('Entry saved');
            }}
          />
        ) : (
          <Button
            variant="outline"
            onClick={() => {
              setEditing('new');
              setMessage('');
            }}
          >
            + Add {kind === 'skills' ? 'skill' : kind}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
export function ProfilePage() {
  const user = useSession();
  const client = useQueryClient();
  const queryKey = ['profile', user?.id];
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) =>
      CompleteProfileSchema.parse(await authorized('/profile', 'GET', undefined, signal)),
  });
  if (query.isError)
    return (
      <div role="alert">
        Could not load profile. <Button onClick={() => void query.refetch()}>Retry</Button>
      </div>
    );
  if (!query.data) return <Loader label="Loading profile…" />;
  const { profile } = query.data;
  const reload = () => client.invalidateQueries({ queryKey });
  const save = async (data: Values) => {
    await authorized('/profile', 'PUT', data);
    if (typeof data.fullName === 'string') updateUser({ fullName: data.fullName.trim() });
    await reload();
  };
  return (
    <div className="space-y-6">
      <PageHeader
        title="Professional"
        accent="profile"
        subtitle="Add your skills and recent work so matches reflect your experience."
        icon={UserCheck}
        actions={
          <span className="inline-flex items-center rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
            {profile.email}
          </span>
        }
      />
      <nav aria-label="Profile sections" className="flex flex-wrap gap-2">
        {[
          ['#profile-basic', 'Basic info & links'],
          ['#profile-prefs', 'Job, salary & visa preferences'],
          ['#profile-skills', `Skills (${query.data.skills.length})`],
          ['#profile-experience', `Work experience (${query.data.experience.length})`],
          ['#profile-education', `Education (${query.data.education.length})`],
        ].map(([href, text]) => (
          <a
            key={href}
            href={href}
            className="rounded-xl border border-border bg-card px-3.5 py-2 text-xs font-semibold text-foreground transition hover:border-primary/40 hover:bg-primary/10"
          >
            {text}
          </a>
        ))}
      </nav>
      <Card id="profile-basic">
        <CardHeader>
          <CardTitle>Basic info & links</CardTitle>
        </CardHeader>
        <CardContent>
          <Form fields={basic} initial={profile} schema={UpdateUserProfileSchema} save={save} />
        </CardContent>
      </Card>
      <Card id="profile-prefs">
        <CardHeader>
          <CardTitle>Job, salary & visa preferences</CardTitle>
        </CardHeader>
        <CardContent>
          <Form
            fields={preferences}
            initial={profile}
            schema={UpdateUserProfileSchema}
            save={save}
          />
        </CardContent>
      </Card>
      {(['skills', 'experience', 'education'] as const).map((kind) => (
        <div key={kind} id={`profile-${kind}`}>
          <Manager kind={kind} rows={query.data[kind]} reload={reload} />
        </div>
      ))}
    </div>
  );
}
function clearBrowserSettings(userId: string, deleting = false) {
  const keys = [
    'jobpilot:display:', 'studio-recent:', 'studio-pins:',
    'jobpilot:interview:pinned:', 'jobpilot:interview:recent:',
  ];
  if (deleting) {
    keys.push('practice:', 'verification-read:', THEME_STORAGE_KEY + ':', PALETTE_STORAGE_KEY + ':');
  }
  let removed = 0;
  for (const prefix of keys) {
    const key = prefix + userId;
    if (localStorage.getItem(key) === null) continue;
    localStorage.removeItem(key);
    removed++;
  }
  return removed;
}

export function SettingsPage() {
  const user = useSession();
  const { theme, resolvedTheme, setTheme, palette, setPalette } = useTheme();
  const [confirm, setConfirm] = useState('');
  const [dangerOpen, setDangerOpen] = useState(false);
  const [uiResetNote, setUiResetNote] = useState<string | null>(null);
  const deletion = useMutation({
    mutationFn: async () => {
      await authorized('/profile/account', 'DELETE');
      try {
        if (user) clearBrowserSettings(user.id, true);
      } catch {
        // Browser storage may be disabled. Always clear the authenticated session.
      }
      setSession(null);
    },
  });
  const resendVerification = useMutation({
    mutationFn: async () => {
      await authorized('/auth/resend-verification', 'POST', {});
    },
  });
  const resetLocalPreferences = () => {
    try {
      if (!user) return;
      const removed = clearBrowserSettings(user.id);
      window.dispatchEvent(new Event('pilot:settings'));
      setUiResetNote(
        removed
          ? `Reset ${removed} saved browser preference entries.`
          : 'All browser UI preferences are already at defaults.',
      );
    } catch {
      setUiResetNote('Browser storage is unavailable in this session.');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Account"
        accent="settings"
        subtitle="Manage account verification, theme appearance, workspace defaults, security, and session lifecycle."
        icon={Settings}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/profile"
              className="inline-flex h-9 items-center rounded-xl border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-accent"
            >
              Edit profile
            </Link>
            <Link
              to="/preferences"
              className="inline-flex h-9 items-center rounded-xl border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-accent"
            >
              Job preferences
            </Link>
          </div>
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <AiPrivacySettings />
        <DataExport />

        <Section
          title="Account & verification"
          description="Identity, email verification status, and quick links to personal data."
          actions={
            user?.emailVerified ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 size={14} />
                Verified
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-800 dark:text-amber-300">
                <AlertTriangle size={14} />
                Unverified
              </span>
            )
          }
        >
          <div className="space-y-4 text-sm">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-border/70 bg-muted/40 p-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Account name
                </p>
                <p className="mt-1 font-semibold text-foreground">
                  {user?.fullName || 'Workspace Member'}
                </p>
              </div>
              <div className="rounded-xl border border-border/70 bg-muted/40 p-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Email address
                </p>
                <p className="mt-1 break-all font-medium text-foreground">
                  {user?.email ?? 'Signed in session'}
                </p>
              </div>
            </div>
            <div className="rounded-xl border border-border/70 bg-muted/40 p-3">
              <p className="font-medium text-foreground">Email verification</p>
              <p className="mt-0.5 break-all text-xs text-muted-foreground">
                {user?.email} ·{' '}
                {user?.emailVerified
                  ? 'Verified — all AI preparation and application tools are unlocked.'
                  : 'Unverified — verify your inbox link to unlock all protected features.'}
              </p>
              {!user?.emailVerified && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    loading={resendVerification.isPending}
                    onClick={() => resendVerification.mutate()}
                  >
                    <Mail size={14} />
                    Resend verification email
                  </Button>
                  <Link
                    to="/verify-email"
                    className="inline-flex h-8 items-center rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-accent"
                  >
                    Enter verification token
                  </Link>
                </div>
              )}
              {resendVerification.isSuccess && (
                <p role="status" className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">
                  Verification email queued. Please check your inbox and spam folder.
                </p>
              )}
              {resendVerification.error && (
                <p role="alert" className="mt-2 text-xs text-destructive">
                  {resendVerification.error.message}
                </p>
              )}
            </div>
          </div>
        </Section>

        <Section
          title="Appearance & theme"
          description="Select Light, Dark, or follow your operating system theme automatically."
          actions={
            <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
              <Palette size={14} />
              Active: {resolvedTheme}
            </span>
          }
        >
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'light', label: 'Light', Icon: Sun },
                  { id: 'dark', label: 'Dark', Icon: Moon },
                  { id: 'system', label: 'System', Icon: Monitor },
                ] as const
              ).map(({ id, label: modeLabel, Icon }) => {
                const active = theme === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setTheme(id)}
                    className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border px-3 py-3 text-xs font-semibold transition ${
                      active
                        ? 'border-primary bg-primary/15 text-primary shadow-sm'
                        : 'border-border bg-muted/40 text-muted-foreground hover:border-primary/40 hover:text-foreground'
                    }`}
                  >
                    <Icon size={16} />
                    {modeLabel}
                  </button>
                );
              })}
            </div>
            <div className="space-y-2">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Color palette
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {COLOR_PALETTES.map((item) => {
                  const active = palette === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setPalette(item.id)}
                      className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
                        active
                          ? 'border-primary bg-primary/15 text-foreground shadow-sm'
                          : 'border-border bg-muted/40 text-muted-foreground hover:border-primary/40 hover:text-foreground'
                      }`}
                    >
                      <span className="flex shrink-0 items-center -space-x-1" aria-hidden="true">
                        {item.swatches.map((hex) => (
                          <span
                            key={hex}
                            className="h-4 w-4 rounded-full border border-border shadow-sm"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-semibold text-foreground">
                          {item.label}
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {item.description}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Mode &amp; palette save automatically and apply across every route including Interview
              Copilot and Automation.
            </p>
          </div>
        </Section>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <WorkspaceSettings />
        <PracticePreferences />
      </div>

      {user?.isAdmin === true && (
        <Suspense fallback={<Loader label="Loading two-factor login…" />}>
          <TwoFactorCard />
        </Suspense>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Section
          title="Password security"
          description="Use at least 10 characters and up to 72 UTF-8 bytes. Updating signs out all active sessions."
          actions={
            <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
              <KeyRound size={14} />
              Credentials
            </span>
          }
        >
          <Form
            fields={['currentPassword', 'newPassword']}
            schema={ChangePasswordSchema}
            save={async (data) => {
              await authorized('/profile/password', 'PATCH', data);
              setSession(null);
            }}
          />
        </Section>

        <div className="space-y-6">
          <Section
            title="Shortcuts & browser workspace"
            description="Keyboard accelerators and browser-cached UI layout controls."
            actions={
              <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                <Keyboard size={14} />
                Productivity
              </span>
            }
          >
            <div className="space-y-4 text-sm">
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="flex items-center justify-between rounded-xl border border-border/70 bg-muted/40 px-3 py-2">
                  <span className="text-muted-foreground">Quick page search</span>
                  <kbd className="rounded border border-border bg-card px-2 py-0.5 text-xs font-semibold text-foreground">
                    Ctrl+K / /
                  </kbd>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-border/70 bg-muted/40 px-3 py-2">
                  <span className="text-muted-foreground">Interview studio drawer</span>
                  <kbd className="rounded border border-border bg-card px-2 py-0.5 text-xs font-semibold text-foreground">
                    Alt+I
                  </kbd>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/40 p-3">
                <div>
                  <p className="font-medium text-foreground">Reset saved browser UI state</p>
                  <p className="text-xs text-muted-foreground">
                    Clears pinned interview modules and display toggles in this browser without signing out.
                  </p>
                </div>
                <Button type="button" size="sm" variant="secondary" onClick={resetLocalPreferences}>
                  <RotateCcw size={14} />
                  Reset UI state
                </Button>
              </div>
              {uiResetNote && (
                <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">
                  {uiResetNote}
                </p>
              )}
              <div className="flex flex-wrap gap-2 pt-1 text-xs">
                <Link
                  to="/resumes"
                  className="rounded-lg border border-border bg-card px-3 py-1.5 font-medium text-foreground hover:bg-accent"
                >
                  Manage resumes
                </Link>
                <Link
                  to="/billing"
                  className="rounded-lg border border-border bg-card px-3 py-1.5 font-medium text-foreground hover:bg-accent"
                >
                  Billing & AI credits
                </Link>
              </div>
            </div>
          </Section>

          <DiscoverySettings />

          <Section
            title="Session & danger zone"
            description="Sign out on this device or permanently remove your account and stored data."
          >
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/40 p-3">
                <div>
                  <p className="text-sm font-medium text-foreground">End current session</p>
                  <p className="text-xs text-muted-foreground">
                    Clears this device&apos;s session cookie and returns to the login screen.
                  </p>
                </div>
                <LogoutButton />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-destructive">Delete account permanently</p>
                  <p className="text-xs text-muted-foreground">
                    Removes your workspace and signs you out on all devices.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="destructive"
                  aria-expanded={dangerOpen}
                  aria-controls={dangerOpen ? 'settings-delete-account-sheet' : undefined}
                  aria-haspopup="dialog"
                  onClick={() => {
                    setConfirm('');
                    deletion.reset();
                    setDangerOpen(true);
                  }}
                >
                  <Trash2 size={14} />
                  Delete account…
                </Button>
              </div>
            </div>
          </Section>
        </div>
      </div>

      {dangerOpen && (
        <Sheet
          id="settings-delete-account-sheet"
          title="Danger zone · Delete account"
          busy={deletion.isPending}
          close={() => setDangerOpen(false)}
        >
          <div className="space-y-4">
            <p className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
              This permanently removes your profile, resumes, private jobs, interview history and
              study documents, including any you shared. File cleanup can finish later. Billing
              and admin audit records are retained.
            </p>
            <label className="block text-sm">
              Type DELETE to confirm.
              <input
                className="field"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={deletion.isPending}
                onClick={() => setDangerOpen(false)}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                loading={deletion.isPending}
                disabled={confirm !== 'DELETE' || deletion.isPending}
                onClick={() => deletion.mutate()}
              >
                Delete account
              </Button>
            </div>
            {deletion.error && (
              <p role="alert" className="text-sm text-destructive">
                {deletion.error instanceof ApiClientError &&
                deletion.error.code === 'SUBSCRIPTION_CANCEL_FAILED'
                  ? 'We could not cancel your subscription, so your account was not deleted. Please try again.'
                  : deletion.error.message}
              </p>
            )}
          </div>
        </Sheet>
      )}
    </div>
  );
}
