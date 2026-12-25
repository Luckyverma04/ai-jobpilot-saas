import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import NotFoundPage from '@/pages/NotFoundPage';

describe('NotFoundPage', () => {
  it('says the page is missing and keeps it out of search results while shown', () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/this-page-does-not-exist']}>
        <NotFoundPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to home' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Browse jobs' })).toHaveAttribute('href', '/jobs');
    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
    expect(document.title).toBe('Page not found — AI JobPilot');
    unmount();
    expect(document.querySelector('meta[name="robots"][content="noindex"]')).toBeNull();
  });

  it('changes the existing robots tag instead of adding a second one, and restores it', () => {
    const tag = document.createElement('meta');
    tag.name = 'robots';
    tag.content = 'index, follow';
    document.head.append(tag);
    const { unmount } = render(
      <MemoryRouter>
        <NotFoundPage />
      </MemoryRouter>,
    );
    expect(document.querySelectorAll('meta[name="robots"]')).toHaveLength(1);
    expect(tag.content).toBe('noindex');
    unmount();
    expect(tag.content).toBe('index, follow');
    tag.remove();
  });
});
