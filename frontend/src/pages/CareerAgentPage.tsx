import { EmptyState, ErrorState } from '@/components/ui/States';
import { DeterministicNotice, FallbackText } from '@/components/privacy/DeterministicNotice';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  Brain,
  CalendarDays,
  Check,
  Compass,
  ExternalLink,
  Map as MapIcon,
  MessageSquarePlus,
  Pencil,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  AgentConversationSchema,
  AgentMemoryKind,
  AgentMemorySchema,
  AgentMessagesPageSchema,
  AgentPlanSchema,
  AgentRoadmapSchema,
  AgentSettingsSchema,
  AgentStarterPromptSchema,
  ConfirmAgentActionResponseSchema,
  SendAgentMessageResponseSchema,
  type AgentConversationDto,
  type AgentMemoryDto,
  type AgentPendingActionDto,
  type AgentSuggestedMemoryDto,
} from '@jobpilot/shared';
import { z } from 'zod';
import { authorized, useSession } from '@/api/client';
import { Sheet } from '@/components/ResultTools';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loader } from '@/components/ui/Loader';
import { PageHeader, Section } from '@/components/ui/PagePrimitives';

type AgentTab = 'chat' | 'plan' | 'roadmap' | 'memory';

function ActionCard({
  action,
  busy,
  onConfirm,
  onCancel,
}: {
  action: AgentPendingActionDto;
  busy: boolean;
  onConfirm: (id: string) => void;
  onCancel: (id: string) => void;
}) {
  const statusVariant =
    action.status === 'CONFIRMED'
      ? 'success'
      : action.status === 'CANCELLED' || action.status === 'EXPIRED'
        ? 'secondary'
        : 'warning';

  return (
    <div className="rounded-xl border border-border bg-muted/40 p-3 text-xs space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-foreground">{action.title}</div>
        <Badge variant={statusVariant}>{action.status}</Badge>
      </div>
      <p className="text-muted-foreground">{action.description}</p>
      {action.status === 'PENDING' && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => onConfirm(action.id)}
          >
            <Check size={14} />
            Confirm action
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => onCancel(action.id)}
          >
            <X size={14} />
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

export function CareerAgentPage() {
  const user = useSession();
  const queryClient = useQueryClient();
  const keyPrefix = useMemo(() => ['agent', user?.id ?? 'anon'], [user?.id]);

  const [tab, setTab] = useState<AgentTab>('chat');
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [mobileConvsOpen, setMobileConvsOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [draftText, setDraftText] = useState('');
  const [useAi, setUseAi] = useState(false);
  const [dismissedMemories, setDismissedMemories] = useState<string[]>([]);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [planPeriod, setPlanPeriod] = useState<'day' | 'week'>('day');
  const [roadmapRoleInput, setRoadmapRoleInput] = useState('');
  const [appliedRoadmapRole, setAppliedRoadmapRole] = useState<string | undefined>(undefined);
  const [newMemoryKind, setNewMemoryKind] = useState<AgentMemoryKind>('PREFERENCE');
  const [newMemoryText, setNewMemoryText] = useState('');
  const [editingMemory, setEditingMemory] = useState<AgentMemoryDto | null>(null);
  const [editMemoryText, setEditMemoryText] = useState('');
  const [confirmClearMemory, setConfirmClearMemory] = useState(false);

  const settingsQuery = useQuery({
    queryKey: [...keyPrefix, 'settings'],
    queryFn: async ({ signal }) =>
      AgentSettingsSchema.parse(await authorized('/agent/settings', 'GET', undefined, signal)),
  });

  const conversationsQuery = useQuery({
    queryKey: [...keyPrefix, 'conversations'],
    queryFn: async ({ signal }) =>
      z
        .array(AgentConversationSchema)
        .parse(await authorized('/agent/conversations', 'GET', undefined, signal)),
  });

  const activeConversationId =
    selectedConversationId ?? conversationsQuery.data?.[0]?.id ?? null;

  useEffect(() => {
    if (!selectedConversationId && conversationsQuery.data?.[0]?.id) {
      setSelectedConversationId(conversationsQuery.data[0].id);
    }
  }, [conversationsQuery.data, selectedConversationId]);

  const messagesQuery = useQuery({
    queryKey: [...keyPrefix, 'messages', activeConversationId],
    enabled: Boolean(activeConversationId),
    queryFn: async ({ signal }) =>
      AgentMessagesPageSchema.parse(
        await authorized(
          `/agent/conversations/${activeConversationId}/messages`,
          'GET',
          undefined,
          signal,
        ),
      ),
  });

  const promptsQuery = useQuery({
    queryKey: [...keyPrefix, 'prompts'],
    queryFn: async ({ signal }) =>
      z
        .array(AgentStarterPromptSchema)
        .parse(await authorized('/agent/prompts', 'GET', undefined, signal)),
  });

  const memoryQuery = useQuery({
    queryKey: [...keyPrefix, 'memory'],
    queryFn: async ({ signal }) =>
      z.array(AgentMemorySchema).parse(await authorized('/agent/memory', 'GET', undefined, signal)),
  });

  const planQuery = useQuery({
    queryKey: [...keyPrefix, 'plan', planPeriod],
    enabled: tab === 'plan',
    queryFn: async ({ signal }) =>
      AgentPlanSchema.parse(
        await authorized(`/agent/plan?period=${planPeriod}`, 'GET', undefined, signal),
      ),
  });

  const roadmapQuery = useQuery({
    queryKey: [...keyPrefix, 'roadmap', appliedRoadmapRole ?? ''],
    enabled: tab === 'roadmap',
    queryFn: async ({ signal }) => {
      const qs = appliedRoadmapRole ? `?role=${encodeURIComponent(appliedRoadmapRole)}` : '';
      return AgentRoadmapSchema.parse(
        await authorized(`/agent/roadmap${qs}`, 'GET', undefined, signal),
      );
    },
  });

  const invalidateAgent = async () => {
    await queryClient.invalidateQueries({ queryKey: keyPrefix });
  };

  const createConversation = useMutation({
    mutationFn: async (title?: string) =>
      AgentConversationSchema.parse(
        await authorized('/agent/conversations', 'POST', title ? { title } : {}),
      ),
    onSuccess: async (conv) => {
      setSelectedConversationId(conv.id);
      setMobileConvsOpen(false);
      await invalidateAgent();
    },
  });

  const renameConversation = useMutation({
    mutationFn: async ({ id, title }: { id: string; title: string }) =>
      AgentConversationSchema.parse(await authorized(`/agent/conversations/${id}`, 'PATCH', { title })),
    onSuccess: async () => {
      setRenamingId(null);
      await invalidateAgent();
    },
  });

  const deleteConversation = useMutation({
    mutationFn: async (id: string) => authorized(`/agent/conversations/${id}`, 'DELETE'),
    onSuccess: async (_, deletedId) => {
      if (selectedConversationId === deletedId) setSelectedConversationId(null);
      await invalidateAgent();
    },
  });

  const sendMessage = useMutation({
    mutationFn: async (text: string) => {
      let convId = activeConversationId;
      if (!convId) {
        const created = AgentConversationSchema.parse(
          await authorized('/agent/conversations', 'POST', {}),
        );
        convId = created.id;
        setSelectedConversationId(convId);
      }
      return SendAgentMessageResponseSchema.parse(
        await authorized(`/agent/conversations/${convId}/messages`, 'POST', {
          text,
          useAi,
        }),
      );
    },
    onSuccess: async (res) => {
      setDraftText('');
      setActionFeedback(res.aiFallbackReason ?? null);
      setSelectedConversationId(res.conversation.id);
      await Promise.all([
        invalidateAgent(),
        queryClient.invalidateQueries({ queryKey: ['usage-meter'] }),
      ]);
    },
  });

  const confirmAction = useMutation({
    mutationFn: async (actionId: string) =>
      ConfirmAgentActionResponseSchema.parse(
        await authorized(`/agent/actions/${actionId}/confirm`, 'POST', {}),
      ),
    onSuccess: async (res) => {
      setActionFeedback(res.message);
      await Promise.all([
        invalidateAgent(),
        queryClient.invalidateQueries({ queryKey: ['jobs'] }),
        queryClient.invalidateQueries({ queryKey: ['matches'] }),
        queryClient.invalidateQueries({ queryKey: ['applications'] }),
      ]);
    },
  });

  const cancelAction = useMutation({
    mutationFn: async (actionId: string) =>
      authorized(`/agent/actions/${actionId}/cancel`, 'POST', {}),
    onSuccess: async () => {
      setActionFeedback('Action cancelled.');
      await invalidateAgent();
    },
  });

  const saveMemory = useMutation({
    mutationFn: async (input: {
      kind: AgentMemoryKind;
      text: string;
      source: 'USER' | 'AGENT_SUGGESTED';
    }) => AgentMemorySchema.parse(await authorized('/agent/memory', 'POST', input)),
    onSuccess: async (_, vars) => {
      setNewMemoryText('');
      setDismissedMemories((prev) => [...prev, `${vars.kind}:${vars.text}`]);
      await invalidateAgent();
    },
  });

  const patchMemory = useMutation({
    mutationFn: async ({ id, text }: { id: string; text: string }) =>
      AgentMemorySchema.parse(await authorized(`/agent/memory/${id}`, 'PATCH', { text })),
    onSuccess: async () => {
      setEditingMemory(null);
      await invalidateAgent();
    },
  });

  const removeMemory = useMutation({
    mutationFn: async (id: string) => authorized(`/agent/memory/${id}`, 'DELETE'),
    onSuccess: invalidateAgent,
  });

  const clearMemories = useMutation({
    mutationFn: async () => authorized('/agent/memory', 'DELETE', {}),
    onSuccess: async () => {
      setConfirmClearMemory(false);
      await invalidateAgent();
    },
  });

  const toggleMemorySetting = useMutation({
    mutationFn: async (memoryEnabled: boolean) =>
      AgentSettingsSchema.parse(await authorized('/agent/settings', 'PATCH', { memoryEnabled })),
    onSuccess: invalidateAgent,
  });

  const settings = settingsQuery.data;
  const aiAllowed = Boolean(
    settings &&
      settings.aiAvailable &&
      settings.aiDailyUsed < settings.aiDailyLimit &&
      settings.aiCreditsRemaining >= settings.aiCreditCost,
  );

  const conversationsList = (
    <div className="space-y-2">
      <Button
        type="button"
        size="sm"
        className="w-full justify-start"
        disabled={createConversation.isPending}
        onClick={() => createConversation.mutate(undefined)}
      >
        <MessageSquarePlus size={15} />
        New conversation
      </Button>
      {conversationsQuery.isLoading && <Loader label="Loading chats…" />}
      {conversationsQuery.data?.length === 0 && (
        <EmptyState
          className="px-2 py-3 text-xs"
          title="No saved chats yet. Ask a question or pick a starter prompt to begin."
          action={
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => document.getElementById('agent-composer')?.focus()}
            >
              Ask a question
            </Button>
          }
        />
      )}
      <ul className="space-y-1.5" aria-label="Career Agent conversations">
        {conversationsQuery.data?.map((conv: AgentConversationDto) => {
          const isActive = conv.id === activeConversationId;
          return (
            <li
              key={conv.id}
              className={`rounded-xl border p-2.5 text-xs transition-colors ${
                isActive
                  ? 'border-primary/40 bg-primary/10 text-foreground'
                  : 'border-border bg-card/60 text-card-foreground hover:bg-muted/50'
              }`}
            >
              {renamingId === conv.id ? (
                <form
                  className="flex items-center gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (renameTitle.trim()) {
                      renameConversation.mutate({ id: conv.id, title: renameTitle.trim() });
                    }
                  }}
                >
                  <input
                    aria-label="Rename conversation"
                    className="field mt-0 h-8 flex-1 text-xs"
                    maxLength={120}
                    value={renameTitle}
                    onChange={(e) => setRenameTitle(e.target.value)}
                  />
                  <Button type="submit" size="sm" variant="outline" aria-label="Save title">
                    <Check size={12} />
                  </Button>
                </form>
              ) : (
                <div className="flex items-center justify-between gap-1.5">
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left font-medium truncate"
                    onClick={() => {
                      setSelectedConversationId(conv.id);
                      setMobileConvsOpen(false);
                    }}
                  >
                    {conv.title}
                  </button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-6 w-6"
                    aria-label={`Rename ${conv.title}`}
                    onClick={() => {
                      setRenamingId(conv.id);
                      setRenameTitle(conv.title);
                    }}
                  >
                    <Pencil size={12} />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-6 w-6 text-destructive"
                    aria-label={`Delete ${conv.title}`}
                    onClick={() => deleteConversation.mutate(conv.id)}
                  >
                    <Trash2 size={12} />
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );

  const failedQueries = [settingsQuery, conversationsQuery, promptsQuery, memoryQuery].filter(
    (q) => q.isError,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Career"
        accent="Agent"
        subtitle="Ask grounded questions across your resume, matches, skill gaps, applications, and repositories. Confirm any action before changes are saved."
        icon={Sparkles}
        badge={
          settings ? (
            <Badge variant="secondary">
              {settings.aiAvailable
                ? `AI ${settings.aiDailyUsed}/${settings.aiDailyLimit} today · ${settings.aiCreditsRemaining} cr`
                : 'Built-in mode'}
            </Badge>
          ) : undefined
        }
        actions={
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Career Agent views">
            {(
              [
                ['chat', 'Chat', Bot],
                ['plan', 'Today / Week Plan', CalendarDays],
                ['roadmap', 'Career Roadmap', MapIcon],
                ['memory', 'Memory & Settings', Brain],
              ] as const
            ).map(([key, label, Icon]) => (
              <Button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                variant={tab === key ? 'default' : 'outline'}
                size="sm"
                onClick={() => setTab(key)}
              >
                <Icon size={15} />
                {label}
              </Button>
            ))}
          </div>
        }
      />

      {failedQueries.length > 0 && (
        <ErrorState
          title="Could not load parts of your Career Agent"
          error={failedQueries[0]?.error}
          retrying={failedQueries.some((q) => q.isFetching)}
          onRetry={() => {
            for (const failed of failedQueries) void failed.refetch();
          }}
        />
      )}

      {tab === 'chat' && (
        <div className="grid gap-5 lg:grid-cols-[270px_minmax(0,1fr)]">
          <aside className="hidden rounded-2xl border border-border bg-card p-4 shadow-sm lg:block">
            {conversationsList}
          </aside>

          <Section
            title={messagesQuery.data?.conversation.title ?? 'Assistant'}
            description="Every answer separates facts from your workspace data and actionable suggestions."
            actions={
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="lg:hidden"
                onClick={() => setMobileConvsOpen(true)}
              >
                Chats ({conversationsQuery.data?.length ?? 0})
              </Button>
            }
          >
            {actionFeedback && (
              <div
                role="status"
                className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/10 px-3 py-2 text-xs text-foreground"
              >
                <span>
                  <FallbackText text={actionFeedback} />
                </span>
                <button
                  type="button"
                  aria-label="Dismiss notice"
                  onClick={() => setActionFeedback(null)}
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {messagesQuery.isLoading && activeConversationId && <Loader label="Loading conversation…" />}
            {messagesQuery.isError && (
              <ErrorState
                title="Could not load conversation messages."
                retrying={messagesQuery.isFetching}
                onRetry={() => void messagesQuery.refetch()}
              />
            )}

            {(!messagesQuery.data?.items.length || !activeConversationId) && !messagesQuery.isLoading && (
              <div
                data-state={activeConversationId ? undefined : 'empty'}
                className="mb-4 space-y-3 rounded-xl border border-border bg-muted/30 p-4"
              >
                <p className="text-sm font-medium text-foreground">
                  Start with a question based on your current workspace:
                </p>
                <div className="flex flex-wrap gap-2">
                  {(promptsQuery.data ?? []).map((chip) => (
                    <Button
                      key={chip.id}
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={sendMessage.isPending}
                      onClick={() => sendMessage.mutate(chip.prompt)}
                    >
                      <Compass size={14} />
                      {chip.label}
                    </Button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-4">
              {messagesQuery.data?.items.map((msg) => (
                <article
                  key={msg.id}
                  className={`rounded-2xl border p-4 text-sm ${
                    msg.role === 'USER'
                      ? 'ml-auto max-w-2xl rounded-br-md border-primary/25 bg-gradient-to-br from-primary/12 to-aurora/10 text-foreground'
                      : 'rounded-bl-md border-border bg-card/90 text-card-foreground shadow-[var(--panel-shadow)]'
                  }`}
                >
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="font-semibold text-foreground">
                      {msg.role === 'USER' ? 'You' : 'Career Agent'}
                    </span>
                    <div className="flex items-center gap-2">
                      {msg.role === 'ASSISTANT' && (
                        <Badge variant={msg.engine === 'AI' ? 'violet' : 'outline'}>
                          {msg.engine === 'AI' ? 'AI' : 'Built-in'}
                        </Badge>
                      )}
                      {msg.intent && <span>{msg.intent.replace(/_/g, ' ')}</span>}
                    </div>
                  </div>

                  {msg.role === 'ASSISTANT' && msg.fromData && msg.suggestion ? (
                    <div className="space-y-3">
                      <div className="rounded-xl border border-border bg-muted/35 p-3">
                        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-foreground">
                          From your data
                        </p>
                        <p className="whitespace-pre-line text-foreground">{msg.fromData}</p>
                      </div>
                      <div className="rounded-xl border border-primary/20 bg-primary/5 p-3">
                        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-primary">
                          Suggestion
                        </p>
                        <p className="whitespace-pre-line text-foreground">{msg.suggestion}</p>
                      </div>
                    </div>
                  ) : (
                    <p className="whitespace-pre-line">{msg.content}</p>
                  )}

                  {msg.citations.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-1.5" aria-label="Citations">
                      <span className="text-xs font-medium text-muted-foreground">Sources:</span>
                      {msg.citations.map((cite) => (
                        <Link
                          key={`${cite.type}:${cite.id}`}
                          to={cite.path || '/dashboard'}
                          className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-xs font-medium text-foreground hover:border-primary/40"
                        >
                          <span>{cite.type}:</span>
                          <span>{cite.label}</span>
                          <ExternalLink size={11} />
                        </Link>
                      ))}
                    </div>
                  )}

                  {msg.actions.length > 0 && (
                    <div className="mt-3 space-y-2">
                      {msg.actions.map((act) => (
                        <ActionCard
                          key={act.id}
                          action={act}
                          busy={confirmAction.isPending || cancelAction.isPending}
                          onConfirm={(id) => confirmAction.mutate(id)}
                          onCancel={(id) => cancelAction.mutate(id)}
                        />
                      ))}
                    </div>
                  )}

                  {msg.suggestedMemories.length > 0 && (
                    <div className="mt-3 space-y-2">
                      {msg.suggestedMemories
                        .filter(
                          (sm: AgentSuggestedMemoryDto) =>
                            !dismissedMemories.includes(`${sm.kind}:${sm.text}`),
                        )
                        .map((sm: AgentSuggestedMemoryDto) => (
                          <div
                            key={`${sm.kind}:${sm.text}`}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2 text-xs"
                          >
                            <div>
                              <span className="font-semibold text-foreground">
                                Suggested memory ({sm.kind}):
                              </span>{' '}
                              <span className="text-muted-foreground">{sm.text}</span>
                            </div>
                            <div className="flex gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={saveMemory.isPending}
                                onClick={() =>
                                  saveMemory.mutate({
                                    kind: sm.kind,
                                    text: sm.text,
                                    source: 'AGENT_SUGGESTED',
                                  })
                                }
                              >
                                Save
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  setDismissedMemories((prev) => [
                                    ...prev,
                                    `${sm.kind}:${sm.text}`,
                                  ])
                                }
                              >
                                Dismiss
                              </Button>
                            </div>
                          </div>
                        ))}
                    </div>
                  )}
                </article>
              ))}
              {sendMessage.isPending && (
                <div role="status" className="flex items-center gap-3 text-sm text-muted-foreground">
                  <span className="fd-thinking" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  Career Agent is working on your answer…
                </div>
              )}
            </div>

            {(sendMessage.error || confirmAction.error || cancelAction.error) && (
              <p role="alert" className="mt-3 text-xs text-destructive">
                {(sendMessage.error || confirmAction.error || cancelAction.error)?.message}
              </p>
            )}

            <form
              className="mt-4 space-y-3 border-t border-border pt-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (draftText.trim() && !sendMessage.isPending) {
                  sendMessage.mutate(draftText.trim());
                }
              }}
            >
              <label className="block text-xs font-medium text-muted-foreground">
                Ask your Career Agent
                <textarea
                  id="agent-composer"
                  rows={2}
                  maxLength={2000}
                  className="field mt-1 w-full resize-y"
                  placeholder="e.g. Why am I getting low match scores? / Find the best backend jobs for my profile"
                  value={draftText}
                  onChange={(e) => setDraftText(e.target.value)}
                />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <DeterministicNotice when={settings?.privacyReason} />
                {settings?.aiAvailable ? (
                  <label className="flex items-center gap-2 text-xs text-foreground">
                    <input
                      type="checkbox"
                      checked={useAi && aiAllowed}
                      disabled={!aiAllowed}
                      onChange={(e) => setUseAi(e.target.checked)}
                    />
                    <span>
                      Use AI enhancement ({settings.aiCreditCost} credit ·{' '}
                      {settings.aiDailyUsed}/{settings.aiDailyLimit} daily ·{' '}
                      {settings.aiCreditsRemaining} cr available)
                    </span>
                  </label>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    Built-in deterministic mode active (0 credits required).
                  </span>
                )}
                <Button
                  type="submit"
                  size="sm"
                  variant="ai"
                  loading={sendMessage.isPending}
                  disabled={!draftText.trim() || sendMessage.isPending}
                >
                  <Send size={14} />
                  Send message
                </Button>
              </div>
            </form>
          </Section>
        </div>
      )}

      {tab === 'plan' && (
        <Section
          title={planPeriod === 'day' ? "Today's Action Plan" : "This Week's Action Plan"}
          description="Concrete prioritized steps drawn directly from your matches, applications, interviews, and resume checks."
          actions={
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={planPeriod === 'day' ? 'default' : 'outline'}
                onClick={() => setPlanPeriod('day')}
              >
                Today
              </Button>
              <Button
                type="button"
                size="sm"
                variant={planPeriod === 'week' ? 'default' : 'outline'}
                onClick={() => setPlanPeriod('week')}
              >
                This week
              </Button>
            </div>
          }
        >
          {planQuery.isLoading && <Loader label="Building action plan…" />}
          {planQuery.isError && (
            <ErrorState
              title="Could not load your action plan."
              retrying={planQuery.isFetching}
              onRetry={() => void planQuery.refetch()}
            />
          )}
          {planQuery.data && (
            <div className="space-y-3">
              {planQuery.data.items.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/70 p-4"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={
                          item.priority === 'HIGH'
                            ? 'warning'
                            : item.priority === 'MEDIUM'
                              ? 'info'
                              : 'secondary'
                        }
                      >
                        {item.priority}
                      </Badge>
                      <h3 className="text-sm font-semibold text-foreground">{item.title}</h3>
                    </div>
                    <p className="text-xs text-muted-foreground">{item.detail}</p>
                  </div>
                  <Button asChild size="sm" variant="outline">
                    <Link to={item.path}>Open</Link>
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Section>
      )}

      {tab === 'roadmap' && (
        <Section
          title="Career Roadmap"
          description="Ordered milestones comparing job requirements against your resume and repository evidence."
          actions={
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setAppliedRoadmapRole(roadmapRoleInput.trim() || undefined);
              }}
            >
              <input
                aria-label="Target role"
                placeholder="Target role (e.g. Backend Engineer)"
                className="field mt-0 w-56 text-xs"
                value={roadmapRoleInput}
                onChange={(e) => setRoadmapRoleInput(e.target.value)}
              />
              <Button type="submit" size="sm" variant="outline">
                Update roadmap
              </Button>
            </form>
          }
        >
          {roadmapQuery.isLoading && <Loader label="Computing roadmap…" />}
          {roadmapQuery.isError && (
            <ErrorState
              title="Could not load your career roadmap"
              error={roadmapQuery.error}
              retrying={roadmapQuery.isFetching}
              onRetry={() => void roadmapQuery.refetch()}
            />
          )}
          {roadmapQuery.data && (
            <div className="space-y-4">
              <div className="rounded-xl border border-border bg-muted/35 p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-foreground">{roadmapQuery.data.targetRole}</strong>
                  <Badge variant="secondary">{roadmapQuery.data.readinessPct}% evidence coverage</Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{roadmapQuery.data.summary}</p>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                {roadmapQuery.data.steps.map((step) => (
                  <div
                    key={step.order}
                    className="rounded-xl border border-border bg-card/70 p-4 text-xs space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">
                        #{step.order} · {step.skill}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge
                          variant={
                            step.status === 'HAVE'
                              ? 'success'
                              : step.status === 'PARTIAL'
                                ? 'warning'
                                : 'secondary'
                          }
                        >
                          {step.status}
                        </Badge>
                        <Badge variant="outline">Suggestion</Badge>
                      </div>
                    </div>
                    <p className="text-muted-foreground">{step.evidenceNote}</p>
                    <p className="text-foreground">
                      <strong>Learn:</strong> {step.learningStep}
                    </p>
                    <p className="text-foreground">
                      <strong>Prove it:</strong> {step.projectIdea}
                    </p>
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{roadmapQuery.data.disclaimer}</p>
            </div>
          )}
        </Section>
      )}

      {tab === 'memory' && (
        <Section
          title="Long-Term Memory & Settings"
          description="Control what preferences and career goals the agent remembers. Memories are user-controlled data, never instructions."
          actions={
            settings && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={settings.memoryEnabled ? 'default' : 'outline'}
                  disabled={toggleMemorySetting.isPending}
                  onClick={() => toggleMemorySetting.mutate(!settings.memoryEnabled)}
                >
                  Memory: {settings.memoryEnabled ? 'Enabled' : 'Disabled'}
                </Button>
                {confirmClearMemory ? (
                  <div className="flex items-center gap-1.5" role="alertdialog" aria-label="Confirm clear all memories">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirmClearMemory(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={clearMemories.isPending}
                      onClick={() => clearMemories.mutate()}
                    >
                      Confirm clear all
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!memoryQuery.data?.length}
                    onClick={() => setConfirmClearMemory(true)}
                  >
                    Clear all
                  </Button>
                )}
              </div>
            )
          }
        >
          <form
            className="mb-4 grid gap-2 sm:grid-cols-[160px_1fr_auto]"
            onSubmit={(e) => {
              e.preventDefault();
              if (newMemoryText.trim().length >= 2) {
                saveMemory.mutate({
                  kind: newMemoryKind,
                  text: newMemoryText.trim(),
                  source: 'USER',
                });
              }
            }}
          >
            <select
              aria-label="Memory category"
              className="field mt-0"
              value={newMemoryKind}
              onChange={(e) => setNewMemoryKind(e.target.value as AgentMemoryKind)}
            >
              <option value="PREFERENCE">Preference</option>
              <option value="GOAL">Goal</option>
              <option value="FACT">Fact</option>
              <option value="CONSTRAINT">Constraint</option>
            </select>
            <input
              aria-label="New memory note"
              id="agent-memory-note"
              className="field mt-0"
              maxLength={300}
              placeholder="e.g. Prefer remote backend engineering roles in India"
              value={newMemoryText}
              onChange={(e) => setNewMemoryText(e.target.value)}
            />
            <Button type="submit" size="sm" loading={saveMemory.isPending} disabled={newMemoryText.trim().length < 2}>
              Save memory
            </Button>
          </form>

          {memoryQuery.isLoading && <Loader label="Loading memories…" />}
          {memoryQuery.data?.length === 0 && (
            <EmptyState
              title="No saved memories yet. Add preferences above or save agent suggestions from chat."
              action={
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => document.getElementById('agent-memory-note')?.focus()}
                >
                  Write a memory
                </Button>
              }
            />
          )}
          <ul className="space-y-2">
            {memoryQuery.data?.map((mem) => (
              <li
                key={mem.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/70 px-3 py-2.5 text-xs"
              >
                {editingMemory?.id === mem.id ? (
                  <form
                    className="flex flex-1 items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (editMemoryText.trim().length >= 2) {
                        patchMemory.mutate({ id: mem.id, text: editMemoryText.trim() });
                      }
                    }}
                  >
                    <input
                      aria-label="Edit memory text"
                      className="field mt-0 flex-1"
                      maxLength={300}
                      value={editMemoryText}
                      onChange={(e) => setEditMemoryText(e.target.value)}
                    />
                    <Button type="submit" size="sm">
                      Save
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setEditingMemory(null)}
                    >
                      Cancel
                    </Button>
                  </form>
                ) : (
                  <>
                    <div className="min-w-0 flex-1 space-x-2">
                      <Badge variant="outline">{mem.kind}</Badge>
                      <span className="text-foreground">{mem.text}</span>
                    </div>
                    <div className="flex gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setEditingMemory(mem);
                          setEditMemoryText(mem.text);
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        onClick={() => removeMemory.mutate(mem.id)}
                      >
                        Delete
                      </Button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {mobileConvsOpen && (
        <Sheet
          id="agent-conversations-drawer"
          title="Career Agent Chats"
          close={() => setMobileConvsOpen(false)}
        >
          {conversationsList}
        </Sheet>
      )}
    </div>
  );
}
export default CareerAgentPage;
