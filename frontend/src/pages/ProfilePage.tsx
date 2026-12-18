import {PracticePreferences} from '@/components/interview/PracticePreferences';
import { WorkspaceSettings } from '@/components/Workspace';
import { Loader } from '@/components/ui/Loader';
import { useState } from 'react';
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
import { authorized, useSession, setSession, updateUser } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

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
  skills: { title: 'Skills', fields: ['name', 'proficiency', 'years'], schema: UserSkillSchema },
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
  const {
    register,
    handleSubmit,
    formState: { errors },
    reset,
  } = useForm<Values>({ defaultValues: defaults, resolver: zodResolver(schema) });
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
      onSubmit={handleSubmit((data) => mutation.mutate(data))}
      onChange={() => {
        if (!mutation.isPending) mutation.reset();
      }}
    >
      {fields.map((name) => {
        const type = fieldType(name);
        const props = register(name, {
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
        });
        return (
          <label key={name} className="min-w-0 text-sm font-medium">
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
              <span className="mt-1 block text-xs text-red-700">
                {String(errors[name]?.message)}
              </span>
            )}
          </label>
        );
      })}
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button loading={mutation.isPending}>
          {mutation.isPending ? 'Saving…' : cancel ? 'Save entry' : 'Save changes'}
        </Button>
        {cancel && (
          <Button type="button" variant="outline" onClick={cancel}>
            Cancel
          </Button>
        )}
        {mutation.isSuccess && (
          <span role="status" className="text-sm text-emerald-800">
            Saved
          </span>
        )}
        {mutation.error && (
          <span role="alert" className="text-sm text-red-700">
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
              className="text-red-700"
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
          <p role="alert" className="text-sm text-red-700">
            {deletion.error.message}
          </p>
        )}
        {message && (
          <p role="status" className="text-sm text-emerald-800">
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
    <div className="mx-auto max-w-4xl space-y-5">
      <h1 className="text-2xl font-bold tracking-tight">Professional profile</h1>
      <p className="text-sm text-slate-600">
        Add your skills and recent work so matches reflect your experience.
      </p>
      <p className="break-all text-sm text-muted-foreground">{profile.email}</p>
      <Card>
        <CardHeader>
          <CardTitle>Basic info & links</CardTitle>
        </CardHeader>
        <CardContent>
          <Form fields={basic} initial={profile} schema={UpdateUserProfileSchema} save={save} />
        </CardContent>
      </Card>
      <Card>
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
        <Manager key={kind} kind={kind} rows={query.data[kind]} reload={reload} />
      ))}
    </div>
  );
}
export function SettingsPage() {
  const user = useSession();
  const [confirm, setConfirm] = useState('');
  const deletion = useMutation({
    mutationFn: async () => {
      await authorized('/profile/account', 'DELETE');
      setSession(null);
    },
  });
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <h1 className="text-2xl font-bold">Account settings</h1>
      <WorkspaceSettings /><PracticePreferences/>
      <Card>
        <CardHeader>
          <CardTitle>Email verification</CardTitle>
        </CardHeader>
        <CardContent className="break-all">
          {user?.email} ·{' '}
          {user?.emailVerified
            ? 'Verified'
            : 'Unverified — check your email for a verification link.'}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Change password</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-sm">
            Use at least 10 characters and up to 72 UTF-8 bytes. Changing your password signs you
            out on all devices.
          </p>
          <Form
            fields={['currentPassword', 'newPassword']}
            schema={ChangePasswordSchema}
            save={async (data) => {
              await authorized('/profile/password', 'PATCH', data);
              setSession(null);
            }}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Delete account</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="block text-sm">
            Your profile and all entries will be permanently erased. Type DELETE to confirm.
            <input className="field" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          <Button
            variant="destructive"
            loading={deletion.isPending}
            disabled={confirm !== 'DELETE' || deletion.isPending}
            onClick={() => deletion.mutate()}
          >
            Delete account
          </Button>
          {deletion.error && (
            <p role="alert" className="text-sm text-red-700">
              {deletion.error.message}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
