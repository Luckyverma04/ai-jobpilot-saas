export type IndiaFilterValues = {
  ctcMinLpa: string;
  ctcMaxLpa: string;
  noticeMaxDays: string;
  fresherOnly: boolean;
  hideUnknown: boolean;
};

const noticeChoices = [
  ['', 'Any notice period'],
  ['0', 'Immediate joiner'],
  ['15', 'Notice ≤ 15 days'],
  ['30', 'Notice ≤ 30 days'],
  ['60', 'Notice ≤ 60 days'],
  ['90', 'Notice ≤ 90 days'],
] as const;

export function IndiaFilterFields({
  idPrefix,
  values,
  onChange,
}: {
  idPrefix: string;
  values: IndiaFilterValues;
  onChange: (patch: Partial<IndiaFilterValues>) => void;
}) {
  return (
    <fieldset className="space-y-3 border-t border-border pt-3 text-sm">
      <legend className="font-medium text-foreground">India compensation &amp; notice</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <label htmlFor={`${idPrefix}-ctc-min`} className="block min-w-0 font-medium text-foreground">
          Min CTC (LPA)
          <input
            id={`${idPrefix}-ctc-min`}
            className="field min-h-[44px] sm:min-h-0"
            type="number"
            min={0}
            max={500}
            placeholder="e.g. 6"
            value={values.ctcMinLpa}
            onChange={(e) => onChange({ ctcMinLpa: e.target.value })}
          />
        </label>
        <label htmlFor={`${idPrefix}-ctc-max`} className="block min-w-0 font-medium text-foreground">
          Max CTC (LPA)
          <input
            id={`${idPrefix}-ctc-max`}
            className="field min-h-[44px] sm:min-h-0"
            type="number"
            min={0}
            max={500}
            placeholder="e.g. 18"
            value={values.ctcMaxLpa}
            onChange={(e) => onChange({ ctcMaxLpa: e.target.value })}
          />
        </label>
      </div>
      <label htmlFor={`${idPrefix}-notice`} className="block min-w-0 font-medium text-foreground">
        Max notice period
        <select
          id={`${idPrefix}-notice`}
          className="field min-h-[44px] sm:min-h-0"
          value={values.noticeMaxDays}
          onChange={(e) => onChange({ noticeMaxDays: e.target.value })}
        >
          {noticeChoices.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <div className="space-y-1">
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-foreground sm:min-h-0 sm:py-1">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={values.fresherOnly}
            onChange={(e) => onChange({ fresherOnly: e.target.checked })}
          />
          Fresher-friendly only
        </label>
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-foreground sm:min-h-0 sm:py-1">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={values.hideUnknown}
            onChange={(e) => onChange({ hideUnknown: e.target.checked })}
          />
          Hide unknown CTC, notice &amp; fresher details
        </label>
      </div>
    </fieldset>
  );
}
