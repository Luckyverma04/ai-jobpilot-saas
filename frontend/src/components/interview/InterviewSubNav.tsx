import { useQuery, useQueryClient } from '@tanstack/react-query';
import { authorized, useSession } from '@/api/client';
import { NavLink } from 'react-router-dom';
import {
  BarChart3,
  BookOpen,
  BriefcaseBusiness,
  Building2,
  CalendarCheck2,
  Code2,
  FolderGit2,
  GraduationCap,
  HelpCircle,
  History,
  MessageSquare,
  Network,
} from 'lucide-react';
import { cn } from '@/utils/cn';
import { useInterviewFeatures } from './useInterview';

export function InterviewSubNav() {
  const { data: features } = useInterviewFeatures();
  const user = useSession();
  const qc = useQueryClient();
  // A visit checks due tasks once, without a timer or a background worker.
  useQuery({
    queryKey: ['study-reminder', user?.id],
    enabled: !!(user?.emailVerified && features?.prepEnabled),
    retry: false,
    staleTime: 3_600_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const result = await authorized('/interview/roadmap/remind', 'POST', {});
      if (result && typeof result === 'object' && 'sent' in result && result.sent)
        void qc.invalidateQueries({ queryKey: ['notifications', user?.id] });
      return true;
    },
  });
  const tabs = [
    { to: '/interview', label: 'Overview', icon: GraduationCap, end: true },
    { to: '/interview/questions', label: 'Questions', icon: HelpCircle, end: false },
    { to: '/interview/projects', label: 'Projects', icon: FolderGit2, end: false },
    { to: '/interview/mock', label: 'Mock Interview', icon: MessageSquare, end: false },
    { to: '/interview/jobs', label: 'Job Prep', icon: BriefcaseBusiness, end: false },
    { to: '/interview/roadmap', label: 'Study Plan', icon: CalendarCheck2, end: false },
    { to: '/interview/companies', label: 'Companies', icon: Building2, end: false },
    { to: '/interview/analytics', label: 'Progress', icon: BarChart3, end: false },
    { to: '/interview/history', label: 'History', icon: History, end: false },
    ...(features?.codingEnabled
      ? [
          { to: '/interview/coding', label: 'Coding', icon: Code2, end: false },
          { to: '/interview/system-design', label: 'System Design', icon: Network, end: false },
        ]
      : []),
    ...(features?.ragEnabled
      ? [{ to: '/interview/library', label: 'Learning Library', icon: BookOpen, end: false }]
      : []),
  ];

  // Desktop navigation lives inside the expandable "Interview Prep" sidebar group;
  // render a sleek horizontal strip on small viewports only so desktop pages stay clean.
  return (
    <nav
      aria-label="Interview Preparation sections"
      className="flex gap-1.5 overflow-x-auto rounded-xl border border-indigo-100 bg-white/95 p-1.5 shadow-sm lg:hidden"
    >
      {tabs.map((tab) => {
        const Icon = tab.icon;
        return (
          <NavLink
            key={tab.to}
            to={tab.to}
            end={tab.end}
            className={({ isActive }) =>
              cn(
                'inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                isActive
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
              )
            }
          >
            <Icon className="h-3.5 w-3.5" />
            {tab.label}
          </NavLink>
        );
      })}
    </nav>
  );
}
