// Fails when a package.json points at a file that the build did not produce. Runs after `pnpm build`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..', 'packages');

function files(value) {
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value).flatMap(files) : [];
}

const problems = readdirSync(root).flatMap((dir) => {
  const pkg = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
  const entries = files([pkg.main, pkg.module, pkg.types, pkg.bin, pkg.exports, pkg.typesVersions]);
  return ['README.md', 'LICENSE', ...entries]
    .filter((file) => !existsSync(join(root, dir, file)))
    .map((file) => `${pkg.name}: ${file} is missing`);
});

if (problems.length > 0) {
  console.error([...new Set(problems)].join('\n'));
  process.exit(1);
}
console.log('Every package has the files it points at.');
