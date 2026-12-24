import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { BASE_PLAN_CATALOG, INR_AMOUNTS_PAISE, TRIAL_CREDITS } from '@jobpilot/shared';
import Public, { FAQ } from './Public';

/** Only the numbers the landing page actually shows, not every value in the plan catalogue. */
function buildAllowedNumbers(): Set<number> {
  const free = BASE_PLAN_CATALOG.FREE;
  const allowed = new Set<number>([
    1, // steps 1-3
    2,
    3,
    TRIAL_CREDITS.amount,
    TRIAL_CREDITS.days,
    0, // Free price
    INR_AMOUNTS_PAISE.PRO / 100,
    INR_AMOUNTS_PAISE.SCALE / 100,
  ]);
  // FREE entitlements quoted in the FAQ.
  for (const value of [
    free.quickSearchesPerDay,
    free.matchRunsPerDay,
    free.maxJobsPerMatchRun,
    free.maxResumes,
    free.maxSavedJobs,
    free.monthlyAiCredits,
  ]) {
    if (typeof value === 'number') allowed.add(value);
  }
  for (const tier of Object.values(BASE_PLAN_CATALOG)) {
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
    // Visible text plus the labels read out by assistive technology or shown on hover.
    const labels = [...main!.querySelectorAll('[aria-label], [title]')].flatMap((el) => [
      el.getAttribute('aria-label') ?? '',
      el.getAttribute('title') ?? '',
    ]);
    const text = [main!.textContent ?? '', ...labels].join(' ');
    expect(text).not.toMatch(/testimonial|trusted by|\brated\b|★|users love/i);
    expect(text).not.toMatch(
      /\d[\d,.]*\s*[kK+]?\s*(users|people|job ?seekers|customers|members|candidates|hires|companies)|thousands|millions|⭐|\/5\b/i,
    );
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

  it('keeps the existing guides searchable on /help alongside the FAQ', () => {
    render(
      <MemoryRouter>
        <Public page="help" />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText('Search help'), { target: { value: 'resume' } });
    expect(screen.getByText('Where do I start?')).toBeVisible();
  });
});
