import { it, expect } from 'vitest';
import { tenure, literalRoles, statedYears } from '../src/modules/matching/tenure.js';

it('counts overlapping months only once, includes current jobs and excludes gaps', () => {
  const role = { title: 'Engineer', company: 'Example' };
  const result = tenure(
    [
      {
        ...role,
        startDate: new Date('2024-01-01'),
        endDate: new Date('2024-06-01'),
      },
      { ...role, startDate: 'Jan 2024', endDate: '06/2024' },
      { ...role, startDate: '2024-05', endDate: 'August 2024' },
      { ...role, startDate: '2024-11', current: true },
      { ...role, startDate: '2025-01', current: true },
    ],
    new Date('2024-12-17'),
  );
  expect(result.months).toBe(10);
  expect(result.history.map((r) => r.months)).toEqual([6, 6, 4, 2, null]);
});
it('uses literal role lines only in work sections and rejects incomplete dates', () => {
  const roles = literalRoles(
    'Work Experience\nDeveloper | Example | Jan 2026 – Present\nEducation\nEngineer | School | 2019 - 2023',
  );
  expect(tenure(roles, new Date('2026-06-01')).history).toEqual([
    { title: 'Developer', company: 'Example', months: 6 },
  ]);
  expect(
    tenure([{ title: 'Dev', company: 'Example', startDate: 'bad', current: true }]).months,
  ).toBeNull();
  expect(statedYears('18 months of work experience')).toBe(1.5);
});
