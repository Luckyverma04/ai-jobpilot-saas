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
  const { data: health, isLoading, isError } = useHealthQuery();

  const statusBadge = isLoading ? (
    <Badge variant="outline">Checking API...</Badge>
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
    <div className="flex min-h-screen bg-background">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r bg-card lg:flex lg:flex-col">
        <div className="flex h-16 items-center gap-2.5 border-b px-6">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <p className="text-sm font-bold tracking-tight">AI JobPilot</p>
            <p className="text-xs text-muted-foreground">Job search workspace</p>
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
                    'flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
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
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                    {item.phaseBadge}
                  </span>
                ) : null}
              </NavLink>
            );
          })}
        </nav>

        <div className="border-t p-4">
          <div className="rounded-lg bg-muted/60 p-3">
            <div className="flex items-center gap-2 text-xs font-semibold">
              <Activity className="h-3.5 w-3.5 text-primary" />
              Your account
            </div>
            <p className="mt-1 break-all text-xs text-muted-foreground">{user?.email}</p>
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
              disabled={signout.isPending}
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
