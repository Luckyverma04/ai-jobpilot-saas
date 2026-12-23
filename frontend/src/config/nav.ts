import type { LucideIcon } from 'lucide-react';
import {
  BarChart3,
  BookOpen,
  Bot,
  Briefcase,
  BriefcaseBusiness,
  Building2,
  CalendarCheck2,
  Code2,
  FileText,
  FolderGit2,
  GraduationCap,
  HelpCircle,
  History,
  Inbox,
  LayoutDashboard,
  MessageSquare,
  Network,
  Send,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Target,
  UserRound,
  WalletCards,
} from 'lucide-react';

export interface NavEntry {
  to: string;
  label: string;
  icon: LucideIcon;
  keywords: string[];
  adminOnly?: boolean;
  featureFlag?: 'codingEnabled' | 'ragEnabled' | 'autoApplyEnabled' | 'setupWizardOpen';
  end?: boolean;
}

export interface NavGroup {
  id: string;
  label: string;
  collapsible?: boolean;
  requiresInterviewPrep?: boolean;
  items: NavEntry[];
}

export interface FeatureFlagsLike {
  prepEnabled?: boolean;
  codingEnabled?: boolean;
  ragEnabled?: boolean;
  autoApplyEnabled?: boolean;
  /** False once the setup wizard is completed or skipped. */
  setupWizardOpen?: boolean;
}

export const NAV_GROUPS: NavGroup[] = [
  {
    id: 'overview',
    label: 'Overview',
    items: [
      {
        to: '/dashboard',
        label: 'Dashboard',
        icon: LayoutDashboard,
        keywords: ['home', 'analytics', 'kpis', 'metrics', 'activity', 'summary'],
      },
      {
        to: '/welcome',
        label: 'Setup Wizard',
        icon: Sparkles,
        featureFlag: 'setupWizardOpen',
        keywords: ['welcome', 'onboarding', 'setup', 'wizard', 'getting started'],
      },
      {
        to: '/agent',
        label: 'Career Agent',
        icon: Sparkles,
        keywords: ['agent', 'career agent', 'assistant', 'roadmap', 'plan', 'memory', 'chat'],
      },
    ],
  },
  {
    id: 'find-jobs',
    label: 'Find Jobs',
    items: [
      {
        to: '/jobs',
        label: 'Job Discovery',
        icon: Briefcase,
        keywords: ['jobs', 'boards', 'search', 'india', 'sync', 'catalog', 'sources'],
      },
      {
        to: '/matches',
        label: 'Job Matches',
        icon: Target,
        keywords: ['matches', 'skill gap', 'recommendations', 'score', 'career coach'],
      },
    ],
  },
  {
    id: 'apply',
    label: 'Apply',
    items: [
      {
        to: '/applications',
        label: 'Applications',
        icon: Send,
        keywords: ['applications', 'cover letter', 'draft', 'tailored', 'status'],
      },
      {
        to: '/automation',
        label: 'Automation',
        icon: Bot,
        featureFlag: 'autoApplyEnabled',
        keywords: ['automation', 'auto-apply', 'agent', 'redis', 'workers', 'queues', 'mode'],
      },
    ],
  },
  {
    id: 'interview',
    label: 'Interview Copilot',
    collapsible: true,
    requiresInterviewPrep: true,
    items: [
      {
        to: '/interview',
        label: 'Overview',
        icon: GraduationCap,
        keywords: ['interview prep', 'studio', 'profiles', 'resume intelligence'],
        end: true,
      },
      {
        to: '/interview/jobs',
        label: 'Job Prep & Skill Gaps',
        icon: BriefcaseBusiness,
        keywords: ['job prep', 'skill gaps', 'manual jd', 'target job'],
      },
      {
        to: '/interview/questions',
        label: 'Question Bank',
        icon: HelpCircle,
        keywords: ['questions', 'technical', 'behavioral', 'hr', 'bookmarks'],
      },
      {
        to: '/interview/projects',
        label: 'Project Deep-Dive',
        icon: FolderGit2,
        keywords: ['projects', 'architecture', 'pitch', 'walkthrough'],
      },
      {
        to: '/interview/coding',
        label: 'Coding',
        icon: Code2,
        keywords: ['coding', 'dsa', 'sql', 'algorithms', 'practice'],
        featureFlag: 'codingEnabled',
      },
      {
        to: '/interview/system-design',
        label: 'System Design',
        icon: Network,
        keywords: ['system design', 'scalability', 'architecture', 'cache'],
        featureFlag: 'codingEnabled',
      },
      {
        to: '/interview/companies',
        label: 'Companies',
        icon: Building2,
        keywords: ['companies', 'rounds', 'razorpay', 'google', 'amazon'],
      },
      {
        to: '/interview/library',
        label: 'Knowledge Library',
        icon: BookOpen,
        keywords: ['library', 'rag', 'notes', 'documents', 'pdf', 'citations'],
        featureFlag: 'ragEnabled',
      },
      {
        to: '/interview/mock',
        label: 'Mock Interview',
        icon: MessageSquare,
        keywords: ['mock', 'voice', 'rubric', 'feedback', 'turn'],
      },
      {
        to: '/interview/roadmap',
        label: 'Study Roadmap',
        icon: CalendarCheck2,
        keywords: ['roadmap', 'study plan', 'schedule', 'reminders', 'tasks'],
      },
      {
        to: '/interview/analytics',
        label: 'Readiness Analytics',
        icon: BarChart3,
        keywords: ['readiness', 'progress', 'weak topics', 'analytics', 'score'],
      },
      {
        to: '/interview/history',
        label: 'History',
        icon: History,
        keywords: ['history', 'past sessions', 'attempts', 'transcripts'],
      },
    ],
  },
  {
    id: 'my-data',
    label: 'My Data',
    items: [
      {
        to: '/resumes',
        label: 'Resumes',
        icon: FileText,
        keywords: ['resumes', 'cv', 'pdf', 'docx', 'upload', 'parse'],
      },
      {
        to: '/profile',
        label: 'Profile',
        icon: UserRound,
        keywords: ['profile', 'skills', 'education', 'experience', 'links'],
      },
      {
        to: '/preferences',
        label: 'Preferences',
        icon: SlidersHorizontal,
        keywords: ['preferences', 'job titles', 'salary', 'location', 'schedule'],
      },
    ],
  },
  {
    id: 'account',
    label: 'Account',
    items: [
      {
        to: '/billing',
        label: 'Billing & Credits',
        icon: WalletCards,
        keywords: ['billing', 'credits', 'usage', 'plan', 'pro', 'scale', 'quota'],
      },
      {
        to: '/settings',
        label: 'Settings',
        icon: Settings,
        keywords: ['settings', 'password', 'verification', 'delete account', 'theme'],
      },
      {
        to: '/admin',
        label: 'Admin',
        icon: ShieldCheck,
        keywords: ['admin', 'ai control center', 'gemini', 'footprint', 'users', 'sources'],
        adminOnly: true,
        end: true,
      },
      {
        to: '/admin/ingestion',
        label: 'Job Ingestion',
        icon: Inbox,
        keywords: ['job scraping', 'ingestion', 'gmail', 'job alerts', 'companies', 'digest'],
        adminOnly: true,
      },
    ],
  },
];

export function getVisibleNavGroups(
  isAdmin: boolean,
  interviewFeatures?: FeatureFlagsLike,
): NavGroup[] {
  return NAV_GROUPS.filter((group) => {
    if (
      group.requiresInterviewPrep &&
      interviewFeatures &&
      interviewFeatures.prepEnabled === false
    ) {
      return false;
    }
    return true;
  })
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (item.adminOnly && !isAdmin) return false;
        if (
          item.featureFlag &&
          interviewFeatures &&
          interviewFeatures[item.featureFlag] === false
        ) {
          return false;
        }
        return true;
      }),
    }))
    .filter((group) => group.items.length > 0);
}

export function getSearchablePages(
  isAdmin: boolean,
  interviewFeatures?: FeatureFlagsLike,
): Array<NavEntry & { groupLabel: string }> {
  const groups = getVisibleNavGroups(isAdmin, interviewFeatures);
  const out: Array<NavEntry & { groupLabel: string }> = [];
  for (const g of groups) {
    for (const item of g.items) {
      out.push({
        ...item,
        groupLabel: g.label,
        label: g.id === 'interview' && item.to === '/interview' ? 'Interview Overview' : item.label,
      });
    }
  }
  return out;
}
