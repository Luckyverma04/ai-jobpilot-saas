import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
const out = 'test-results/visual/' + (process.env.VISUAL || 'after');
const rows = [];
for (const width of [375, 768, 1440]) {
  const run = spawnSync(
    process.execPath,
    [
      '../node_modules/vitest/vitest.mjs',
      'run',
      '--config',
      '../frontend/scripts/visual.config.ts',
    ],
    { cwd: 'backend', stdio: 'inherit', env: { ...process.env, VISUAL_WIDTH: String(width) } },
  );
  if (run.status !== 0) process.exit(1);
  rows.push(...JSON.parse(readFileSync(out + '/' + width + '.json', 'utf8')));
}
writeFileSync(out + '/results.json', JSON.stringify(rows, null, 2));
const failed = rows.filter(
  (r) =>
    r.issues.length ||
    r.fail.length ||
    r.overflow > 0 ||
    r.headings !== 1 ||
    !r.first ||
    !r.key.includes(r.theme),
);
console.log(rows.length, 'captures;', failed.length, 'failed');
if (failed.length || rows.length !== 150) process.exitCode = 1;
