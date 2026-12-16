import { expect, it } from 'vitest';
import { experienceInfo, ranking, indiaBased, fitsRole } from '../src/modules/jobs/priority.js';
it('rejects noisy titles but retains engineering in domain companies', () => {
  const rank = ranking(['Software Engineer']);
  for (const title of [
    'Market Manager',
    'Support Specialist',
    'Customer Support',
    'Account Executive',
    'Recruiter',
    'HR',
    'Sales',
    'Operations Coordinator',
    'Content Writer',
    'Earn money daily',
  ])
    expect(rank({ title })).toBeLessThan(0);
  expect(rank({ title: 'Software Engineer - Finance', location: 'Remote India' })).toBeGreaterThan(
    rank({ title: 'SDE', location: 'Indiana' }),
  );
  expect(indiaBased('Indianapolis, Indiana')).toBe(false);
  expect(indiaBased('Bangalore')).toBe(true);
  expect(fitsRole('Applied AI Engineer', 'AI/ML Engineer')).toBe(true);
  expect(fitsRole('SWE', 'SDE')).toBe(true);
});
it('reads explicit years, skips preferred skills and handles unknown experience', () => {
  expect(experienceInfo({ title: 'Full Stack Developer (0–1 yr)' })?.band).toBe('FRESHER');
  expect(
    experienceInfo({ title: 'Backend Engineer', description: 'Experience: 7-8+ yrs' })?.min,
  ).toBe(7);
  expect(
    experienceInfo({ title: 'Junior SDE', description: '5 years of experience preferred' })?.band,
  ).toBe('JUNIOR');
  expect(
    experienceInfo({ title: 'Software Engineer', description: 'Founded 20 years ago' }),
  ).toBeNull();
});
