import { useQuery, useQueryClient } from '@tanstack/react-query';
import { authorized, useSession } from '@/api/client';
import { NavLink } from 'react-router-dom';
import {
  BookOpen,
  BriefcaseBusiness,
  FolderGit2,
  HelpCircle,
  LayoutGrid,
  MessageSquare,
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
    { to: '/interview/analytics', label: 'Progress', icon: LayoutGrid, end: false },
    { to: '/interview/history', label: 'History', icon: BookOpen, end: false },
    { to: '/interview', label: 'Overview', icon: LayoutGrid, end: true },
    { to: '/interview/questions', label: 'Questions', icon: HelpCircle, end: false },
    { to: '/interview/projects', label: 'Projects', icon: FolderGit2, end: false },
    { to: '/interview/mock', label: 'Mock Interview', icon: MessageSquare, end: false },
    { to: '/interview/jobs', label: 'Job Prep', icon: BriefcaseBusiness, end: false },
    { to: '/interview/roadmap', label: 'Study plan', icon: LayoutGrid, end: false },
    { to: '/interview/companies', label: 'Companies', icon: BriefcaseBusiness, end: false },
    ...(features?.codingEnabled
      ? [
          { to: '/interview/coding', label: 'Coding', icon: HelpCircle, end: false },
          { to: '/interview/system-design', label: 'System design', icon: FolderGit2, end: false },
        ]
      : []),
    ...(features?.ragEnabled
      ? [{ to: '/interview/library', label: 'Learning Library', icon: BookOpen, end: false }]
      : []),
  ];

  return (
    <nav
      aria-label="Interview Preparation sections"
      className="flex flex-wrap gap-2 rounded-xl border border-indigo-100 bg-white p-1.5 shadow-sm"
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
                'inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors',
                isActive
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
              )
            }
          >
            <Icon className="h-4 w-4" />
            {tab.label}
          </NavLink>
        );
      })}
    </nav>
  );
}
