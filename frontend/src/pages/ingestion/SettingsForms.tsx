import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  historyDayOptions,
  UpdateIngestionSettingsSchema,
  weekdayNames,
  type IngestionOverviewDto,
} from '@jobpilot/shared';
import { authorized } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, Section } from '@/components/ui/PagePrimitives';

const times = Array.from({ length: 96 }, (_, i) =>
  [Math.floor(i / 4), (i % 4) * 15].map((part) => String(part).padStart(2, '0')).join(':'),
);
const timeOptions = () => times.map((time) => <option key={time}>{time}</option>);

/** Validates with the shared schema before sending, so both sides give the same answer. */
function useSave() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: unknown) => {
      const parsed = UpdateIngestionSettingsSchema.safeParse(input);
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Check the form');
      return authorized('/admin/ingestion/settings', 'PATCH', parsed.data);
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['ingestion'] }),
  });
}

function SettingsForm({
  save,
  disabled,
  onSubmit,
  children,
}: {
  save: ReturnType<typeof useSave>;
  disabled: boolean;
  onSubmit: (data: FormData) => unknown;
  children: ReactNode;
}) {
  return (
    <form
      className="space-y-5"
      onChange={() => save.reset()}
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        save.mutate(onSubmit(new FormData(event.currentTarget)));
      }}
    >
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={save.isPending} disabled={disabled}>
          Save changes
        </Button>
        {save.isSuccess && (
          <span role="status" className="text-sm text-muted-foreground">
            Saved
          </span>
        )}
        {save.isError && (
          <span role="alert" className="text-sm font-medium text-destructive">
            {save.error.message}
          </span>
        )}
      </div>
    </form>
  );
}

export function ScheduleForm({ data }: { data: IngestionOverviewDto }) {
  const save = useSave();
  const [days, setDays] = useState(data.settings.syncDays);
  const { settings } = data;
  return (
    <Section
      title="Synchronization schedule"
      description="When Gmail is checked for new job alerts. All times are India Standard Time."
    >
      <SettingsForm
        save={save}
        disabled={!data.databaseReady}
        onSubmit={(form) => ({
          syncDays: days,
          syncTime: form.get('syncTime'),
          syncPaused: form.get('syncPaused') === 'on',
          historyDays: Number(form.get('historyDays')),
          retentionDays: Number(form.get('retentionDays')),
        })}
      >
        <fieldset>
          <legend className="text-sm font-medium text-foreground">Days</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {weekdayNames.map((name, i) => {
              const on = days.includes(i + 1);
              return (
                <Button
                  key={name}
                  type="button"
                  size="sm"
                  variant={on ? 'default' : 'outline'}
                  aria-pressed={on}
                  onClick={() => {
                    save.reset();
                    setDays(on ? days.filter((day) => day !== i + 1) : [...days, i + 1]);
                  }}
                >
                  {name}
                </Button>
              );
            })}
          </div>
        </fieldset>
        <FieldGroup>
          <Field label="Time (IST)" htmlFor="sync-time">
            <select className="field" name="syncTime" defaultValue={settings.syncTime}>
              {timeOptions()}
            </select>
          </Field>
          <Field
            label="First scan"
            htmlFor="history-days"
            hint="How far back the first scan looks."
          >
            <select className="field" name="historyDays" defaultValue={settings.historyDays}>
              {historyDayOptions.map((value) => (
                <option key={value} value={value}>
                  Last {value} days
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Keep email references (days)"
            htmlFor="retention-days"
            hint="30 to 365. Extracted jobs are kept."
          >
            <input
              className="field"
              type="number"
              name="retentionDays"
              min={30}
              max={365}
              required
              defaultValue={settings.retentionDays}
            />
          </Field>
        </FieldGroup>
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm font-medium">
          <input type="checkbox" name="syncPaused" defaultChecked={settings.syncPaused} />
          Pause automatic synchronization
        </label>
      </SettingsForm>
    </Section>
  );
}

export function DigestForm({ data }: { data: IngestionOverviewDto }) {
  const save = useSave();
  const { settings } = data;
  return (
    <Section
      title="Weekly notifications"
      description="One email a week with new jobs for your preferred roles. Each job is sent only once."
    >
      <SettingsForm
        save={save}
        disabled={!data.databaseReady}
        onSubmit={(form) => ({
          digestEnabled: form.get('digestEnabled') === 'on',
          digestDay: Number(form.get('digestDay')),
          digestTime: form.get('digestTime'),
          digestRecipient: String(form.get('digestRecipient')).trim() || null,
          digestRoles: String(form.get('digestRoles'))
            .split('\n')
            .map((role) => role.trim())
            .filter(Boolean),
        })}
      >
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm font-medium">
          <input type="checkbox" name="digestEnabled" defaultChecked={settings.digestEnabled} />
          Send the weekly digest
        </label>
        <FieldGroup>
          <Field label="Day" htmlFor="digest-day">
            <select className="field" name="digestDay" defaultValue={settings.digestDay}>
              {weekdayNames.map((name, i) => (
                <option key={name} value={i + 1}>
                  {name}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Time (IST)"
            htmlFor="digest-time"
            hint="If a sync is due at the same time, the digest follows it."
          >
            <select className="field" name="digestTime" defaultValue={settings.digestTime}>
              {timeOptions()}
            </select>
          </Field>
          <Field
            label="Send to"
            htmlFor="digest-recipient"
            hint="Leave empty to use your account email."
          >
            <input
              className="field"
              type="email"
              name="digestRecipient"
              maxLength={320}
              placeholder={data.accountEmail}
              defaultValue={settings.digestRecipient ?? ''}
            />
          </Field>
        </FieldGroup>
        <Field
          label="Preferred roles"
          htmlFor="digest-roles"
          hint="One per line. Other jobs stay in Extracted Jobs."
        >
          <textarea
            className="field"
            name="digestRoles"
            rows={8}
            defaultValue={settings.digestRoles.join('\n')}
          />
        </Field>
      </SettingsForm>
    </Section>
  );
}
