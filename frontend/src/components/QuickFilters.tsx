const bands = [
  ['FRESHER', 'Fresher / 0–1 yr'],
  ['JUNIOR', 'Junior / 1–3 yrs'],
  ['MID', 'Mid / 3–5 yrs'],
  ['SENIOR', 'Senior / 5+ yrs'],
];
const roles = [
  'Full Stack Developer',
  'Software Engineer',
  'SDE',
  'Backend Engineer',
  'Frontend Engineer',
  'AI/ML Engineer',
];
type Values = { role: string; indiaOnly: boolean; experienceBand: string };
export function QuickFilters({
  initialIndia,
  values,
  change,
}: {
  initialIndia?: boolean;
  values?: Values;
  change: (value: Partial<Values>) => void;
}) {
  return (
    <div className="grid gap-3 rounded-xl border border-border bg-muted/40 p-3.5 text-sm font-medium text-foreground sm:grid-cols-2 xl:grid-cols-3">
      <label className="text-sm font-medium text-foreground">
        Target role
        <select
          name="role"
          className="field"
          value={values?.role}
          onChange={(e) => change({ role: e.target.value })}
        >
          <option value="">All roles</option>
          {roles.map((role) => (
            <option key={role}>{role}</option>
          ))}
        </select>
      </label>
      <label className="text-sm font-medium text-foreground">
        Experience range
        <select
          name="experienceBand"
          className="field"
          value={values?.experienceBand}
          onChange={(e) => change({ experienceBand: e.target.value })}
        >
          <option value="">All levels</option>
          {bands.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex h-10 cursor-pointer items-center gap-2 self-end rounded-lg border border-teal-500/30 bg-teal-500/10 px-3 text-sm font-semibold text-teal-800 dark:text-teal-200">
        <input
          type="checkbox"
          name="indiaOnly"
          value="true"
          className="size-4 accent-primary"
          defaultChecked={initialIndia}
          checked={values?.indiaOnly}
          onChange={(e) => change({ indiaOnly: e.target.checked })}
        />
        India &amp; Remote India
      </label>
    </div>
  );
}
