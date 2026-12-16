import { useLocation } from 'react-router-dom';
import { Spinner } from '@/components/ui/Loader';
import { NotificationBell } from './NotificationBell';
import { Target, WalletCards } from 'lucide-react';
import {
  Activity,
  SlidersHorizontal,
  Bot,
  Briefcase,
  FileText,
  LayoutDashboard,
  Menu,
  Send,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import { logout, useSession } from '@/api/client';
import { useMutation } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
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
const commonItems: NavItem[] = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/preferences', label: 'Job preferences', icon: SlidersHorizontal },
  { to: '/jobs', label: 'Job Discovery', icon: Briefcase },
  { to: '/matches', label: 'Job Matches', icon: Target },
  { to: '/resumes', label: 'Resumes', icon: FileText },
  { to: '/applications', label: 'Applications', icon: Send },
  { to: '/automation', label: 'Auto-Apply Agent', icon: Bot },
  { to: '/profile', label: 'Profile', icon: FileText },
  { to: '/billing', label: 'Billing & credits', icon: WalletCards },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function AppShell({ children }: { children: ReactNode }) {
  const user = useSession();
  const navItems =
    user?.isAdmin === true
      ? [...commonItems, { to: '/admin', label: 'Admin', icon: Settings } as NavItem]
      : commonItems;
  const signout = useMutation({ mutationFn: logout });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const onAutomation = useLocation().pathname === '/automation';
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
    <div className={'flex min-h-screen bg-background ' + (onAutomation ? '' : 'pilot-workspace')}>
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r bg-card lg:flex lg:flex-col">
        <div className="flex h-16 items-center gap-3 border-b bg-gradient-to-r from-indigo-50/70 via-white to-violet-50/50 px-6">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <p className="text-sm font-bold tracking-tight text-slate-900">AI JobPilot</p>
            <p className="text-xs text-indigo-600/80 font-medium">Job search workspace</p>
          </div>
        </div>

        <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto p-4" aria-label="Main navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  cn(
                    'flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-all',
                    isActive
                      ? 'bg-gradient-to-r from-indigo-50 to-violet-50/70 text-indigo-700 font-semibold ring-1 ring-indigo-200/80'
                      : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900',
                  )
                }
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4" />
                  {item.label}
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

        <div className="border-t p-4">
          <div className="rounded-xl border border-indigo-100 bg-gradient-to-br from-indigo-50/70 to-slate-50 p-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-indigo-900">
              <Activity className="h-3.5 w-3.5 text-indigo-600" />
              Your account
            </div>
            <p className="mt-1 break-all text-xs text-slate-600">{user?.email}</p>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen ? (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-foreground/20 backdrop-blur-sm"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 flex w-64 flex-col border-r bg-card">
            <div className="flex h-16 items-center justify-between border-b px-4">
              <span className="font-bold">AI JobPilot</span>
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
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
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
          </aside>
        </div>
      ) : null}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between border-b bg-card px-4 sm:px-6">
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

          <div className="flex items-center gap-3">
            <span className="hidden sm:block">{statusBadge}</span>
            <NotificationBell />
            <Button
              size="sm"
              variant="outline"
              loading={signout.isPending}
              onClick={() => signout.mutate()}
            >
              {signout.isError ? 'Retry logout' : 'Logout'}
            </Button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6">
          {user && <Workflow id={user.id} />}
          {children}
        </main>
      </div>
    </div>
  );
}
