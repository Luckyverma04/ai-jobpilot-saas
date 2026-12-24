import axe from 'axe-core';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** Runs WCAG 2.0/2.1 Level A & AA checks in jsdom (color-contrast requires a real browser). */
export async function axeViolations(node: Element | Document = document): Promise<string[]> {
  const result = await axe.run(node, {
    runOnly: { type: 'tag', values: WCAG_TAGS },
    rules: {
      'color-contrast': { enabled: false },
    },
  });
  return result.violations.map(
    (violation) =>
      `${violation.id}: ${violation.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
}
