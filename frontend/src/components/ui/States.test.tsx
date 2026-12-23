import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { axeViolations } from '@/test/axe';
import { EmptyState, ErrorState, PageError, PageLoading } from './States';

describe('shared page states', () => {
  it('marks an empty panel and keeps its action', () => {
    const { container } = render(
      <EmptyState title="Nothing here yet" action={<button type="button">Add one</button>}>
        Start by adding an item.
      </EmptyState>,
    );
    expect(container.querySelector('[data-state=empty]')).toHaveTextContent(
      'Start by adding an item.',
    );
    expect(screen.getByRole('button', { name: 'Add one' })).toBeInTheDocument();
  });

  it('announces an error, shows its message and retries', () => {
    const retry = vi.fn();
    render(<ErrorState error={new Error('Server is down')} onRetry={retry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load this section');
    expect(screen.getByRole('alert')).toHaveTextContent('Server is down');
    expect(screen.getByRole('alert')).toHaveAttribute('data-state', 'error');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('disables Retry while retrying', () => {
    render(<ErrorState onRetry={() => {}} retrying />);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled();
  });

  it('announces loading with a hidden label', () => {
    render(<PageLoading label="Loading the page" />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading the page');
    expect(screen.getByRole('status')).toHaveAttribute('data-state', 'loading');
  });

  it('gives a full-page error its own heading', () => {
    render(<PageError title="Page unavailable" message="Try later." onRetry={() => {}} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Page unavailable' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Try later.');
  });

  it('has zero WCAG A/AA violations across all shared states', async () => {
    const { container } = render(
      <main>
        <PageLoading label="Loading data" />
        <EmptyState title="Nothing here yet" action={<button type="button">Add one</button>}>
          Start by adding an item.
        </EmptyState>
        <ErrorState error={new Error('Server down')} onRetry={() => {}} />
        <PageError title="Page unavailable" message="Try later." onRetry={() => {}} />
      </main>,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
