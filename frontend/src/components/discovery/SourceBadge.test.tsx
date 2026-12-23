import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { JobPlatform } from '@jobpilot/shared';
import { SourceBadge, sourceLabel } from './SourceBadge';

afterEach(cleanup);

// JobPlatform is a union of the discovery enum and the manual-import literal.
const platforms = JobPlatform.options.flatMap((o) => ('options' in o ? o.options : [o.value]));

it('has a readable label for every job platform', () => {
  expect(platforms).toContain('MANUAL_IMPORT');
  expect(platforms).toContain('GREENHOUSE');
  for (const platform of platforms) {
    const label = sourceLabel(platform);
    expect(label).not.toContain('_');
    expect(label).not.toBe(label.toUpperCase());
  }
});

it('keeps the Remotive attribution link', () => {
  render(<SourceBadge job={{ sourcePlatform: 'REMOTIVE', jobUrl: 'https://example.org/r' }} />);
  const link = screen.getByRole('link', { name: 'Via Remotive' });
  expect(link).toHaveAttribute('href', 'https://example.org/r');
  expect(link).toHaveAttribute('target', '_blank');
  expect(link).toHaveAttribute('rel', 'noopener noreferrer');
});

it('says a manually imported job was added by the user', () => {
  render(<SourceBadge job={{ sourcePlatform: 'MANUAL_IMPORT', jobUrl: 'https://example.org/m' }} />);
  expect(screen.getByText('Added by you')).toBeInTheDocument();
  expect(screen.queryByRole('link')).toBeNull();
});
