import { useState } from 'react';
import {
  ParsedResumeContentSchema,
  type ParsedResumeContent,
  type ResumeVersionDto,
} from '@jobpilot/shared';
import { Button } from '@/components/ui/button';

const sections = {
  skills: ['name', 'category', 'proficiency', 'yearsOfExperience'],
  experience: ['company', 'title', 'location', 'startDate', 'endDate', 'current', 'bullets'],
  education: ['institution', 'degree', 'fieldOfStudy', 'startDate', 'endDate', 'current', 'grade'],
  projects: ['name', 'description', 'technologies', 'url'],
  certifications: ['name', 'issuer', 'issueDate', 'credentialId'],
};
const basics = [
  'fullName',
  'email',
  'phone',
  'location',
  'linkedinUrl',
  'githubUrl',
  'portfolioUrl',
  'summary',
];
const empty: ParsedResumeContent = {
  basics: {},
  skills: [],
  education: [],
  experience: [],
  certifications: [],
  projects: [],
  totalYearsExperience: null,
};
type Row = Record<string, unknown>;
const label = (s: string) =>
  s.charAt(0).toUpperCase() + s.slice(1).replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase());
function Fields({
  keys,
  row,
  onChange,
}: {
  keys: string[];
  row: Row;
  onChange: (value: Row) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {keys.map((key) => {
        const list = key === 'bullets' || key === 'technologies';
        const large = list || key === 'summary' || key === 'description';
        const number = key === 'yearsOfExperience' || key === 'totalYearsExperience';
        const v = row[key];
        const value = Array.isArray(v) ? v.join('\n') : String(v ?? '');
        const change = (s: string) =>
          onChange({
            ...row,
            [key]: list
              ? s.split('\n')
              : !s
                ? null
                : number
                  ? Number(s)
                  : key === 'current'
                    ? s === 'true'
                    : s,
          });
        return (
          <label
            key={key}
            className={'min-w-0 text-sm font-medium ' + (large ? 'sm:col-span-2' : '')}
          >
            {label(key)}
            {list ? ' (one per line)' : ''}
            {key === 'current' ? (
              <select className="field" value={value} onChange={(e) => change(e.target.value)}>
                <option value="">Unknown</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            ) : large ? (
              <textarea
                className="field"
                rows={4}
                value={value}
                onChange={(e) => change(e.target.value)}
              />
            ) : (
              <input
                type={number ? 'number' : 'text'}
                step={number ? 'any' : undefined}
                className="field"
                value={value}
                onChange={(e) => change(e.target.value)}
              />
            )}
          </label>
        );
      })}
    </div>
  );
}
export function ResumeEditor({
  version,
  save,
  busy,
  dirty,
}: {
  version: ResumeVersionDto;
  save: (data: ParsedResumeContent) => void;
  busy: boolean;
  dirty: () => void;
}) {
  const [draft, setDraft] = useState<Row>(version.parsedData?.structuredData ?? empty);
  const [error, setError] = useState('');
  function update(key: string, value: unknown) {
    dirty();
    setDraft({ ...draft, [key]: value });
    setError('');
  }
  function submit() {
    const parsed = ParsedResumeContentSchema.safeParse(
      JSON.parse(
        JSON.stringify(draft, (_key, value) =>
          _key === 'technologies' || _key === 'bullets'
            ? value.filter((s: string) => s.trim())
            : value,
        ),
      ),
    );
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(issue?.path.join('.') + ' — ' + issue?.message);
      return;
    }
    save(parsed.data);
  }
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      <div className="rounded-2xl border border-border bg-card p-5 backdrop-blur-md">
        <h3 className="mb-4 font-semibold text-foreground">Personal details</h3>
        <Fields keys={basics} row={draft.basics as Row} onChange={(v) => update('basics', v)} />
        <div className="mt-3">
          <Fields
            keys={['totalYearsExperience']}
            row={draft}
            onChange={(v) => update('totalYearsExperience', v.totalYearsExperience)}
          />
        </div>
      </div>
      {Object.entries(sections).map(([section, keys]) => {
        const rows = draft[section] as Row[];
        return (
          <section className="space-y-3 rounded-2xl border border-border bg-card p-5 backdrop-blur-md" key={section}>
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-foreground">
                {label(section)} ({rows.length})
              </h3>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  update(section, [
                    ...rows,
                    section === 'projects'
                      ? { technologies: [] }
                      : section === 'experience'
                        ? { bullets: [] }
                        : {},
                  ])
                }
              >
                + Add
              </Button>
            </div>
            {rows.map((r, i) => (
              <div key={i} className="space-y-2 border-t border-border pt-3">
                <Fields
                  keys={keys}
                  row={r}
                  onChange={(v) =>
                    update(
                      section,
                      rows.map((old, j) => (i === j ? v : old)),
                    )
                  }
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  onClick={() =>
                    update(
                      section,
                      rows.filter((_, j) => i !== j),
                    )
                  }
                >
                  Remove entry
                </Button>
              </div>
            ))}
          </section>
        );
      })}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="save-strip">
        <Button onClick={submit}>Save corrections</Button>
      </div>
    </fieldset>
  );
}
