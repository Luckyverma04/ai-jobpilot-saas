import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { InterviewEventType } from '@jobpilot/shared';
import { CalendarClock, CheckCircle2, Clock, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { ApiClientError } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  useCreateInterviewEvent,
  useDeleteInterviewEvent,
  useDueReviews,
  useGradeReview,
  useInterviewEventPlan,
  useInterviewEvents,
  useRevisionSchedule,
} from './useInterview';

const EVENT_TYPES: Array<{ value: InterviewEventType; label: string }> = [
  { value: 'TECHNICAL', label: 'Technical Round' },
  { value: 'SYSTEM_DESIGN', label: 'System Design' },
  { value: 'BEHAVIORAL', label: 'Behavioral / STAR' },
  { value: 'PHONE', label: 'Phone Screen' },
  { value: 'HR', label: 'HR / Culture' },
  { value: 'OTHER', label: 'Other' },
];

export function DueReviewsCard({ enabled }: { enabled: boolean }) {
  const reviews = useDueReviews(enabled);
  const grade = useGradeReview();
  const [practiceDrafts, setPracticeDrafts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);

  if (!enabled) return null;
  const items = reviews.data?.items ?? [];

  return (
    <Card className="border-border">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <RefreshCw className="h-4 w-4 text-primary" />
              Due Spaced Repetition Reviews
            </CardTitle>
            <CardDescription>
              SM-2 queue built automatically from your evaluated answers. Weak topics surface sooner.
            </CardDescription>
          </div>
          <Badge variant="outline">
            {reviews.data?.dueCount ?? 0} due today ({reviews.data?.totalCount ?? 0} total)
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {notice && (
          <p className="rounded-lg border border-primary/25 bg-primary/10 px-3 py-2 text-xs text-foreground">
            {notice}
          </p>
        )}
        {reviews.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading due review queue…</p>
        ) : items.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
            No review cards due right now. Evaluate a mock or question-bank answer to populate your
            spaced repetition schedule.
          </p>
        ) : (
          <ul className="space-y-3">
            {items.map((item) => (
              <li
                key={item.id}
                className="space-y-2 rounded-xl border border-border bg-muted/35 p-3.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="secondary">{item.topic}</Badge>
                    {item.lastScore !== null && (
                      <Badge variant="outline">Last score: {item.lastScore}/100</Badge>
                    )}
                    <Badge variant="outline">Interval: {item.intervalDays}d</Badge>
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    Reps: {item.repetitions} · Lapses: {item.lapses}
                  </span>
                </div>
                <p className="text-sm font-medium text-foreground">{item.promptText}</p>
                {item.expectedConcepts.length > 0 && (
                  <p className="text-[11px] text-muted-foreground">
                    Checkpoints: {item.expectedConcepts.slice(0, 5).join(', ')}
                  </p>
                )}
                <textarea
                  rows={2}
                  aria-label={`Quick recall answer for ${item.topic}`}
                  value={practiceDrafts[item.id] ?? ''}
                  onChange={(e) =>
                    setPracticeDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                  }
                  placeholder="Optional quick recall notes before grading..."
                  className="field text-xs"
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[11px] font-medium text-muted-foreground">
                    Rate recall:
                  </span>
                  {[
                    { label: 'Weak (25)', score: 25 },
                    { label: 'Partial (55)', score: 55 },
                    { label: 'Good (80)', score: 80 },
                    { label: 'Strong (95)', score: 95 },
                  ].map((opt) => (
                    <Button
                      key={opt.label}
                      type="button"
                      size="sm"
                      variant={opt.score >= 80 ? 'default' : 'outline'}
                      disabled={grade.isPending}
                      onClick={async () => {
                        const res = await grade.mutateAsync({
                          reviewId: item.id,
                          payload: {
                            score: opt.score,
                            answer: practiceDrafts[item.id]?.trim() || undefined,
                          },
                        });
                        setNotice(
                          `Scheduled "${item.topic}" for review in ${res.nextDueInDays} day(s).`,
                        );
                      }}
                    >
                      {opt.label}
                    </Button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function InterviewEventsCard({ enabled }: { enabled: boolean }) {
  const eventsQuery = useInterviewEvents(enabled);
  const createEvent = useCreateInterviewEvent();
  const deleteEvent = useDeleteInterviewEvent();

  const [showForm, setShowForm] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [role, setRole] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [type, setType] = useState<InterviewEventType>('TECHNICAL');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);

  const events = eventsQuery.data?.events ?? [];
  const activeEventId = selectedEventId ?? events[0]?.id ?? null;
  const planQuery = useInterviewEventPlan(activeEventId, enabled && Boolean(activeEventId));

  if (!enabled) return null;

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!scheduledAt) {
      setFormError('Select interview date and time.');
      return;
    }
    try {
      const created = await createEvent.mutateAsync({
        companyName: companyName.trim(),
        role: role.trim(),
        scheduledAt: new Date(scheduledAt).toISOString(),
        type,
        notes: notes.trim() || undefined,
      });
      setSelectedEventId(created.id);
      setCompanyName('');
      setRole('');
      setScheduledAt('');
      setNotes('');
      setShowForm(false);
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : 'Could not save interview date.');
    }
  }

  return (
    <Card className="border-border">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <CalendarClock className="h-4 w-4 text-primary" />
              Upcoming Interviews &amp; Countdown Plan
            </CardTitle>
            <CardDescription>
              Schedule interviews or view synced tracker dates to generate day-by-day prep checklists.
            </CardDescription>
          </div>
          <Button
            type="button"
            size="sm"
            variant={showForm ? 'secondary' : 'outline'}
            onClick={() => setShowForm((v) => !v)}
          >
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            {showForm ? 'Close' : 'Add interview'}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {showForm && (
          <form
            onSubmit={handleCreate}
            className="space-y-3 rounded-xl border border-primary/25 bg-primary/5 p-3.5 text-xs"
          >
            {formError && (
              <p role="alert" className="text-destructive">
                {formError}
              </p>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 font-medium text-muted-foreground">
                <span>Company</span>
                <input
                  required
                  type="text"
                  aria-label="Interview company"
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="e.g. Razorpay"
                  className="field"
                />
              </label>
              <label className="space-y-1 font-medium text-muted-foreground">
                <span>Role</span>
                <input
                  required
                  type="text"
                  aria-label="Interview role"
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  placeholder="e.g. Backend Engineer"
                  className="field"
                />
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 font-medium text-muted-foreground">
                <span>Date &amp; time</span>
                <input
                  required
                  type="datetime-local"
                  aria-label="Interview date and time"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                  className="field"
                />
              </label>
              <label className="space-y-1 font-medium text-muted-foreground">
                <span>Round type</span>
                <select
                  aria-label="Interview round type"
                  value={type}
                  onChange={(e) => setType(e.target.value as InterviewEventType)}
                  className="field"
                >
                  {EVENT_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="block space-y-1 font-medium text-muted-foreground">
              <span>Prep notes (optional)</span>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Recruiter focus areas, round format, or questions to ask..."
                className="field"
              />
            </label>
            <Button type="submit" size="sm" disabled={createEvent.isPending}>
              {createEvent.isPending ? 'Saving…' : 'Save Interview & Build Plan'}
            </Button>
          </form>
        )}

        {events.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
            No upcoming interviews added yet. Add a date above or set an interview date on an
            application in the Applications tracker.
          </p>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
            <ul className="space-y-2">
              {events.map((ev) => {
                const selected = ev.id === activeEventId;
                return (
                  <li
                    key={ev.id}
                    className={`rounded-xl border p-3 text-xs transition ${
                      selected
                        ? 'border-primary/40 bg-primary/10'
                        : 'border-border bg-muted/30'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedEventId(ev.id)}
                        className="text-left"
                      >
                        <p className="font-semibold text-foreground">
                          {ev.companyName} · {ev.role}
                        </p>
                        <p className="mt-0.5 text-muted-foreground">
                          {ev.type.replace('_', ' ')} ·{' '}
                          {new Date(ev.scheduledAt).toLocaleDateString()}
                        </p>
                      </button>
                      <div className="flex items-center gap-1.5">
                        <Badge
                          variant={ev.isTomorrowChecklist ? 'warning' : 'outline'}
                        >
                          {ev.daysUntil <= 0
                            ? 'Today'
                            : ev.daysUntil === 1
                              ? 'Tomorrow'
                              : `In ${ev.daysUntil}d`}
                        </Badge>
                        {ev.source === 'EVENT' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={`Delete event ${ev.companyName}`}
                            disabled={deleteEvent.isPending}
                            onClick={() => void deleteEvent.mutateAsync(ev.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="rounded-xl border border-border bg-card p-3.5 text-xs">
              {planQuery.isLoading ? (
                <p className="text-muted-foreground">Generating preparation countdown…</p>
              ) : planQuery.data ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      {planQuery.data.compressedMode
                        ? 'Interview Tomorrow — Final Checklist'
                        : `${planQuery.data.days.length}-Day Countdown Plan`}
                    </span>
                    <Badge variant="outline">{planQuery.data.event.companyName}</Badge>
                  </div>
                  <ul className="space-y-1.5">
                    {planQuery.data.checklist.map((item, idx) => (
                      <li key={idx} className="flex items-start gap-1.5 text-muted-foreground">
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="space-y-2 border-t border-border pt-2.5">
                    {planQuery.data.days.slice(0, 4).map((d) => (
                      <div key={d.dayNumber} className="rounded-lg bg-muted/40 p-2.5">
                        <p className="font-semibold text-foreground">
                          {d.label} ({d.date}) — {d.focus}
                        </p>
                        <ul className="mt-1 space-y-1">
                          {d.tasks.map((t, i) => (
                            <li key={i} className="flex items-center justify-between gap-2 text-muted-foreground">
                              <span>• {t.title}</span>
                              {t.route && (
                                <Link
                                  to={t.route}
                                  className="shrink-0 font-medium text-primary hover:underline"
                                >
                                  Open
                                </Link>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-muted-foreground">Select an upcoming interview to inspect its plan.</p>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function WeeklyRevisionScheduleCard({ enabled }: { enabled: boolean }) {
  const schedule = useRevisionSchedule(enabled);
  if (!enabled) return null;

  const data = schedule.data;

  return (
    <Card className="border-border">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Clock className="h-4 w-4 text-primary" />
              7-Day Personalized Revision Schedule
            </CardTitle>
            <CardDescription>
              Combines due SM-2 review cards, your weakest topics, and scheduled interviews into one weekly calendar.
            </CardDescription>
          </div>
          {data && (
            <div className="flex flex-wrap gap-1.5">
              <Badge variant="outline">{data.dueNowCount} due now</Badge>
              <Badge variant="outline">{data.upcomingEventsCount} upcoming interview(s)</Badge>
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {schedule.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading weekly schedule…</p>
        ) : !data ? (
          <p className="text-xs text-muted-foreground">Schedule unavailable right now.</p>
        ) : (
          <div className="space-y-3">
            {data.weakestTopics.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="font-medium text-muted-foreground">Weak topics targeted:</span>
                {data.weakestTopics.map((t) => (
                  <Badge key={t} variant="secondary">
                    <Sparkles className="mr-1 h-3 w-3" />
                    {t}
                  </Badge>
                ))}
              </div>
            )}
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {data.days.map((day) => (
                <div
                  key={day.date}
                  className="space-y-1.5 rounded-xl border border-border bg-muted/30 p-3 text-xs"
                >
                  <div className="flex items-center justify-between font-semibold text-foreground">
                    <span>{day.date}</span>
                    {day.dueReviewsCount > 0 && (
                      <Badge variant="outline">{day.dueReviewsCount} due</Badge>
                    )}
                  </div>
                  {day.events.map((ev) => (
                    <p key={ev.id} className="font-medium text-primary">
                      Interview: {ev.companyName}
                    </p>
                  ))}
                  <ul className="space-y-1 text-muted-foreground">
                    {day.recommendedActions.length === 0 ? (
                      <li>Light practice or rest</li>
                    ) : (
                      day.recommendedActions.map((act, i) => (
                        <li key={i}>
                          <Link to={act.route} className="hover:text-primary hover:underline">
                            • {act.title}
                          </Link>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
