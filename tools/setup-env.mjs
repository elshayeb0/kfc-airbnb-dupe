import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
for (const [source, target] of [['apps/api/.env.example', 'apps/api/.env'], ['apps/web/.env.example', 'apps/web/.env.local']]) {
  if (existsSync(target)) { console.log(`${target} already exists; preserved`); continue; }
  const content = readFileSync(source, 'utf8').replace('AUTH_SECRET=\n', `AUTH_SECRET=${randomBytes(48).toString('base64url')}\n`);
  writeFileSync(target, content, { mode: 0o600, flag: 'wx' });
  console.log(`Created ignored local configuration: ${target}`);
}
