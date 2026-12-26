import axe from 'axe-core';
import { vi } from 'vitest';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** Runs WCAG 2.0/2.1 Level A & AA checks in jsdom (color-contrast requires a real browser). */
export async function axeViolations(node: Element | Document = document): Promise<string[]> {
  // axe asks for a canvas to spot icon fonts. jsdom has none and prints an error each time, so
  // answer with the same "no context" quietly, only while axe runs.
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const result = await axe
    .run(node, {
      runOnly: { type: 'tag', values: WCAG_TAGS },
      rules: {
        'color-contrast': { enabled: false },
      },
    })
    .finally(() => canvas.mockRestore());
  return result.violations.map(
    (violation) =>
      `${violation.id}: ${violation.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
}
