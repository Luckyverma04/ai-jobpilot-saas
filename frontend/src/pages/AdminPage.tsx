import { ErrorState } from '@/components/ui/States';
import { PersonalDataApproval } from '@/components/privacy/PersonalDataApproval';
import { ToolDrawer } from '@/components/ToolDrawer';
import { AdminFootprintPanel } from '@/components/AdminFootprintPanel';
import { FreeLimitsCard } from '@/components/FreeLimitsCard';
import { Sheet } from '@/components/ResultTools';
import { InterviewControls } from './InterviewControls';
import { ActivityPanel } from '@/components/ActivityPanel';
import { JobReportsPanel } from '@/components/discovery/JobReportsPanel';
import { Loader } from '@/components/ui/Loader';
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { authorized, useSession } from '@/api/client';
import {
  AdminPageSchema,
  AdminOverviewSchema,
  AdminRetryCheckpointsResultSchema,
  AccessSchema,
  AiControlCenterOverviewSchema,
  JobSourceSchema,
  PlanCode,
  TestAiProviderResultSchema,
  type AdminUserDto,
  type AiProviderCardDto,
  type GeminiPoolKeyCardDto,
  type PlanEntitlementsDto,
} from '@jobpilot/shared';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/PagePrimitives';
import { SourcesPanel } from './SourcesPanel';
import { ChannelPostsPanel } from '@/components/ChannelPostsPanel';
import { AdminBillingPanels } from '@/components/billing/AdminBillingPanels';
import {
  Inbox,
  Activity,
  Bell,
  Bot,
  CheckCircle2,
  Database,
  KeyRound,
  PieChart,
  Power,
  ShieldAlert,
  Sparkles,
  Users,
} from 'lucide-react';

function Account({ row }: { row: AdminUserDto }) {
  const user = useSession(),
    client = useQueryClient();
  const [managing, manage] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'reset-limits' | 'suspend' | null>(null);
  const sheetId = useId();
  const [durationDays, setDurationDays] = useState('30');
  const [adminNote, setAdminNote] = useState(row.adminNote ?? '');
  const change = useMutation({
    mutationFn: async (value: unknown) =>
      authorized('/admin/users/' + row.id + '/access', 'PATCH', AccessSchema.parse(value)),
    onSuccess: () => client.invalidateQueries(),
  });
  const suspended = row.accountStatus === 'SUSPENDED';
  return (
    <article className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="break-all text-foreground">{row.email}</strong>
        <Badge>{row.planCode}</Badge>
        {row.complimentary && <Badge variant="success">Complimentary</Badge>}
        {suspended && <Badge variant="destructive">Suspended</Badge>}
        {row.currentPeriodEnd && (
          <Badge variant="outline">
            Expires {new Date(row.currentPeriodEnd).toLocaleDateString()}
          </Badge>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {row.fullName || 'No name'} · {row.aiCreditsRemaining} AI credits ·{' '}
        {row.dailyApplicationsUsed}/{row.maxApplicationsPerDay} apps today ·{' '}
        {row.dailySearchesUsed ?? 0} searches · {row.dailyMatchRunsUsed ?? 0} matches ·{' '}
        {row.applicationCount} total applications
      </p>
      {row.adminNote && (
        <p className="rounded bg-muted/50 px-2.5 py-1 text-xs text-muted-foreground">
          Admin note: {row.adminNote}
        </p>
      )}
      <fieldset disabled={change.isPending} className="flex min-w-0 flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => change.mutate({ planCode: 'SCALE' })}>
          Grant Free SCALE
        </Button>
        <Button size="sm" onClick={() => change.mutate({ addCredits: 100 })}>
          +100 Credits
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-haspopup="dialog"
          aria-expanded={managing}
          aria-controls={managing ? sheetId : undefined}
          onClick={() => {
            setConfirmAction(null);
            manage(true);
          }}
        >
          Manage access
        </Button>
      </fieldset>
      {managing && (
        <Sheet
          id={sheetId}
          title={'Manage ' + row.email}
          busy={change.isPending}
          close={() => {
            setConfirmAction(null);
            manage(false);
          }}
        >
          <div className="mb-3 flex flex-wrap gap-2 border-b pb-3">
            {['PRO', 'SCALE', 'FREE'].map((planCode) => (
              <Button
                key={planCode}
                variant="outline"
                size="sm"
                disabled={change.isPending}
                onClick={() => change.mutate({ planCode })}
              >
                {planCode === 'FREE' ? 'Reset to FREE' : 'Grant Free ' + planCode}
              </Button>
            ))}
            {user?.id !== row.id && (
              <Button
                size="sm"
                variant="outline"
                disabled={change.isPending}
                onClick={() => {
                  if (suspended) change.mutate({ accountStatus: 'ACTIVE' });
                  else setConfirmAction('suspend');
                }}
              >
                {suspended ? 'Activate' : 'Suspend'}
              </Button>
            )}
          </div>
          {confirmAction === 'suspend' && (
            <div
              role="alertdialog"
              aria-label={'Confirm suspend ' + row.email}
              className="mb-3 space-y-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
            >
              <p className="font-medium">
                Suspend {row.email}? This revokes active sessions until reactivated.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setConfirmAction(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={change.isPending}
                  onClick={() => {
                    setConfirmAction(null);
                    change.mutate({ accountStatus: 'SUSPENDED' });
                  }}
                >
                  Confirm suspend
                </Button>
              </div>
            </div>
          )}
          <div className="mt-3 space-y-3 rounded-lg border border-border bg-muted/40 p-3">
            <div className="flex flex-wrap items-end gap-2 text-sm">
              <label>
                Premium validity (days)
                <input
                  className="field w-28"
                  type="number"
                  min={1}
                  max={3650}
                  value={durationDays}
                  onChange={(e) => setDurationDays(e.target.value)}
                />
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={change.isPending}
                onClick={() =>
                  change.mutate({
                    planCode: 'PRO',
                    complimentary: true,
                    durationDays: Number(durationDays) || 30,
                    adminNote: adminNote.trim() || null,
                  })
                }
              >
                Grant Timed PRO
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={change.isPending}
                onClick={() =>
                  change.mutate({
                    planCode: 'SCALE',
                    complimentary: true,
                    durationDays: Number(durationDays) || 30,
                    adminNote: adminNote.trim() || null,
                  })
                }
              >
                Grant Timed SCALE
              </Button>
              <label className="min-w-[200px] flex-1">
                Admin note
                <input
                  className="field"
                  maxLength={240}
                  value={adminNote}
                  onChange={(e) => setAdminNote(e.target.value)}
                  placeholder="Reason for complimentary access or override"
                />
              </label>
            </div>
            <form
              className="flex flex-wrap items-end gap-2 text-sm"
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const patch: Record<string, unknown> = {};
                const credits = data.get('aiCreditsRemaining');
                const apps = data.get('maxApplicationsPerDay');
                const searches = data.get('quickSearchesPerDay');
                const matchRuns = data.get('matchRunsPerDay');
                const maxJobs = data.get('maxJobsPerMatchRun');
                const resumes = data.get('maxResumes');
                if (credits !== '') patch.aiCreditsRemaining = Number(credits);
                if (apps !== '') patch.maxApplicationsPerDay = Number(apps);
                const overrides: Record<string, unknown> = {};
                if (searches !== '') overrides.quickSearchesPerDay = Number(searches);
                if (matchRuns !== '') overrides.matchRunsPerDay = Number(matchRuns);
                if (maxJobs !== '') overrides.maxJobsPerMatchRun = Number(maxJobs);
                if (resumes !== '') overrides.maxResumes = Number(resumes);
                if (Object.keys(overrides).length) patch.entitlementOverrides = overrides;
                if (Object.keys(patch).length) change.mutate(patch);
              }}
            >
              <label>
                Credits
                <input
                  className="field w-28"
                  type="number"
                  min="0"
                  max="1000000"
                  name="aiCreditsRemaining"
                />
              </label>
              <label>
                Applications/day
                <input
                  className="field w-28"
                  type="number"
                  min="1"
                  max="1000"
                  name="maxApplicationsPerDay"
                />
              </label>
              <label>
                Searches/day
                <input
                  className="field w-28"
                  type="number"
                  min="1"
                  max="1000"
                  name="quickSearchesPerDay"
                />
              </label>
              <label>
                Match runs/day
                <input
                  className="field w-28"
                  type="number"
                  min="1"
                  max="1000"
                  name="matchRunsPerDay"
                />
              </label>
              <label>
                Jobs/match run
                <input
                  className="field w-28"
                  type="number"
                  min="1"
                  max="1000"
                  name="maxJobsPerMatchRun"
                />
              </label>
              <label>
                Max resumes
                <input className="field w-24" type="number" min="1" max="100" name="maxResumes" />
              </label>
              <Button loading={change.isPending}>Save limits</Button>
              <Button
                type="button"
                variant="outline"
                disabled={change.isPending}
                onClick={() => setConfirmAction('reset-limits')}
              >
                Reset to plan limits
              </Button>
            </form>
            {confirmAction === 'reset-limits' && (
              <div
                role="alertdialog"
                aria-label={'Confirm reset limits for ' + row.email}
                className="space-y-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300"
              >
                <p className="font-medium">
                  Reset custom application &amp; feature limits for {row.email} back to plan
                  defaults?
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setConfirmAction(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={change.isPending}
                    onClick={() => {
                      setConfirmAction(null);
                      change.mutate({
                        maxApplicationsPerDay: null,
                        entitlementOverrides: null,
                      });
                    }}
                  >
                    Confirm limit reset
                  </Button>
                </div>
              </div>
            )}
          </div>
          {change.isSuccess && <p role="status">Access updated</p>}
          {change.isError && <p role="alert">Could not update access. Please retry.</p>}
        </Sheet>
      )}
      {change.isError && <p role="alert">Could not update access. Refresh and try again.</p>}
      {change.isSuccess && (
        <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">
          Access updated
        </p>
      )}
    </article>
  );
}

function ProviderCard({
  card,
  encryptionConfigured,
  confirmPassword,
  onUpdated,
}: {
  card: AiProviderCardDto;
  encryptionConfigured: boolean;
  confirmPassword: string;
  onUpdated: () => void;
}) {
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState(card.selectedModel);
  const [priority, setPriority] = useState(String(card.priority));
  const [dailyBudget, setDailyBudget] = useState(String(card.dailyRequestBudget));
  const [freeBudget, setFreeBudget] = useState(
    card.freePoolDailyBudget === null ? '' : String(card.freePoolDailyBudget),
  );
  const [premiumBudget, setPremiumBudget] = useState(
    card.premiumPoolDailyBudget === null ? '' : String(card.premiumPoolDailyBudget),
  );
  const [monthlyLimit, setMonthlyLimit] = useState(String(card.monthlySpendLimitUsd));
  const [testNotice, setTestNotice] = useState<string>('');

  const saveKey = useMutation({
    mutationFn: async () =>
      authorized(`/admin/ai/providers/${card.vendor}/key`, 'POST', {
        apiKey: apiKey.trim(),
        ...(confirmPassword ? { confirmPassword } : {}),
      }),
    onSuccess: () => {
      setApiKey('');
      onUpdated();
    },
  });

  const updateCfg = useMutation({
    mutationFn: async (patch: Record<string, unknown>) =>
      authorized(`/admin/ai/providers/${card.vendor}`, 'PATCH', {
        ...patch,
        ...(confirmPassword ? { confirmPassword } : {}),
      }),
    onSuccess: onUpdated,
  });

  const testConn = useMutation({
    mutationFn: async () =>
      TestAiProviderResultSchema.parse(
        await authorized(`/admin/ai/providers/${card.vendor}/test`, 'POST', {
          model,
        }),
      ),
    onSuccess: (res) => {
      setTestNotice(`${res.healthStatus} (${res.latencyMs}ms): ${res.message}`);
      onUpdated();
    },
  });

  const healthVariant =
    card.healthStatus === 'HEALTHY'
      ? 'success'
      : card.healthStatus === 'DISABLED' || card.healthStatus === 'UNCONFIGURED'
        ? 'secondary'
        : card.healthStatus === 'DEGRADED'
          ? 'warning'
          : 'destructive';

  const busy = saveKey.isPending || updateCfg.isPending || testConn.isPending;

  return (
    <article className="flex flex-col justify-between gap-4 rounded-2xl border border-border bg-card p-5 shadow-sm">
      <div className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-foreground">{card.name}</h3>
              <Badge
                variant={
                  card.role === 'PRIMARY'
                    ? 'success'
                    : card.role === 'DISABLED'
                      ? 'secondary'
                      : 'outline'
                }
              >
                {card.role}
              </Badge>
              {card.isPaid && <Badge variant="warning">Paid Tier</Badge>}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Priority #{card.priority} · Model: <code>{card.selectedModel}</code>
            </p>
          </div>
          <Badge variant={healthVariant}>{card.healthStatus}</Badge>
        </div>

        <ToolDrawer
          title="Usage &amp; cost"
          label={<>Usage &amp; cost · {card.observedRequestsToday} requests</>}
        >
          <div className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-muted/40 p-3 text-xs sm:grid-cols-4">
            <div>
              <span className="text-muted-foreground">Credential</span>
              <strong className="mt-0.5 block font-mono text-foreground">
                {card.keyMask ? `${card.keyMask} (${card.keySource})` : 'Not set'}
              </strong>
            </div>
            <div>
              <span className="text-muted-foreground">Requests today</span>
              <strong className="mt-0.5 block tabular-nums text-foreground">
                {card.observedRequestsToday} / {card.dailyRequestBudget}
              </strong>
              <span className="text-[11px] text-muted-foreground">
                Est. remaining: {card.remainingAppBudget}
              </span>
            </div>
            <div>
              <span className="text-muted-foreground">Success / Fail</span>
              <strong className="mt-0.5 block tabular-nums text-foreground">
                {card.successfulCallsToday} / {card.failedCallsToday}
              </strong>
              <span className="text-[11px] text-muted-foreground">Avg: {card.avgLatencyMs} ms</span>
            </div>
            <div>
              <span className="text-muted-foreground">Tokens &amp; Est. Cost</span>
              <strong className="mt-0.5 block tabular-nums text-foreground">
                ${card.estimatedCostMonthUsd.toFixed(4)} / ${card.monthlySpendLimitUsd}
              </strong>
              <span className="text-[11px] text-muted-foreground">
                {(card.inputTokensToday + card.outputTokensToday).toLocaleString()} tok today
              </span>
            </div>
          </div>
        </ToolDrawer>

        <div className="space-y-1 text-xs text-muted-foreground">
          <p>{card.quotaWindowNote}</p>
          <p>
            Last success:{' '}
            {card.lastSuccessAt ? new Date(card.lastSuccessAt).toLocaleString() : 'Never'}
            {card.cooldownUntil
              ? ` · Cooldown until ${new Date(card.cooldownUntil).toLocaleTimeString()}`
              : ''}
          </p>
          {card.lastError && (
            <p className="rounded border border-destructive/30 bg-destructive/10 px-2 py-1 text-destructive">
              Last error ({card.lastErrorKind ?? 'ERROR'}): {card.lastError}
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => updateCfg.mutate({ enabled: !card.enabled })}
          >
            <Power size={14} />
            {card.enabled ? 'Disable' : 'Enable'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !card.hasApiKey}
            loading={testConn.isPending}
            onClick={() => testConn.mutate()}
          >
            Test connection
          </Button>
        </div>

        {testNotice && (
          <p
            role="status"
            className="rounded border border-primary/25 bg-primary/10 px-2.5 py-1.5 text-xs text-primary"
          >
            {testNotice}
          </p>
        )}

        <form
          className="flex flex-wrap items-end gap-2 border-t pt-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            if (apiKey.trim()) saveKey.mutate();
          }}
        >
          <label className="min-w-[180px] flex-1 font-medium">
            {card.vendor === 'ollama'
              ? 'Loopback Base URL'
              : card.hasApiKey
                ? 'Replace API key'
                : 'Add API key'}
            <input
              type={card.vendor === 'ollama' ? 'url' : 'password'}
              autoComplete="new-password"
              className="field mt-1"
              value={apiKey}
              disabled={busy || (card.vendor !== 'ollama' && !encryptionConfigured)}
              placeholder={
                card.vendor === 'ollama'
                  ? 'http://127.0.0.1:11434'
                  : encryptionConfigured
                    ? 'Paste new key (validated before saving)'
                    : 'Set AI_CONFIG_ENCRYPTION_KEY on server'
              }
              onChange={(e) => setApiKey(e.target.value)}
            />
          </label>
          <Button
            size="sm"
            loading={saveKey.isPending}
            disabled={
              busy ||
              (card.vendor === 'ollama' ? !apiKey.trim() : apiKey.trim().length < 8) ||
              (card.vendor !== 'ollama' && !encryptionConfigured)
            }
          >
            <KeyRound size={14} />
            {card.hasApiKey ? 'Replace key' : 'Save key'}
          </Button>
        </form>

        <PersonalDataApproval
          name={card.name}
          allowed={card.personalDataAllowed !== false}
          approved={card.personalDataApproved === true}
          termsRef={card.personalDataTermsRef ?? null}
          busy={busy}
          onChange={(patch) => updateCfg.mutate(patch)}
        />

        <form
          className="grid grid-cols-2 gap-2 border-t pt-3 text-xs sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            const safeInt = (raw: string, fallback: number, min = 0, max = 100000) => {
              const parsed = Number(raw);
              return Number.isFinite(parsed)
                ? Math.max(min, Math.min(max, Math.trunc(parsed)))
                : fallback;
            };
            const freeNum = Number(freeBudget);
            const premiumNum = Number(premiumBudget);
            const monthNum = Number(monthlyLimit);
            updateCfg.mutate({
              selectedModel: model,
              priority: safeInt(priority, card.priority, 1, 999),
              dailyRequestBudget: safeInt(dailyBudget, card.dailyRequestBudget, 0, 100000),
              freePoolDailyBudget:
                freeBudget.trim() === '' || !Number.isFinite(freeNum)
                  ? null
                  : Math.max(0, Math.min(100000, Math.trunc(freeNum))),
              premiumPoolDailyBudget:
                premiumBudget.trim() === '' || !Number.isFinite(premiumNum)
                  ? null
                  : Math.max(0, Math.min(100000, Math.trunc(premiumNum))),
              monthlySpendLimitUsd: Number.isFinite(monthNum)
                ? Math.max(0, Math.min(100000, monthNum))
                : 0,
            });
          }}
        >
          <label className="col-span-2 sm:col-span-3">
            Model
            <select
              className="field mt-1"
              value={card.availableModels.includes(model) ? model : '__custom'}
              onChange={(e) => {
                if (e.target.value !== '__custom') setModel(e.target.value);
              }}
            >
              {card.availableModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
              {!card.availableModels.includes(model) && <option value="__custom">{model}</option>}
            </select>
          </label>
          <label>
            Priority
            <input
              type="number"
              min={1}
              max={999}
              className="field mt-1"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            />
          </label>
          <label>
            Daily budget
            <input
              type="number"
              min={0}
              max={100000}
              className="field mt-1"
              value={dailyBudget}
              onChange={(e) => setDailyBudget(e.target.value)}
            />
          </label>
          <label>
            Monthly $ limit
            <input
              type="number"
              min={0}
              max={100000}
              step="0.5"
              className="field mt-1"
              value={monthlyLimit}
              onChange={(e) => setMonthlyLimit(e.target.value)}
            />
          </label>
          <label>
            Free pool cap
            <input
              type="number"
              min={0}
              max={100000}
              placeholder="Shared"
              className="field mt-1"
              value={freeBudget}
              onChange={(e) => setFreeBudget(e.target.value)}
            />
          </label>
          <label>
            Premium pool cap
            <input
              type="number"
              min={0}
              max={100000}
              placeholder="Shared"
              className="field mt-1"
              value={premiumBudget}
              onChange={(e) => setPremiumBudget(e.target.value)}
            />
          </label>
          <div className="flex items-end">
            <Button size="sm" variant="outline" disabled={busy} loading={updateCfg.isPending}>
              Save config
            </Button>
          </div>
        </form>

        {(saveKey.error || updateCfg.error || testConn.error) && (
          <p role="alert" className="text-xs text-destructive">
            {(saveKey.error || updateCfg.error || testConn.error)?.message}
          </p>
        )}
      </div>
    </article>
  );
}

function GeminiKeyPoolSection({
  keys,
  dailyReminderEnabled,
  dailyReminderHourUtc,
  adminAlertEmail,
  lastReminderDateKey,
  encryptionConfigured,
  confirmPassword,
  onUpdated,
}: {
  keys: GeminiPoolKeyCardDto[];
  dailyReminderEnabled: boolean;
  dailyReminderHourUtc: number;
  adminAlertEmail: string | null;
  lastReminderDateKey: string | null;
  encryptionConfigured: boolean;
  confirmPassword: string;
  onUpdated: () => void;
}) {
  const [label, setLabel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [dailyLimit, setDailyLimit] = useState('20');
  const [priority, setPriority] = useState(String(keys.length + 1));
  const [alertEmail, setAlertEmail] = useState(adminAlertEmail ?? '');
  const [reminderHour, setReminderHour] = useState(String(dailyReminderHourUtc));
  const [confirmReset, setConfirmReset] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const keyAction = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'ping' | 'reset' }) =>
      authorized(
        '/admin/ai/gemini-keys/' + id + '/' + action,
        'POST',
        confirmPassword ? { confirmPassword } : {},
      ),
    onMutate: () => setFeedback(''),
    onSuccess: (_, input) => {
      setFeedback(
        input.action === 'reset'
          ? 'Local count reset. Provider quotas and cooldowns are unchanged.'
          : 'Credential accepted. No generation tokens used.',
      );
      setConfirmReset(null);
      onUpdated();
    },
  });
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  const addKey = useMutation({
    mutationFn: async () =>
      authorized('/admin/ai/gemini-keys', 'POST', {
        label: label.trim(),
        apiKey: apiKey.trim(),
        dailyLimit: Math.max(1, Math.min(100000, Math.trunc(Number(dailyLimit) || 20))),
        priority: Math.max(1, Math.min(999, Math.trunc(Number(priority) || 1))),
        ...(confirmPassword ? { confirmPassword } : {}),
      }),
    onSuccess: () => {
      setLabel('');
      setApiKey('');
      setPriority(String(keys.length + 2));
      onUpdated();
    },
  });

  const updateKey = useMutation({
    mutationFn: async ({ keyId, patch }: { keyId: string; patch: Record<string, unknown> }) =>
      authorized(`/admin/ai/gemini-keys/${keyId}`, 'PATCH', {
        ...patch,
        ...(confirmPassword ? { confirmPassword } : {}),
      }),
    onSuccess: onUpdated,
  });

  const removeKey = useMutation({
    mutationFn: async (keyId: string) =>
      authorized(
        `/admin/ai/gemini-keys/${keyId}`,
        'DELETE',
        confirmPassword ? { confirmPassword } : {},
      ),
    onSuccess: () => {
      setConfirmRemoveId(null);
      onUpdated();
    },
  });

  const saveAlertPrefs = useMutation({
    mutationFn: async (patch: Record<string, unknown>) =>
      authorized('/admin/ai/settings', 'PATCH', {
        ...patch,
        ...(confirmPassword ? { confirmPassword } : {}),
      }),
    onSuccess: onUpdated,
  });

  const sendTestAlert = useMutation({
    mutationFn: async (kind: 'DAILY_REMINDER' | 'QUOTA_ALERT') =>
      (await authorized('/admin/ai/gemini-keys/test-alert', 'POST', {
        kind,
      })) as {
        sent: boolean;
        recipients: number;
        keyCount: number;
      },
    onSuccess: onUpdated,
  });

  const busy =
    keyAction.isPending ||
    addKey.isPending ||
    updateKey.isPending ||
    removeKey.isPending ||
    saveAlertPrefs.isPending ||
    sendTestAlert.isPending;

  return (
    <section
      aria-label="Gemini API Keys"
      className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <KeyRound size={17} className="text-primary" />
            Gemini API Keys &amp; Rotation Alerts
          </h3>
          <p className="text-xs text-muted-foreground">
            Manage encrypted multi-key failover plus daily rotation reminders and quota exhaustion
            email alerts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={dailyReminderEnabled ? 'default' : 'secondary'}
            disabled={busy}
            onClick={() =>
              saveAlertPrefs.mutate({
                geminiDailyReminderEnabled: !dailyReminderEnabled,
              })
            }
          >
            <Bell size={14} />
            Daily Reminder: {dailyReminderEnabled ? 'ON' : 'OFF'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            loading={sendTestAlert.isPending}
            onClick={() => sendTestAlert.mutate('DAILY_REMINDER')}
          >
            Send test alert
          </Button>
        </div>
      </div>

      <form
        className="grid gap-3 rounded-xl border border-border bg-muted/40 p-3 text-xs sm:grid-cols-[1.5fr_0.8fr_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy)
            saveAlertPrefs.mutate({
              geminiAdminAlertEmail: alertEmail.trim() || null,
              geminiDailyReminderHourUtc: Math.max(
                0,
                Math.min(
                  23,
                  Math.trunc(Number.isFinite(Number(reminderHour)) ? Number(reminderHour) : 0),
                ),
              ),
            });
        }}
      >
        <label className="font-medium text-foreground">
          Admin alert email override
          <input
            type="email"
            className="field mt-1"
            value={alertEmail}
            onChange={(e) => setAlertEmail(e.target.value)}
            placeholder="Default: verified admin accounts"
          />
        </label>
        <label className="font-medium text-foreground">
          Reminder UTC hour (0-23)
          <input
            type="number"
            min={0}
            max={23}
            className="field mt-1"
            value={reminderHour}
            onChange={(e) => setReminderHour(e.target.value)}
          />
        </label>
        <div className="flex items-end gap-2">
          <Button size="sm" variant="secondary" disabled={busy} loading={saveAlertPrefs.isPending}>
            Save alert settings
          </Button>
        </div>
      </form>

      {lastReminderDateKey && (
        <p className="text-xs text-muted-foreground">
          Last daily reminder attempt for {lastReminderDateKey} UTC.
        </p>
      )}

      {sendTestAlert.data && (
        <p
          role="status"
          className={
            sendTestAlert.data.sent
              ? 'text-sm text-teal-700 dark:text-teal-300'
              : 'text-sm text-amber-800 dark:text-amber-300'
          }
        >
          {!sendTestAlert.data.sent && sendTestAlert.data.recipients > 0
            ? 'Email delivery unavailable. No email sent.'
            : sendTestAlert.data.sent
              ? `Test alert processed for ${sendTestAlert.data.recipients} admin recipient(s) (${sendTestAlert.data.keyCount} key(s) summarized).`
              : 'No verified admin recipients configured. Set Admin alert email override or ADMIN_EMAILS.'}
        </p>
      )}

      {feedback && (
        <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">
          {feedback}
        </p>
      )}
      {keyAction.error && <p role="alert">{keyAction.error.message}</p>}
      {(addKey.error ||
        updateKey.error ||
        removeKey.error ||
        saveAlertPrefs.error ||
        sendTestAlert.error) && (
        <p role="alert" className="text-xs text-destructive">
          {
            (
              addKey.error ||
              updateKey.error ||
              removeKey.error ||
              saveAlertPrefs.error ||
              sendTestAlert.error
            )?.message
          }
        </p>
      )}

      {keys.length > 0 && (
        <div className="space-y-2">
          {keys.map((k) => (
            <div
              key={k.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 py-2.5 text-xs"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-foreground">
                    #{k.priority} · {k.label}
                  </strong>
                  <span className="font-mono text-muted-foreground">{k.keyMask}</span>
                  <Badge
                    variant={
                      k.healthStatus === 'HEALTHY'
                        ? 'success'
                        : k.healthStatus === 'DISABLED'
                          ? 'secondary'
                          : 'destructive'
                    }
                  >
                    {k.cooldownUntil && k.healthStatus !== 'INVALID_CREDENTIALS' && k.enabled
                      ? 'Cooling down'
                      : k.healthStatus.replace(/_/g, ' ')}
                  </Badge>
                </div>
                <p className="text-muted-foreground">
                  {k.requestsToday} / {k.dailyLimit} requests today (UTC){' '}
                  {k.cooldownUntil && (
                    <span className="block text-amber-800 dark:text-amber-300">
                      Cooldown until {new Date(k.cooldownUntil).toLocaleString()}
                    </span>
                  )}
                  {k.lastAdminAlertAt
                    ? ` · Last alert attempt ${new Date(k.lastAdminAlertAt).toLocaleString()}`
                    : ''}
                </p>
              </div>
              <PersonalDataApproval
                name={k.label}
                allowed
                approved={k.personalDataApproved === true}
                termsRef={k.personalDataTermsRef ?? null}
                busy={busy}
                onChange={(patch) => updateKey.mutate({ keyId: k.id, patch })}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    updateKey.mutate({
                      keyId: k.id,
                      patch: { enabled: !k.enabled },
                    })
                  }
                >
                  {k.enabled ? 'Disable' : 'Enable'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  loading={
                    keyAction.isPending &&
                    keyAction.variables.id === k.id &&
                    keyAction.variables.action === 'ping'
                  }
                  onClick={() => keyAction.mutate({ id: k.id, action: 'ping' })}
                >
                  Test key
                </Button>
                {confirmReset === k.id ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2 text-foreground">
                    <p>Reset only this local counter? Provider limits and cooldowns still apply.</p>
                    <Button
                      size="sm"
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setConfirmReset(null)}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      disabled={busy}
                      loading={keyAction.isPending}
                      onClick={() => keyAction.mutate({ id: k.id, action: 'reset' })}
                    >
                      Confirm reset
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy || !k.requestsToday}
                    onClick={() => {
                      setConfirmRemoveId(null);
                      setConfirmReset(k.id);
                    }}
                  >
                    Reset today’s count
                  </Button>
                )}
                {confirmRemoveId === k.id ? (
                  <div
                    className="flex items-center gap-1.5"
                    role="alertdialog"
                    aria-label={`Confirm remove ${k.label}`}
                  >
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirmRemoveId(null)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={busy}
                      onClick={() => removeKey.mutate(k.id)}
                    >
                      Confirm remove
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    disabled={busy}
                    onClick={() => {
                      setConfirmReset(null);
                      setConfirmRemoveId(k.id);
                    }}
                  >
                    Remove
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <form
        className="grid gap-2 border-t pt-3 text-xs sm:grid-cols-[1fr_1.4fr_90px_80px_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) addKey.mutate();
        }}
      >
        <input
          className="field"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Key label (e.g. Gemini Pool #1)"
          required
          maxLength={80}
          disabled={!encryptionConfigured || busy}
        />
        <input
          type="password"
          autoComplete="off"
          className="field"
          aria-label="New Gemini API key"
          maxLength={512}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={
            encryptionConfigured
              ? 'Paste Gemini API key to validate & encrypt'
              : 'Configure AI_CONFIG_ENCRYPTION_KEY first'
          }
          required
          minLength={12}
          disabled={!encryptionConfigured || busy}
        />
        <input
          type="number"
          min={1}
          max={100000}
          aria-label="Key daily limit"
          className="field"
          value={dailyLimit}
          onChange={(e) => setDailyLimit(e.target.value)}
          disabled={!encryptionConfigured || busy}
        />
        <input
          type="number"
          min={1}
          max={999}
          aria-label="Key priority"
          className="field"
          value={priority}
          onChange={(e) => setPriority(e.target.value)}
          disabled={!encryptionConfigured || busy}
        />
        <Button size="sm" disabled={!encryptionConfigured || busy} loading={addKey.isPending}>
          Add Gemini key
        </Button>
      </form>
    </section>
  );
}

function AiControlCenterPanel() {
  const user = useSession();
  const client = useQueryClient();
  const [confirmPassword, setConfirmPassword] = useState('');
  const [selectedPlanEdit, setSelectedPlanEdit] = useState<PlanCode>(PlanCode.FREE);

  const aiQuery = useQuery({
    queryKey: ['admin-ai-overview', user?.id],
    queryFn: async () =>
      AiControlCenterOverviewSchema.parse(await authorized('/admin/ai/overview')),
  });

  const invalidate = () => {
    void client.invalidateQueries({ queryKey: ['admin-ai-overview'] });
    void client.invalidateQueries({ queryKey: ['billing'] });
    void client.invalidateQueries({ queryKey: ['usage-meter'] });
  };

  const toggleGlobal = useMutation({
    mutationFn: async (patch: Record<string, boolean>) =>
      authorized('/admin/ai/settings', 'PATCH', {
        ...patch,
        ...(confirmPassword ? { confirmPassword } : {}),
      }),
    onSuccess: invalidate,
  });

  const savePlanAllowances = useMutation({
    mutationFn: async (payload: {
      planCode: PlanCode;
      entitlements: Partial<PlanEntitlementsDto>;
    }) => authorized('/admin/ai/plan-allowances', 'PATCH', payload),
    onSuccess: invalidate,
  });

  const retryCheckpoints = useMutation({
    mutationFn: async (dryRun: boolean) =>
      AdminRetryCheckpointsResultSchema.parse(
        await authorized('/admin/ai/checkpoints/retry', 'POST', {
          dryRun,
          hours: 24,
          limit: 10,
        }),
      ),
    onSuccess: () => invalidate(),
  });

  if (aiQuery.isLoading) return <Loader label="Loading AI Control Center…" />;
  if (aiQuery.isError || !aiQuery.data)
    return (
      <ErrorState
        title="Could not load AI Control Center."
        error={aiQuery.error}
        retrying={aiQuery.isFetching}
        onRetry={() => void aiQuery.refetch()}
      />
    );

  const data = aiQuery.data;
  const currentPlan = data.planAllowances[selectedPlanEdit];

  return (
    <div className="space-y-6">
      <section className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-foreground">
              AI Cost Protection &amp; Global Controls
            </h2>
            <p className="text-xs text-muted-foreground">
              {data.overallDailyRequests} observed requests today · Est. month spend $
              {data.overallMonthlyEstimatedCostUsd.toFixed(4)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={data.encryptionConfigured ? 'success' : 'warning'}>
              {data.encryptionConfigured
                ? 'AES-256-GCM Secret Encryption Ready'
                : 'DB Secret Writes Disabled (No Encryption Key)'}
            </Badge>
            <Badge variant={data.redisAvailable ? 'success' : 'secondary'}>
              {data.redisAvailable ? 'Redis Connected' : 'PostgreSQL Atomic Mode'}
            </Badge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            variant={data.settings.emergencyDisableExternalAi ? 'destructive' : 'outline'}
            disabled={toggleGlobal.isPending}
            onClick={() => {
              const next = !data.settings.emergencyDisableExternalAi;
              if (
                !next ||
                window.confirm(
                  'Emergency disable ALL external AI requests? Deterministic fallback will remain active.',
                )
              ) {
                toggleGlobal.mutate({ emergencyDisableExternalAi: next });
              }
            }}
          >
            <ShieldAlert size={15} />
            {data.settings.emergencyDisableExternalAi
              ? 'External AI Emergency Disabled (Click to Re-enable)'
              : 'Emergency Disable External AI'}
          </Button>
          <Button
            size="sm"
            variant={data.settings.failoverEnabled ? 'default' : 'outline'}
            disabled={toggleGlobal.isPending}
            onClick={() =>
              toggleGlobal.mutate({
                failoverEnabled: !data.settings.failoverEnabled,
              })
            }
          >
            Automatic Failover: {data.settings.failoverEnabled ? 'ON' : 'OFF'}
          </Button>
          <Button
            size="sm"
            variant={data.settings.paidProvidersEnabled ? 'default' : 'outline'}
            disabled={toggleGlobal.isPending}
            onClick={() =>
              toggleGlobal.mutate({
                paidProvidersEnabled: !data.settings.paidProvidersEnabled,
              })
            }
          >
            Paid Providers Opt-in: {data.settings.paidProvidersEnabled ? 'ENABLED' : 'BLOCKED'}
          </Button>
          <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            Admin password (optional within 10 minutes of signing in)
            <input
              type="password"
              autoComplete="current-password"
              className="field w-44"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Confirm admin password"
            />
          </label>
        </div>
        {toggleGlobal.error && (
          <p role="alert" className="text-xs text-destructive">
            {toggleGlobal.error.message}
          </p>
        )}
      </section>

      {data.auditEvents
        .filter((e) => e.action === 'GEMINI_ALERT_TEST')
        .slice(0, 1)
        .map((e) => (
          <p key={e.id} className="text-xs text-muted-foreground">
            Last test · {new Date(e.createdAt).toLocaleString()} ·{' '}
            {/^(SMTP|Email) accepted/.test(e.summary)
              ? 'Email accepted'
              : e.summary.startsWith('Not sent')
                ? 'Not sent'
                : 'Delivery unconfirmed'}
          </p>
        ))}
      <GeminiKeyPoolSection
        key={JSON.stringify([
          data.settings.geminiAdminAlertEmail,
          data.settings.geminiDailyReminderHourUtc,
        ])}
        keys={data.geminiKeyPool ?? []}
        dailyReminderEnabled={data.settings.geminiDailyReminderEnabled ?? true}
        dailyReminderHourUtc={data.settings.geminiDailyReminderHourUtc ?? 9}
        adminAlertEmail={data.settings.geminiAdminAlertEmail ?? null}
        lastReminderDateKey={data.settings.lastGeminiReminderDateKey ?? null}
        encryptionConfigured={data.encryptionConfigured}
        confirmPassword={confirmPassword}
        onUpdated={invalidate}
      />

      <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold text-foreground">Recoverable AI Checkpoints (Last 24h)</h3>
            <p className="text-xs text-muted-foreground">
              Tasks paused on provider auth/quota/circuit errors retain prior extracted steps and
              never auto-submit browser applications on key rotation.
            </p>
          </div>
          <Badge variant={(data.resumableSummary?.total ?? 0) > 0 ? 'warning' : 'secondary'}>
            {data.resumableSummary?.total ?? 0} eligible
          </Badge>
        </div>
        {data.resumableSummary && Object.keys(data.resumableSummary.byOperation).length > 0 && (
          <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
            {Object.entries(data.resumableSummary.byOperation).map(([op, count]) => (
              <span key={op} className="rounded border border-border bg-muted/40 px-2 py-0.5">
                {op}: {count}
              </span>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            loading={retryCheckpoints.isPending && retryCheckpoints.variables === true}
            disabled={retryCheckpoints.isPending}
            onClick={() => retryCheckpoints.mutate(true)}
          >
            Preview failed AI jobs (dry run)
          </Button>
          <Button
            type="button"
            size="sm"
            loading={retryCheckpoints.isPending && retryCheckpoints.variables === false}
            disabled={retryCheckpoints.isPending || (data.resumableSummary?.total ?? 0) === 0}
            onClick={() => retryCheckpoints.mutate(false)}
          >
            Retry failed AI jobs (last 24h)
          </Button>
        </div>
        {retryCheckpoints.data && (
          <div role="status" className="rounded-xl border border-border bg-muted/40 p-3 text-xs">
            <p className="font-medium text-foreground">
              {retryCheckpoints.data.dryRun ? 'Dry-run preview:' : 'Batch retry complete:'}{' '}
              {retryCheckpoints.data.eligibleCount} eligible ·{' '}
              {retryCheckpoints.data.processedCount} processed ·{' '}
              {retryCheckpoints.data.succeededCount} resumed · {retryCheckpoints.data.failedCount}{' '}
              failed
            </p>
            {retryCheckpoints.data.items.length > 0 && (
              <ul className="mt-2 space-y-1 text-muted-foreground">
                {retryCheckpoints.data.items.slice(0, 5).map((item) => (
                  <li key={item.id}>
                    {item.operation} ({item.failedStep}) · {item.outcome}
                    {item.message ? ` — ${item.message}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {retryCheckpoints.error && (
          <p role="alert" className="text-xs text-destructive">
            {retryCheckpoints.error.message}
          </p>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        {data.providers.map((card) => (
          <ProviderCard
            key={JSON.stringify([
              card.vendor,
              card.selectedModel,
              card.priority,
              card.dailyRequestBudget,
              card.freePoolDailyBudget,
              card.premiumPoolDailyBudget,
              card.monthlySpendLimitUsd,
            ])}
            card={card}
            encryptionConfigured={data.encryptionConfigured}
            confirmPassword={confirmPassword}
            onUpdated={invalidate}
          />
        ))}
      </div>

      <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-foreground">Global Subscription Tier Allowances</h3>
          <select
            aria-label="Plan tier to configure"
            className="field w-36"
            value={selectedPlanEdit}
            onChange={(e) => setSelectedPlanEdit(e.target.value as PlanCode)}
          >
            <option value="FREE">FREE</option>
            <option value="PRO">PRO</option>
            <option value="SCALE">SCALE</option>
          </select>
        </div>
        <form
          key={selectedPlanEdit + JSON.stringify(currentPlan)}
          className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const readInt = (field: string, fallback: number, min: number, max: number) => {
              const raw = String(fd.get(field) ?? '').trim();
              if (!raw) return fallback;
              const num = Number(raw);
              return Number.isFinite(num)
                ? Math.max(min, Math.min(max, Math.trunc(num)))
                : fallback;
            };
            const rawSaved = String(fd.get('maxSavedJobs') ?? '').trim();
            const parsedSaved = rawSaved ? Number(rawSaved) : NaN;
            savePlanAllowances.mutate({
              planCode: selectedPlanEdit,
              entitlements: {
                quickSearchesPerDay: readInt(
                  'quickSearchesPerDay',
                  currentPlan.quickSearchesPerDay,
                  1,
                  1000,
                ),
                matchRunsPerDay: readInt('matchRunsPerDay', currentPlan.matchRunsPerDay, 1, 1000),
                maxJobsPerMatchRun: readInt(
                  'maxJobsPerMatchRun',
                  currentPlan.maxJobsPerMatchRun,
                  1,
                  1000,
                ),
                maxResumes: readInt('maxResumes', currentPlan.maxResumes, 1, 100),
                monthlyAiCredits: readInt(
                  'monthlyAiCredits',
                  currentPlan.monthlyAiCredits,
                  0,
                  100000,
                ),
                maxSavedJobs:
                  !rawSaved || !Number.isFinite(parsedSaved)
                    ? null
                    : Math.max(1, Math.min(100000, Math.trunc(parsedSaved))),
                advancedAnalytics: fd.get('advancedAnalytics') === 'true',
                scheduledMatching: fd.get('scheduledMatching') === 'true',
              },
            });
          }}
        >
          <label>
            Quick searches/day
            <input
              className="field mt-1"
              type="number"
              name="quickSearchesPerDay"
              defaultValue={currentPlan.quickSearchesPerDay}
            />
          </label>
          <label>
            Match runs/day
            <input
              className="field mt-1"
              type="number"
              name="matchRunsPerDay"
              defaultValue={currentPlan.matchRunsPerDay}
            />
          </label>
          <label>
            Max jobs/match run
            <input
              className="field mt-1"
              type="number"
              name="maxJobsPerMatchRun"
              defaultValue={currentPlan.maxJobsPerMatchRun}
            />
          </label>
          <label>
            Max resumes
            <input
              className="field mt-1"
              type="number"
              name="maxResumes"
              defaultValue={currentPlan.maxResumes}
            />
          </label>
          <label>
            Monthly AI credits
            <input
              className="field mt-1"
              type="number"
              name="monthlyAiCredits"
              defaultValue={currentPlan.monthlyAiCredits}
            />
          </label>
          <label>
            Max saved jobs (blank=∞)
            <input
              className="field mt-1"
              type="number"
              name="maxSavedJobs"
              defaultValue={currentPlan.maxSavedJobs ?? ''}
            />
          </label>
          <label>
            Advanced analytics
            <select
              className="field mt-1"
              name="advancedAnalytics"
              defaultValue={String(currentPlan.advancedAnalytics)}
            >
              <option value="true">Enabled</option>
              <option value="false">Disabled</option>
            </select>
          </label>
          <label>
            Scheduled matching
            <select
              className="field mt-1"
              name="scheduledMatching"
              defaultValue={String(currentPlan.scheduledMatching)}
            >
              <option value="true">Enabled</option>
              <option value="false">Disabled</option>
            </select>
          </label>
          <div className="col-span-2 sm:col-span-4 flex items-center gap-3">
            <Button size="sm" loading={savePlanAllowances.isPending}>
              Update {selectedPlanEdit} allowances
            </Button>
            {savePlanAllowances.isSuccess && (
              <span role="status" className="text-emerald-700 dark:text-emerald-300">
                Allowances saved
              </span>
            )}
          </div>
        </form>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
          <h3 className="font-semibold text-foreground">Recent AI Failures</h3>
          {!data.recentFailures.length ? (
            <p className="text-sm text-muted-foreground">No failed AI requests logged.</p>
          ) : (
            <ul className="divide-y divide-border text-xs">
              {data.recentFailures.map((f) => (
                <li key={f.id} className="flex items-center justify-between gap-2 py-2">
                  <div>
                    <strong className="text-foreground">
                      {f.vendor}:{f.model}
                    </strong>{' '}
                    · {f.operation} · {f.errorKind ?? 'ERROR'}
                    {f.httpStatus ? ` (HTTP ${f.httpStatus})` : ''}
                  </div>
                  <span className="text-muted-foreground">
                    {f.latencyMs}ms · {new Date(f.createdAt).toLocaleTimeString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
          <h3 className="font-semibold text-foreground">Sanitized Admin Audit Log</h3>
          {!data.auditEvents.length ? (
            <p className="text-sm text-muted-foreground">No administrative changes recorded yet.</p>
          ) : (
            <ul className="divide-y divide-border text-xs">
              {data.auditEvents.map((a) => (
                <li key={a.id} className="py-2">
                  <div className="flex items-center justify-between gap-2">
                    <strong className="text-foreground">{a.action}</strong>
                    <span className="text-muted-foreground">
                      {new Date(a.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-muted-foreground">{a.summary}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function SystemAndSourcesPanel() {
  const user = useSession();
  const sysQuery = useQuery({
    queryKey: ['admin-system-analytics', user?.id],
    queryFn: async () =>
      (await authorized('/admin/system-analytics')) as {
        maintenance?: {
          startedAt: string;
          status: string;
          summary?: {
            syncCount: number;
            syncErrors: number;
            rematch: { processed: number; failed: number };
          } | null;
        }[];
        systemHealth: {
          api: string;
          database: string;
          redisConnected: boolean;
          workersEnabled: boolean;
        };
        sourceHealthSummary: Record<string, number>;
        recentBillingEvents: {
          id: string;
          email: string;
          planCode: string;
          kind: string;
          description: string;
          delta: number;
          balance: number;
          createdAt: string;
        }[];
      },
  });
  const sourcesQuery = useQuery({
    queryKey: ['job-sources', user?.id],
    queryFn: async () => JobSourceSchema.array().parse(await authorized('/job-sources')),
  });

  return (
    <div className="space-y-6">
      <FreeLimitsCard />
      <ChannelPostsPanel />
      {(sysQuery.isError || sourcesQuery.isError) && (
        <ErrorState
          title="Could not load system and source health"
          error={sysQuery.error ?? sourcesQuery.error}
          retrying={sysQuery.isFetching || sourcesQuery.isFetching}
          onRetry={() => {
            void sysQuery.refetch();
            void sourcesQuery.refetch();
          }}
        />
      )}
      {sysQuery.data && (
        <>
          <section className="rounded-xl border border-border bg-card p-4 text-sm">
            <h3 className="font-semibold">Scheduled maintenance</h3>
            <p>
              Queue worker heartbeat:{' '}
              {sysQuery.data.systemHealth.workersEnabled ? 'Detected' : 'Not detected'} (dedicated
              sync runs tracked separately)
            </p>
            {sysQuery.data.maintenance?.length ? (
              sysQuery.data.maintenance.map((r, i) => (
                <p key={i}>
                  {new Date(r.startedAt).toLocaleString()} - {r.status}
                  {r.summary &&
                    ' / Sources: ' +
                      r.summary.syncCount +
                      ' / Sync errors: ' +
                      r.summary.syncErrors +
                      ' / Rematched: ' +
                      r.summary.rematch.processed +
                      ' / Failed: ' +
                      r.summary.rematch.failed}
                </p>
              ))
            ) : (
              <p>No recorded runs yet.</p>
            )}
          </section>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-border bg-card p-4 text-sm">
              <span className="text-xs text-muted-foreground">API Server</span>
              <strong className="mt-1 flex items-center gap-1.5 text-base">
                <CheckCircle2 size={15} className="text-emerald-600 dark:text-emerald-400" />
                {sysQuery.data.systemHealth.api.toUpperCase()}
              </strong>
            </div>
            <div className="rounded-xl border border-border bg-card p-4 text-sm">
              <span className="text-xs text-muted-foreground">PostgreSQL</span>
              <strong className="mt-1 flex items-center gap-1.5 text-base">
                <Database size={15} className="text-primary" />
                {sysQuery.data.systemHealth.database.toUpperCase()}
              </strong>
            </div>
            <div className="rounded-xl border border-border bg-card p-4 text-sm">
              <span className="text-xs text-muted-foreground">Redis Cache</span>
              <strong className="mt-1 block text-base">
                {sysQuery.data.systemHealth.redisConnected ? 'CONNECTED' : 'LOCAL / DB FALLBACK'}
              </strong>
            </div>
            <div className="rounded-xl border border-border bg-card p-4 text-sm">
              <span className="text-xs text-muted-foreground">General Workers</span>
              <strong className="mt-1 block text-base">
                {sysQuery.data.systemHealth.workersEnabled ? 'ACTIVE' : 'NO HEARTBEAT'}
              </strong>
            </div>
          </div>

          <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-sm">
            <h3 className="font-semibold text-foreground">Recent Plan &amp; Credit Events</h3>
            <ul className="divide-y divide-border text-xs">
              {sysQuery.data.recentBillingEvents.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div>
                    <strong className="text-foreground">{e.email}</strong> ({e.planCode}) ·{' '}
                    {e.description}
                  </div>
                  <div className="tabular-nums">
                    <span className="font-semibold">{e.delta > 0 ? `+${e.delta}` : e.delta}</span>{' '}
                    (bal {e.balance}) · {new Date(e.createdAt).toLocaleString()}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {sourcesQuery.data && <SourcesPanel sources={sourcesQuery.data} />}
    </div>
  );
}

export default function AdminPage() {
  const [tab, setTab] = useState<'users' | 'footprint' | 'ai' | 'system'>('users');
  const [activityOpen, setActivityOpen] = useState(false);
  const activitySheetId = useId();
  const [search, setSearch] = useState(''),
    [plan, setPlan] = useState(''),
    [page, setPage] = useState(1);
  const user = useSession(),
    key = ['admin', user?.id];
  const overview = useQuery({
    queryKey: [...key, 'overview'],
    queryFn: async () => AdminOverviewSchema.parse(await authorized('/admin/overview')),
  });
  const list = useQuery({
    queryKey: [...key, search, plan, page],
    queryFn: async () =>
      AdminPageSchema.parse(
        await authorized(
          '/admin/users?' +
            new URLSearchParams({
              search,
              page: String(page),
              ...(plan ? { planCode: plan } : {}),
            }),
        ),
      ),
  });
  const o = overview.data,
    d = list.data;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Manage access"
        accent="& AI control"
        subtitle="Administer user entitlements, workspace footprint telemetry, AI budgets, and job sources."
        icon={ShieldAlert}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Admin sections">
              {(
                [
                  ['users', 'Users & Plans', Users],
                  ['footprint', 'Footprint', PieChart],
                  ['ai', 'AI Control Center', Bot],
                  ['system', 'Sources & Billing', Sparkles],
                ] as const
              ).map(([id, label, Icon]) => (
                <Button
                  key={id}
                  role="tab"
                  aria-selected={tab === id}
                  size="sm"
                  variant={tab === id ? 'default' : 'secondary'}
                  onClick={() => setTab(id)}
                >
                  <Icon size={15} />
                  {label}
                </Button>
              ))}
            </div>
            <Button asChild size="sm" variant="secondary">
              <Link to="/admin/ingestion">
                <Inbox size={15} />
                Job Scraping & Ingestion
              </Link>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-haspopup="dialog"
              aria-expanded={activityOpen}
              aria-controls={activityOpen ? activitySheetId : undefined}
              onClick={() => setActivityOpen(true)}
            >
              <Activity size={15} />
              Activity logs
            </Button>
          </div>
        }
      />

      {tab === 'users' && (
        <div className="space-y-4">
          {o && (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              {Object.entries({
                Users: o.totalUsers,
                Pro: o.proUsers,
                Scale: o.scaleUsers,
                Complimentary: o.complimentaryUsers,
                Applications: o.totalApplications,
              }).map(([label, value]) => (
                <div className="rounded-xl border border-border bg-card p-3 text-sm" key={label}>
                  <span className="text-muted-foreground">{label}</span>
                  <strong className="block text-xl text-foreground">{value}</strong>
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm">
            <form
              className="flex flex-1 flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                setSearch(String(new FormData(e.currentTarget).get('search')));
                setPage(1);
              }}
            >
              <label className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
                Name or email
                <input className="field mt-1" name="search" maxLength={160} />
              </label>
              <select
                aria-label="Filter by plan"
                className="field sm:w-36"
                value={plan}
                onChange={(e) => {
                  setPlan(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">All plans</option>
                {['FREE', 'PRO', 'SCALE'].map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
              <Button loading={list.isFetching}>Search</Button>
              <Button
                type="reset"
                variant="outline"
                onClick={() => {
                  setPlan('');
                  setSearch('');
                  setPage(1);
                }}
              >
                Reset filters
              </Button>
            </form>
            <Button
              variant="secondary"
              loading={list.isFetching || overview.isFetching}
              onClick={() => {
                void list.refetch();
                void overview.refetch();
              }}
            >
              Refresh users and totals
            </Button>
          </div>
          {overview.isLoading && <Loader label="Loading account overview…" />}
          {(overview.isError || list.isError) && (
            <ErrorState
              title="Could not load account data. Refresh and try again."
              retrying={overview.isFetching || list.isFetching}
              onRetry={() => {
                void overview.refetch();
                void list.refetch();
              }}
            />
          )}
          {list.isPending && <Loader label="Loading users…" />}
          {d && (
            <>
              {!d.total && <p>No users found. Try another name or plan.</p>}
              <div className="account-grid">
                {d.items.map((row) => (
                  <Account key={JSON.stringify([row.id, row.adminNote])} row={row} />
                ))}
              </div>
              <div className="flex items-center gap-3">
                <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
                  Previous
                </Button>
                Page {page}
                <Button disabled={page * d.limit >= d.total} onClick={() => setPage(page + 1)}>
                  Next
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'footprint' && (
        <AdminFootprintPanel
          openPool={() => setTab('ai')}
          onOpenLogs={() => setActivityOpen(true)}
        />
      )}
      {tab === 'ai' && (
        <>
          <InterviewControls />
          <Button variant="outline" onClick={() => setTab('footprint')}>
            Inspect workspace activity
          </Button>
          <AiControlCenterPanel />
        </>
      )}
      {tab === 'system' && (
        <>
          <AdminBillingPanels />
          <SystemAndSourcesPanel />
          <JobReportsPanel />
        </>
      )}
      {activityOpen && (
        <Sheet
          id={activitySheetId}
          title="Workspace activity logs"
          close={() => setActivityOpen(false)}
        >
          <ActivityPanel />
        </Sheet>
      )}
    </div>
  );
}
