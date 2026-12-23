import { describe, expect, it } from 'vitest';
import { getSearchablePages, getVisibleNavGroups, type FeatureFlagsLike } from './nav';

const all: FeatureFlagsLike = {
  prepEnabled: true,
  codingEnabled: true,
  ragEnabled: true,
  autoApplyEnabled: true,
  setupWizardOpen: true,
};

const sections = (flags: FeatureFlagsLike) => {
  const interview = getVisibleNavGroups(false, flags).find((g) => g.id === 'interview')!;
  return ['prepare', 'practice', 'progress'].map((s) =>
    interview.items.filter((i) => i.section === s).map((i) => i.to),
  );
};

describe('menu structure', () => {
  it('shows six groups to users and adds Admin for administrators', () => {
    const labels = ['Home', 'Jobs', 'Apply', 'Interview', 'Profile & CV', 'Account'];
    expect(getVisibleNavGroups(false, all).map((g) => g.label)).toEqual(labels);
    const admin = getVisibleNavGroups(true, all);
    expect(admin.map((g) => g.label)).toEqual([...labels, 'Admin']);
    expect(admin.at(-1)!.items.map((i) => i.to)).toEqual(['/admin', '/admin/ingestion']);
  });

  it('splits Interview into Prepare, Practice and Progress', () => {
    expect(sections(all)).toEqual([
      [
        '/interview',
        '/interview/jobs',
        '/interview/projects',
        '/interview/companies',
        '/interview/library',
      ],
      [
        '/interview/questions',
        '/interview/mock',
        '/interview/coding',
        '/interview/system-design',
      ],
      ['/interview/roadmap', '/interview/analytics', '/interview/history'],
    ]);
    expect(sections({ ...all, codingEnabled: false, ragEnabled: false }).map((s) => s.length)).toEqual(
      [4, 2, 3],
    );
  });

  it('starts Jobs with matches and names the section in search results', () => {
    const jobs = getVisibleNavGroups(false, all).find((g) => g.id === 'jobs')!;
    expect(jobs.items[0]!.to).toBe('/matches');
    const pages = getSearchablePages(false, all);
    expect(pages.find((p) => p.to === '/interview/mock')!.groupLabel).toBe('Interview · Practice');
    expect(pages.find((p) => p.to === '/interview')!.label).toBe('Interview Overview');
  });
});
