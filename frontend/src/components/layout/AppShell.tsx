import { useModal } from './useModal';
import { useMemo } from 'react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { OnboardingSchema } from '@jobpilot/shared';
import {
  ChevronDown,
  ChevronRight,
  Gauge,
  ListChecks,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  UserRound,
  X,
} from 'lucide-react';
import { authorized, logout, useSession } from '@/api/client';
import { Brand } from '@/components/Brand';
import { LegalLinks } from '@/components/LegalLinks';
import { TermsBanner } from '@/components/privacy/TermsBanner';
import { Sheet } from '@/components/ResultTools';
import { UsageMeter, useUsageMeter } from '@/components/UsageMeter';
import { ActivityTracker } from '@/components/Workspace';
import { useInterviewFeatures } from '@/components/interview/useInterview';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import { CommandSearch } from '@/components/layout/CommandSearch';
import { NotificationBell } from '@/components/layout/NotificationBell';
import { PageBackground, backgroundForPath } from '@/components/layout/PageBackground';
import { Workflow } from '@/components/layout/Workflow';
import { ThemeToggle } from '@/components/theme/ThemeToggle';
import { WorkflowActionContext } from '@/components/ui/PagePrimitives';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/Loader';
import {
  getVisibleNavGroups,
  NAV_GROUPS,
  interviewSectionOf,
  INTERVIEW_SECTIONS,
  type FeatureFlagsLike,
  type NavEntry,
} from '@/config/nav';
import { useHealthQuery } from '@/hooks/useHealthQuery';
import { cn } from '@/utils/cn';

export function AppShell({ children }: { children: ReactNode }) {
  const user = useSession();
  return <AccountShell key={user?.id ?? 'guest'}>{children}</AccountShell>;
}

function UsagePill({ show }: { show: () => void }) {
  const { data } = useUsageMeter();
  const trialText =
    data?.trialCredits && data.trialCredits.remaining > 0
      ? ` · ${data.trialCredits.remaining} trial credits · expires in ${data.trialCredits.daysLeft} ${data.trialCredits.daysLeft === 1 ? 'day' : 'days'}`
      : '';
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label="Plan and usage"
      aria-haspopup="dialog"
      title={trialText ? `${data?.aiCreditsRemaining ?? 0} credits${trialText}` : undefined}
      onClick={show}
      className="h-9 gap-1.5 px-2.5 sm:px-3"
    >
      <Gauge className="h-4 w-4 text-primary" aria-hidden="true" />
      <span className="hidden text-xs font-medium sm:inline">
        {data ? `${data.planCode} · ${data.aiCreditsRemaining} cr` : 'Plan & Usage'}
      </span>
      {trialText && (
        <span className="hidden rounded-full bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary xl:inline">
          {data!.trialCredits!.remaining} trial credits · expires in {data!.trialCredits!.daysLeft}{' '}
          {data!.trialCredits!.daysLeft === 1 ? 'day' : 'days'}
        </span>
      )}
    </Button>
  );
}

function UserMenu({
  fullName,
  email,
  onNavigate,
  onLogout,
  loggingOut,
}: {
  fullName?: string | null;
  email?: string | null;
  onNavigate: (to: string) => void;
  onLogout: () => void;
  loggingOut: boolean;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="relative">
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label="Account menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="h-9 gap-1.5 px-2.5"
      >
        <UserRound className="h-4 w-4 text-primary" aria-hidden="true" />
        <span className="hidden max-w-[10rem] truncate text-xs font-medium md:inline">
          {fullName || email || 'Account'}
        </span>
        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
      </Button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden="true" />
          <div
            role="menu"
            aria-label="User menu"
            className="absolute right-0 z-50 mt-2 w-60 rounded-xl border border-border bg-card/95 p-2 text-card-foreground shadow-lg"
          >
            <div className="border-b border-border px-2.5 pb-2 pt-1">
              <p className="truncate text-sm font-semibold text-foreground">
                {fullName || 'Member'}
              </p>
              {email && <p className="truncate text-xs text-muted-foreground">{email}</p>}
            </div>
            <div className="mt-1.5 space-y-0.5">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onNavigate('/profile');
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground"
              >
                <UserRound className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                Profile
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onNavigate('/settings');
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground"
              >
                <Settings className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                Settings
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={loggingOut}
                onClick={() => {
                  setOpen(false);
                  onLogout();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-destructive hover:bg-destructive/10"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                {loggingOut ? 'Logging out…' : 'Logout'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function SidebarNav({
  expanded,
  groups,
  onInterview,
  interviewOpen,
  toggleInterview,
  collapse,
  onLinkClick,
}: {
  expanded: boolean;
  groups: ReturnType<typeof getVisibleNavGroups>;
  onInterview: boolean;
  interviewOpen: boolean;
  toggleInterview: () => void;
  collapse: () => void;
  onLinkClick?: () => void;
}) {
  // The sidebar and the mobile drawer both render this, so heading ids need their own prefix.
  const sectionIdPrefix = useId();
  const subLink = (item: NavEntry) => {
    const Icon = item.icon;
    return (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.end}
        aria-label={item.label}
        onClick={onLinkClick}
        className={({ isActive }) =>
          cn(
            'flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
            isActive
              ? 'bg-primary/15 text-primary font-semibold'
              : 'text-muted-foreground hover:bg-accent hover:text-foreground',
          )
        }
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="truncate">{item.label}</span>
      </NavLink>
    );
  };
  return (
    <nav
      className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 pb-4"
      aria-label="Main navigation"
    >
      {groups.map((group) => {
        if (group.collapsible) {
          const PrimaryIcon = group.items[0]?.icon;
          return (
            <div key={group.id} className="space-y-1">
              {expanded && (
                <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {group.label}
                </p>
              )}
              <div className="flex items-center">
                <button
                  type="button"
                  aria-label="Interview Prep"
                  aria-haspopup="dialog"
                  onClick={toggleInterview}
                  className={cn(
                    'flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                    onInterview
                      ? 'bg-primary/15 text-primary'
                      : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                >
                  <span className="flex items-center gap-2.5">
                    {PrimaryIcon && <PrimaryIcon className="h-5 w-5 shrink-0" aria-hidden="true" />}
                    {expanded && <span className="truncate">Interview Prep</span>}
                  </span>
                </button>
                {expanded && (
                  <button
                    type="button"
                    aria-label="Toggle interview links"
                    aria-expanded={interviewOpen}
                    onClick={collapse}
                    className="grid size-10 shrink-0 place-items-center"
                  >
                    {interviewOpen ? (
                      <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                  </button>
                )}
              </div>
              {expanded && interviewOpen && (
                <div className="ml-3 space-y-0.5 border-l border-border pl-2">
                  {INTERVIEW_SECTIONS.map((section) => {
                    const items = group.items.filter((item) => item.section === section.id);
                    if (!items.length) return null;
                    const headingId = sectionIdPrefix + section.id;
                    return (
                      <div
                        key={section.id}
                        role="group"
                        aria-labelledby={headingId}
                        className="space-y-0.5"
                      >
                        <p
                          id={headingId}
                          className="px-2.5 pt-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
                        >
                          {section.label}
                        </p>
                        {items.map(subLink)}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        }

        return (
          <div key={group.id} className="space-y-1">
            {expanded && (
              <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {group.label}
              </p>
            )}
            {group.items.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  aria-label={item.label}
                  onClick={onLinkClick}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                      isActive
                        ? 'bg-primary/15 text-primary font-semibold'
                        : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                    )
                  }
                >
                  <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                  {expanded && <span className="truncate">{item.label}</span>}
                </NavLink>
              );
            })}
          </div>
        );
      })}
    </nav>
  );
}

function AccountShell({ children }: { children: ReactNode }) {
  const user = useSession();
  const { data: interviewFeatures } = useInterviewFeatures();
  const location = useLocation();
  const navigate = useNavigate();
  const onInterview = location.pathname.startsWith('/interview');
  const bgVariant = backgroundForPath(location.pathname);

  const [usageOpen, setUsageOpen] = useState(false);
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [hover, setHover] = useState(false);
  useEffect(() => {
    if (user && location.pathname.startsWith('/interview')) {
      try {
        localStorage.setItem('jobpilot:prep-visited:' + user.id, '1');
      } catch {
        /* Optional progress */
      }
    }
  }, [user, location.pathname]);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const mobile = useModal(mobileNavOpen);
  const [manual, setManual] = useState<boolean>();
  const interviewOpen = manual ?? onInterview;

  useEffect(() => {
    setMobileNavOpen(false);
    setStudioOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    setMobileNavOpen(false);
    setStudioOpen(false);
    setPinned(false);
    setHover(false);
  }, [user?.id]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileNavOpen]);

  const expanded = pinned || hover;

  const { data: onboarding } = useQuery({
    queryKey: ['onboarding', user?.id],
    enabled: Boolean(user?.id),
    retry: false,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) =>
      OnboardingSchema.parse(await authorized('/onboarding', 'GET', undefined, signal)),
  });
  const wizard = onboarding?.wizard;

  const featuresForNav: FeatureFlagsLike = {
    setupWizardOpen: Boolean(wizard && !wizard.completedAt && !wizard.skippedAt),
    prepEnabled: interviewFeatures?.prepEnabled,
    codingEnabled: interviewFeatures?.codingEnabled,
    ragEnabled: interviewFeatures?.ragEnabled,
    autoApplyEnabled: interviewFeatures?.autoApplyEnabled === true,
  };

  const navGroups = getVisibleNavGroups(user?.isAdmin === true, featuresForNav);

  const signout = useMutation({
    mutationFn: logout,
    onSuccess: () => navigate('/login', { replace: true }),
  });

  const { data: health, isLoading, isError } = useHealthQuery();

  // Developer health indicator: administrators only.
  const statusBadge = user?.isAdmin !== true ? null : isLoading ? (
    <Badge variant="outline">
      <Spinner />
      Checking API...
    </Badge>
  ) : isError || !health ? (
    <Badge variant="destructive">Health unavailable</Badge>
  ) : health.status === 'ok' ? (
    <Badge variant="success">System Healthy</Badge>
  ) : health.status === 'down' ? (
    <Badge variant="destructive">Database down</Badge>
  ) : (
    <Badge variant="warning">DB Unconfigured</Badge>
  );

  const renderWorkflowTrigger = useMemo(
    () =>
      user && !onInterview
        ? () => (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-haspopup="dialog"
              aria-expanded={workflowOpen}
              onClick={() => setWorkflowOpen(true)}
              className="gap-1.5"
            >
              <ListChecks className="h-4 w-4 text-primary" aria-hidden="true" />
              Job search progress
            </Button>
          )
        : null,
    [user, onInterview, workflowOpen],
  );

  return (
    <div
      data-screen={location.pathname.split('/').slice(1, 3).join('-') || 'dashboard'}
      data-feature={bgVariant}
      className="pilot-workspace relative flex min-h-screen bg-transparent text-foreground"
    >
      <a
        href="#workspace"
        className="sr-only focus:not-sr-only focus:fixed focus:z-50 focus:bg-card focus:p-3"
      >
        Skip to content
      </a>
      <PageBackground variant={bgVariant} />
      <ActivityTracker />

      {/* Desktop Collapsible Sidebar */}
      <div className="sticky top-0 z-30 hidden h-dvh w-16 shrink-0 lg:block">
        <aside
          className={cn(
            'absolute inset-y-0 left-0 flex flex-col overflow-hidden border-r border-border bg-card/85 motion-safe:transition-[width] motion-safe:duration-200',
            expanded ? 'w-64 shadow-xl' : 'w-16',
          )}
          onPointerEnter={(e) => {
            if (e.pointerType === 'mouse') setHover(true);
          }}
          onPointerLeave={() => setHover(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setPinned(false);
              setHover(false);
            }
          }}
        >
          <div className="flex h-16 shrink-0 items-center justify-between border-b border-border/60 pl-3 pr-2">
            <Brand compact={!expanded} />
          </div>
          <div className="px-2 py-2">
            <button
              type="button"
              className="grid size-10 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-expanded={expanded}
              aria-pressed={pinned}
              aria-label={pinned ? 'Collapse sidebar' : 'Expand sidebar'}
              title={pinned ? 'Collapse sidebar' : 'Keep sidebar open'}
              onClick={() => {
                setPinned(!pinned);
                setHover(false);
              }}
            >
              {pinned ? <PanelLeftClose size={19} /> : <PanelLeftOpen size={19} />}
            </button>
          </div>
          <SidebarNav
            expanded={expanded}
            groups={navGroups}
            onInterview={onInterview}
            interviewOpen={interviewOpen}
            collapse={() => setManual(!interviewOpen)}
            toggleInterview={() => {
              if (!expanded) setPinned(true);

              setStudioOpen((prev) => !prev);
            }}
          />
          {expanded && (
            <div className="border-t border-border p-3 text-xs text-muted-foreground">
              <p className="truncate font-medium text-foreground">{user?.fullName || 'Member'}</p>
              <p className="truncate">{user?.email}</p>
            </div>
          )}
        </aside>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <dialog
          ref={mobile}
          onCancel={() => setMobileNavOpen(false)}
          className="mobile-navigation fixed inset-0 z-50 m-0 flex h-dvh w-screen max-w-none max-h-none bg-transparent text-foreground"
          role="dialog"
          aria-modal="true"
          aria-label="Mobile navigation"
        >
          <div
            className="fixed inset-0 bg-background/70"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex w-72 max-w-[85vw] flex-col border-r border-border bg-card/95">
            <div className="flex h-16 items-center justify-between border-b border-border px-4">
              <Brand />
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto pt-3">
              <NavLink to="/help" className="block px-5 py-3 text-sm text-primary">
                Help center
              </NavLink>
              <SidebarNav
                expanded
                groups={navGroups}
                onInterview={onInterview}
                interviewOpen={interviewOpen}
                collapse={() => setManual(!interviewOpen)}
                toggleInterview={() => {
                  setMobileNavOpen(false);
                  setStudioOpen((prev) => !prev);
                }}
                onLinkClick={() => setMobileNavOpen(false)}
              />
            </div>
            <div className="border-t border-border p-3">
              <UsageMeter compact />
            </div>
          </aside>
        </dialog>
      )}

      {usageOpen && (
        <Sheet title="Plan and usage" close={() => setUsageOpen(false)}>
          <UsageMeter />
        </Sheet>
      )}

      {user && workflowOpen && (
        <Sheet title="Job search progress" close={() => setWorkflowOpen(false)}>
          <Workflow id={user.id} />
        </Sheet>
      )}

      {studioOpen && <InterviewSubNav sidebarClose={() => setStudioOpen(false)} />}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-2 border-b border-border bg-card/80 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <Button
              variant="outline"
              size="icon"
              className="lg:hidden"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </Button>
            <CommandSearch isAdmin={user?.isAdmin === true} interviewFeatures={featuresForNav} />
            {statusBadge && <span className="hidden md:inline-flex">{statusBadge}</span>}
          </div>

          <div className="flex items-center gap-2">
            <NavLink to="/help" className="hidden text-sm font-medium text-primary sm:inline">
              Help
            </NavLink>
            <ThemeToggle />
            <UsagePill show={() => setUsageOpen(true)} />
            <NotificationBell />
            <UserMenu
              fullName={user?.fullName}
              email={user?.email}
              onNavigate={(to) => navigate(to)}
              onLogout={() => {
                if (window.confirm('Are you sure you want to log out?')) signout.mutate();
              }}
              loggingOut={signout.isPending}
            />
          </div>
        </header>

        <main
          id="workspace"
          tabIndex={-1}
          className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6"
        >
          <WorkflowActionContext.Provider value={renderWorkflowTrigger}>
            <div className="space-y-6">
              <TermsBanner />
              {onInterview && location.pathname !== '/interview' && (
                <nav aria-label="Breadcrumb" className="text-sm text-muted-foreground">
                  <NavLink to="/interview" className="font-medium hover:underline">
                    Interview
                  </NavLink>{' '}
                  /{' '}
                  {INTERVIEW_SECTIONS.filter(
                    (x) => x.id === interviewSectionOf(location.pathname),
                  ).map((x) => x.label + ' / ')}
                  {
                    // A page hidden by a feature flag still gets its name.
                    [...navGroups, ...NAV_GROUPS]
                      .flatMap((g) => g.items)
                      .find((i) => i.to === location.pathname.split('/').slice(0, 3).join('/'))
                      ?.label
                  }
                </nav>
              )}
              {children}
            </div>
          </WorkflowActionContext.Provider>
        </main>
        <footer className="border-t border-border/60 px-4 py-2 text-muted-foreground sm:px-6">
          <LegalLinks className="mx-auto max-w-7xl" />
        </footer>
      </div>
    </div>
  );
}
