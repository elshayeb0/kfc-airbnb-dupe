import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.filter(entry => !['node_modules', '.next', 'dist'].includes(entry.name)).map(entry => entry.isDirectory() ? sourceFiles(path.join(directory, entry.name)) : /\.[cm]?[jt]sx?$/.test(entry.name) ? [path.join(directory, entry.name)] : []));
  return nested.flat();
}
let inspected = 0;
for (const file of [...await sourceFiles('apps/api/src'), ...await sourceFiles('apps/web/src')]) {
  const source = await readFile(file, 'utf8');
  for (const match of source.matchAll(/(?:from\s*|import\s*\(|require\s*\()\s*['"]([^'"]+)['"]/g)) {
    const imported = match[1];
    if (file.startsWith('apps/web/')) assert.ok(!/mongoose|@giu\/api|(?:^|\/)api\/src|\/persistence\//.test(imported), `Browser/server web code must use API contracts, not backend persistence: ${file}`);
    const owner = file.match(/^apps\/api\/src\/modules\/([^/]+)\//)?.[1];
    if (!owner || !imported.startsWith('.')) continue;
    const target = path.normalize(path.join(path.dirname(file), imported));
    const foreign = target.match(/^apps\/api\/src\/modules\/([^/]+)\//)?.[1];
    assert.ok(!foreign || foreign === owner || !/(?:\/persistence\/|\.schemas?$)/.test(target), `Cross-domain persistence import: ${file} -> ${target}`);
  }
  inspected += 1;
}
console.log(`Boundary import checks passed for ${inspected} source files`);
