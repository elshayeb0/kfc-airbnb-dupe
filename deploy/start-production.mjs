// PDF-7.3 deployment: run the built API and the built Next.js frontend in one container.
// The API keeps its existing private bind (localhost:API_PORT); Next.js is the only public listener (0.0.0.0:PORT) and
// proxies /api to API_INTERNAL_URL, so browsers stay same-origin with the __Host- cookies. If either process exits,
// this script stops the other and exits non-zero, so the platform restarts the whole container.
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(process.env.APP_ROOT ?? process.cwd());
const publicPort = process.env.PORT ?? '3000';
if (!/^\d{1,5}$/.test(publicPort)) throw new Error('PORT must be the platform-assigned TCP port');
// Resolve the API's existing localhost bind to IPv4 so it matches the image's explicit 127.0.0.1 rewrite.
if (!process.env.API_INTERNAL_URL) throw new Error('API_INTERNAL_URL is required (for example http://127.0.0.1:4000)');

const children = [
  { name: 'api', command: process.execPath, args: ['--dns-result-order=ipv4first', resolve(root, 'apps/api/dist/main.js')], cwd: resolve(root, 'apps/api') },
  { name: 'web', command: process.execPath, args: [resolve(root, 'node_modules/next/dist/bin/next'), 'start', resolve(root, 'apps/web'), '--hostname', '0.0.0.0', '--port', publicPort], cwd: root },
].map(definition => {
  const child = spawn(definition.command, definition.args, { cwd: definition.cwd, env: process.env, stdio: 'inherit' });
  child.on('exit', (code, signal) => stopAll(definition.name, code, signal));
  return { ...definition, child };
});

let stopping = false;
function stopAll(name, code, signal) {
  if (stopping) return;
  stopping = true;
  console.error(JSON.stringify({ event: 'process_exited', process: name, code, signal }));
  for (const { child } of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  setTimeout(() => process.exit(code === 0 && signal === null ? 1 : code ?? 1), 10_000).unref();
  process.exitCode = code === 0 && signal === null ? 1 : code ?? 1;
}
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    stopping = true;
    for (const { child } of children) if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  });
}
