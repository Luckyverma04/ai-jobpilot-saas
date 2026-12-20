import { ToolDrawer } from '@/components/ToolDrawer';
import { InterviewSubNav } from '../interview/InterviewSubNav';
import { Brand } from '@/components/Brand';
import { LogoutButton } from '../WorkspaceTools';
import { Moon, Sun, Gauge } from 'lucide-react';
import { Sheet } from '../ResultTools';
import { UsageMeter, useUsageMeter } from '@/components/UsageMeter';
import { ActivityTracker } from '@/components/Workspace';
import { useNavigate, useLocation } from 'react-router-dom';
import { Spinner } from '@/components/ui/Loader';
import { NotificationBell } from './NotificationBell';
import {
  Target,
  WalletCards,
  PanelLeftOpen,
  PanelLeftClose,
  UserRound,
  ShieldCheck,
  GraduationCap,
  ChevronRight,
} from 'lucide-react';
import {
  SlidersHorizontal,
  Bot,
  Briefcase,
  FileText,
  LayoutDashboard,
  Menu,
  Send,
  Settings,
  LogOut,
  X,
} from 'lucide-react';
import { logout, useSession } from '@/api/client';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useHealthQuery } from '@/hooks/useHealthQuery';
import { cn } from '@/utils/cn';

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  phaseBadge?: string;
}

import { Workflow } from './Workflow';
import { useInterviewFeatures } from '@/components/interview/useInterview';
const commonItems: NavItem[] = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/preferences', label: 'Job preferences', icon: SlidersHorizontal },
  { to: '/jobs', label: 'Job Discovery', icon: Briefcase },
  { to: '/matches', label: 'Job Matches', icon: Target },
  { to: '/resumes', label: 'Resumes', icon: FileText },
  { to: '/applications', label: 'Applications', icon: Send },
  { to: '/automation', label: 'Auto-Apply Agent', icon: Bot },
  { to: '/profile', label: 'Profile', icon: UserRound },
  { to: '/billing', label: 'Billing & credits', icon: WalletCards },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function AppShell({ children }: { children: ReactNode }) {
  const user = useSession();
  return <AccountShell key={user?.id ?? 'guest'}>{children}</AccountShell>;
}
function UsagePill({ expanded, show }: { expanded: boolean; show: () => void }) {
  const { data } = useUsageMeter();
  return (
    <button
      type="button"
      className="usage-pill"
      aria-label="Plan and usage"
      aria-haspopup="dialog"
      onClick={show}
    >
      <Gauge size={18} />
      {expanded && (
        <>
          {data?.planCode ?? 'Plan'} · Usage <ChevronRight size={14} />
        </>
      )}
    </button>
  );
}
function AccountShell({ children }: { children: ReactNode }) {
  const user = useSession();
  const { data: interviewFeatures } = useInterviewFeatures();
  const location = useLocation();
  const onAutomation = location.pathname === '/automation';
  const [usage, setUsage] = useState(false);
  const themeKey = 'jobpilot:theme:' + user?.id;
  const [dark, setDark] = useState(() => {
    try {
      return !!user && localStorage.getItem(themeKey) === 'dark';
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setDark(!dark);
    try {
      if (user) localStorage.setItem(themeKey, dark ? 'light' : 'dark');
    } catch {
      /* restricted storage */
    }
  };
  const onInterview = location.pathname.startsWith('/interview');

  const baseItems = interviewFeatures?.prepEnabled
    ? [
        ...commonItems.slice(0, 6),
        {
          to: '/interview',
          label: 'Interview Prep',
          icon: GraduationCap,
        } as NavItem,
        ...commonItems.slice(6),
      ]
    : commonItems;
  const navItems =
    user?.isAdmin === true
      ? [...baseItems, { to: '/admin', label: 'Admin', icon: ShieldCheck } as NavItem]
      : baseItems;
  const navigate = useNavigate();
  const signout = useMutation({
    mutationFn: logout,
    onSuccess: () => navigate('/login', { replace: true }),
  });
  const [pinned, setPinned] = useState(false),
    [hover, setHover] = useState(false);
  const expanded = pinned || hover;
  const [studio, setStudio] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    setMobileNavOpen(false);
    setPinned(false);
    setHover(false);
  }, [user?.id]);
  const { data: health, isLoading, isError } = useHealthQuery();

  const statusBadge = isLoading ? (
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

  return (
    <div
      data-theme={onAutomation ? undefined : dark ? 'dark' : 'light'}
      data-screen={onAutomation ? undefined : location.pathname.split('/').slice(1, 3).join('-')}
      className={'flex min-h-screen bg-background ' + (onAutomation ? '' : 'pilot-workspace')}
    >
      {/* Desktop Sidebar */}
      {!onAutomation && <ActivityTracker />}
      <div className="sticky top-0 z-30 hidden h-dvh w-16 shrink-0 lg:block">
        <aside
          className={cn(
            'absolute inset-y-0 left-0 flex flex-col overflow-hidden border-r motion-safe:transition-[width] motion-safe:duration-200',
            onAutomation ? 'bg-white' : 'border-indigo-200/70 bg-slate-50/90 backdrop-blur-md',
            expanded ? 'w-60 shadow-xl shadow-indigo-950/10' : 'w-16',
          )}
          onPointerEnter={(e) => {
            if (e.pointerType === 'mouse') setHover(true);
          }}
          onPointerLeave={() => {
            setHover(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setPinned(false);
              setHover(false);
            }
          }}
        >
          <div className="flex h-16 shrink-0 items-center pl-3.5" title="AI JobPilot">
            <Brand compact={!expanded} />
          </div>
          <button
            type="button"
            className="ml-3 mb-2 grid size-10 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-indigo-50 hover:text-indigo-800"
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
          <nav
            className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3"
            aria-label="Main navigation"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              if (item.to === '/interview')
                return (
                  <button
                    key={item.to}
                    type="button"
                    aria-label="Interview Prep"
                    aria-haspopup="dialog"
                    aria-expanded={studio}
                    className={cn(
                      'flex w-full items-center gap-3 rounded-lg pl-3.5 py-2.5 text-sm font-medium',
                      onInterview
                        ? 'bg-indigo-50 text-indigo-700'
                        : 'text-slate-600 hover:bg-slate-100',
                    )}
                    onClick={() => {
                      setMobileNavOpen(false);
                      setStudio(true);
                    }}
                  >
                    <Icon size={20} className="shrink-0" />
                    {expanded && <span>Interview Prep</span>}
                  </button>
                );
              return (
                <NavLink
                  key={item.to}
                  to={item.to}

                  aria-label={item.label}
                  end={item.to === '/'}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center rounded-lg px-2 py-2.5 text-sm font-medium transition-all',
                      'whitespace-nowrap pl-3.5',
                      isActive
                        ? 'bg-gradient-to-r from-indigo-50 to-violet-50/70 text-indigo-700 font-semibold ring-1 ring-indigo-200/80'
                        : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900',
                    )
                  }
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="h-5 w-5 shrink-0" />
                    {expanded && item.label}
                  </span>
                  {item.phaseBadge ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      {item.phaseBadge}
                    </span>
                  ) : null}
                </NavLink>
              );
            })}
          </nav>

          {!onAutomation ? (
            <footer className="rail-footer">
              <UsagePill expanded={expanded} show={() => setUsage(true)} />
              <div>
                {expanded && <span title={user?.email}>{user?.email}</span>}
                <LogoutButton icon />
              </div>
            </footer>
          ) : (
            expanded && (
              <>
                <UsageMeter compact />
                <div className="truncate border-t p-4 text-xs text-slate-600" title={user?.email}>
                  {user?.email}
                </div>
              </>
            )
          )}
        </aside>
      </div>

      {/* Mobile Drawer */}
      {mobileNavOpen ? (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-foreground/20 backdrop-blur-sm"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 flex w-64 flex-col border-r bg-card">
            <div className="flex h-16 items-center justify-between border-b px-4">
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
            <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto p-4">
              {navItems.map((item) => {
                const Icon = item.icon;
                if (item.to === '/interview')
                  return (
                    <button
                      key={item.to}
                      type="button"
                      aria-label="Interview Prep"
                      aria-haspopup="dialog"
                      aria-expanded={studio}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-lg pl-3.5 py-2.5 text-sm font-medium',
                        onInterview
                          ? 'bg-indigo-50 text-indigo-700'
                          : 'text-slate-600 hover:bg-slate-100',
                      )}
                      onClick={() => {
                        setMobileNavOpen(false);
                        setStudio(true);
                      }}
                    >
                      <Icon size={20} className="shrink-0" />
                      <span>Interview Prep</span>
                    </button>
                  );
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}

                    aria-label={item.label}
                    end={item.to === '/'}
                    onClick={() => setMobileNavOpen(false)}
                    className={({ isActive }) =>
                      cn(
                        'flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium',
                        isActive
                          ? 'bg-primary/10 text-primary'
                          : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                      )
                    }
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="h-4 w-4" />
                      {item.label}
                    </span>
                    {item.phaseBadge ? (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">
                        {item.phaseBadge}
                      </span>
                    ) : null}
                  </NavLink>
                );
              })}
            </nav>
            {onAutomation ? (
              <UsageMeter compact />
            ) : (
              <footer className="rail-footer">
                <UsagePill expanded show={() => setUsage(true)} />
                <div>
                  <span title={user?.email}>{user?.email}</span>
                  <LogoutButton icon />
                </div>
              </footer>
            )}
          </aside>
        </div>
      ) : null}

      {studio && interviewFeatures?.prepEnabled && (
        <InterviewSubNav sidebarClose={() => setStudio(false)} />
      )}
      {!onAutomation && usage && (
        <Sheet title="Plan and usage" close={() => setUsage(false)}>
          <UsageMeter />
        </Sheet>
      )}
      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header
          className={cn(
            'flex h-16 items-center justify-between border-b px-4 sm:px-6',
            onAutomation
              ? 'bg-card'
              : 'sticky top-0 z-20 border-indigo-200/60 bg-white/85 backdrop-blur-md transition-colors duration-200',
          )}
        >
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              size="icon"
              className="lg:hidden"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </Button>
            <div>
              <h1 className="max-w-[30vw] truncate text-sm font-semibold sm:text-base">
                {user?.fullName || user?.email}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-1 sm:gap-3">
            <span className="hidden sm:block">{statusBadge}</span>
            <NotificationBell />
            {!onAutomation ? (
              <Button
                variant="outline"
                size="icon"
                aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
                onClick={toggle}
              >
                {dark ? <Sun size={17} /> : <Moon size={17} />}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                loading={signout.isPending}
                onClick={() => signout.mutate()}
              >
                {!signout.isPending && <LogOut size={15} />}
                {signout.isError ? 'Retry logout' : 'Logout'}
              </Button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6">
          {user &&
            !onInterview &&
            (onAutomation ? (
              <Workflow id={user.id} />
            ) : (
              <ToolDrawer title="Job search progress" label={<>Job search progress</>}>
                <Workflow id={user.id} />
              </ToolDrawer>
            ))}
          {children}
        </main>
      </div>
    </div>
  );
}
