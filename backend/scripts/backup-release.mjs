import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { isPrivateBackupRepo, selectReleasesToDelete } from './backup-helpers.mjs';
import { getArg } from './_db-guard.mjs';

const argv = process.argv.slice(2);
const fileArg = getArg('file', argv);
const dateArg = getArg('date', argv) || new Date().toISOString().slice(0, 10);
const repo = (process.env.BACKUP_REPO || '').trim();
const token = (process.env.BACKUP_REPO_TOKEN || '').trim();

if (!repo || !token) {
  console.error('BACKUP_REPO and BACKUP_REPO_TOKEN environment variables are required.');
  process.exit(1);
}
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
  console.error('BACKUP_REPO must have the form owner/repo.');
  process.exit(1);
}
if (!/^\d{4}-\d{2}-\d{2}$/.test(dateArg)) {
  console.error('--date must be YYYY-MM-DD.');
  process.exit(1);
}
if (!fileArg || !existsSync(path.resolve(fileArg))) {
  console.error('Pass --file=<path-to-encrypted.dump.age>.');
  process.exit(1);
}

const filePath = path.resolve(fileArg);
if (!filePath.endsWith('.age')) {
  console.error('Refusing to upload unencrypted backup: file must end with .age.');
  process.exit(1);
}

const sizeBytes = statSync(filePath).size;
if (sizeBytes === 0) {
  console.error('Refusing to upload empty .age backup file.');
  process.exit(1);
}

const baseHeaders = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'ai-jobpilot-backup-script',
};

async function ghFetch(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { ...baseHeaders, ...options.headers },
  });
  return res;
}

// The releases of a public repository are downloadable by anyone, so refuse before any upload.
const repoRes = await ghFetch(`https://api.github.com/repos/${repo}`);
const repoInfo = repoRes.status === 200 ? await repoRes.json() : null;
if (!isPrivateBackupRepo(repoRes.status, repoInfo)) {
  console.error(
    `Refusing to upload: BACKUP_REPO must be a PRIVATE repository the token can read (HTTP ${repoRes.status}).`,
  );
  process.exit(1);
}

const tag = `backup-${dateArg}`;
const assetName = path.basename(filePath);

let release;
const existingRes = await ghFetch(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
if (existingRes.status === 200) {
  release = await existingRes.json();
} else if (existingRes.status === 404) {
  const createRes = await ghFetch(`https://api.github.com/repos/${repo}/releases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tag_name: tag,
      name: tag,
      body: `Automated encrypted database backup for ${dateArg} UTC.`,
      draft: false,
      prerelease: false,
    }),
  });
  if (!createRes.ok) {
    console.error(`Failed to create release ${tag}: HTTP ${createRes.status}`);
    process.exit(1);
  }
  release = await createRes.json();
} else {
  console.error(`Failed to query release ${tag}: HTTP ${existingRes.status}`);
  process.exit(1);
}

// Replace asset cleanly if workflow is re-run on the same UTC date.
const existingAsset = (release.assets ?? []).find((a) => a.name === assetName);
if (existingAsset) {
  const delAssetRes = await ghFetch(
    `https://api.github.com/repos/${repo}/releases/assets/${existingAsset.id}`,
    { method: 'DELETE' },
  );
  if (!delAssetRes.ok && delAssetRes.status !== 404) {
    console.error(`Failed to replace previous asset ${assetName}: HTTP ${delAssetRes.status}`);
    process.exit(1);
  }
}

const uploadBase = String(release.upload_url || '').replace(/\{[^}]*\}$/, '');
const payload = readFileSync(filePath);
const uploadRes = await ghFetch(`${uploadBase}?name=${encodeURIComponent(assetName)}`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(payload.byteLength),
  },
  body: payload,
});
if (!uploadRes.ok) {
  console.error(`Failed to upload encrypted backup asset ${assetName}: HTTP ${uploadRes.status}`);
  process.exit(1);
}
console.log(`Uploaded ${assetName} (${sizeBytes} bytes) to ${repo} release ${tag}.`);

// Retention pruning: list up to 500 releases and delete anything past 14 daily + 8 weekly.
const allReleases = [];
for (let page = 1; page <= 5; page += 1) {
  const listRes = await ghFetch(
    `https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`,
  );
  if (!listRes.ok) {
    console.error(`Failed to list releases for retention pruning: HTTP ${listRes.status}`);
    process.exit(1);
  }
  const batch = await listRes.json();
  if (!Array.isArray(batch) || batch.length === 0) break;
  allReleases.push(...batch);
  if (batch.length < 100) break;
}

const { toKeep, toDelete } = selectReleasesToDelete(allReleases, { dailyKeep: 14, weeklyKeep: 8 });
for (const oldRelease of toDelete) {
  const delRel = await ghFetch(`https://api.github.com/repos/${repo}/releases/${oldRelease.id}`, {
    method: 'DELETE',
  });
  if (!delRel.ok && delRel.status !== 404) {
    console.error(`Failed to delete release ${oldRelease.tag_name}: HTTP ${delRel.status}`);
    process.exit(1);
  }
  const delTag = await ghFetch(
    `https://api.github.com/repos/${repo}/git/refs/tags/${encodeURIComponent(oldRelease.tag_name)}`,
    { method: 'DELETE' },
  );
  if (!delTag.ok && delTag.status !== 404 && delTag.status !== 422) {
    console.error(`Failed to delete tag ${oldRelease.tag_name}: HTTP ${delTag.status}`);
    process.exit(1);
  }
}

console.log(`Retention applied cleanly: kept ${toKeep.length}, deleted ${toDelete.length} older backup releases.`);
