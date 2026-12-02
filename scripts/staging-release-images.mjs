import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const release = JSON.parse(await readFile(process.argv[2], 'utf8'));

assert(!release.isDraft && release.isPrerelease, 'Select a published prerelease');

const owner = process.env.GITHUB_REPOSITORY_OWNER?.toLowerCase();

assert(owner && /^[a-z0-9-]+$/.test(owner), 'A GitHub repository owner is required');

const outputPrefix = process.argv[3] ?? '';

assert(['', 'ROLLBACK_'].includes(outputPrefix), 'Unexpected output prefix');

const references = release.body.split('\n').flatMap((line) => {
  const match = /^- `([^`]+)`\s*$/.exec(line);

  return match ? [match[1]] : [];
});

for (const component of ['backend', 'frontend']) {
  const prefix = `ghcr.io/${owner}/luminex-${component}@sha256:`;
  const images = references.filter((value) => value.startsWith(prefix) && /^[a-f0-9]{64}$/.test(value.slice(prefix.length)));
  assert.equal(images.length, 1, `Expected exactly one pinned ${component} image`);
  console.log(`${outputPrefix}${component.toUpperCase()}_IMAGE=${images[0]}`);
}
