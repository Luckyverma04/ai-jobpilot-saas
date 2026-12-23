import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { BASE_PLAN_CATALOG, INR_AMOUNTS_PAISE, TRIAL_CREDITS } from '@jobpilot/shared';
import Public, { FAQ } from './Public';

function buildAllowedNumbers(): Set<number> {
  const allowed = new Set<number>([1, 2, 3, TRIAL_CREDITS.amount, TRIAL_CREDITS.days]);
  for (const paise of Object.values(INR_AMOUNTS_PAISE)) {
    allowed.add(paise);
    allowed.add(paise / 100);
  }
  for (const tier of Object.values(BASE_PLAN_CATALOG)) {
    allowed.add(tier.monthlyPriceUsd);
    allowed.add(tier.monthlyAiCredits);
    allowed.add(tier.maxDailyApplications);
    if (tier.quickSearchesPerDay !== undefined) allowed.add(tier.quickSearchesPerDay);
    if (tier.matchRunsPerDay !== undefined) allowed.add(tier.matchRunsPerDay);
    if (tier.maxJobsPerMatchRun !== undefined) allowed.add(tier.maxJobsPerMatchRun);
    if (tier.maxResumes !== undefined) allowed.add(tier.maxResumes);
    if (tier.maxSavedJobs !== undefined && tier.maxSavedJobs !== null) allowed.add(tier.maxSavedJobs);
    for (const feat of tier.features) {
      for (const m of feat.match(/\d+/g) ?? []) allowed.add(Number(m));
    }
  }
  return allowed;
}

afterEach(() => {
  cleanup();
});

describe('Public honest landing page and FAQ', () => {
  it('renders the honest sections, at least 8 FAQ items, no invented stats or testimonials, and allowlisted numbers only', () => {
    const { container } = render(
      <MemoryRouter>
        <Public page="landing" />
      </MemoryRouter>,
    );

    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toHaveTextContent(/Find the fit/i);
    expect(screen.getAllByText(/does not apply for you/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('heading', { name: 'What JobPilot does not do' })).toBeVisible();

    expect(FAQ.length).toBeGreaterThanOrEqual(8);
    const details = container.querySelectorAll('#faq details');
    expect(details.length).toBeGreaterThanOrEqual(8);

    expect(container.querySelector('blockquote')).toBeNull();
    const main = container.querySelector('main');
    expect(main).not.toBeNull();
    const text = main!.textContent ?? '';
    expect(text).not.toMatch(/testimonial|trusted by|rated|★|users love/i);
    expect(text).not.toContain('40k');

    const normalizedText = text.replace(/(?<=\d),(?=\d)/g, '');
    const numbers = [...normalizedText.matchAll(/\d+/g)].map((m) => Number(m[0]));
    const allowed = buildAllowedNumbers();
    for (const num of numbers) {
      expect(allowed.has(num), `Unexpected unallowlisted number ${num} in landing text`).toBe(true);
    }
  });

  it('searches both existing guides and FAQ items on /help', () => {
    render(
      <MemoryRouter>
        <Public page="help" />
      </MemoryRouter>,
    );

    const input = screen.getByLabelText('Search help');
    fireEvent.change(input, { target: { value: 'delete' } });
    const summary = screen.getByText('How do I download or delete my data?');
    expect(summary).toBeVisible();
    fireEvent.click(summary);
    expect(screen.getByText(/Download my data/i)).toBeVisible();
    expect(screen.queryByText('Where do I start?')).toBeNull();
  });
});
