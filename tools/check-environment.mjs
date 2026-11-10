import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const npm = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['--version'], { encoding: 'utf8' }).trim();
if (process.versions.node !== manifest.engines.node || npm !== manifest.engines.npm) {
  throw new Error(`Use Node ${manifest.engines.node} and npm ${manifest.engines.npm}; detected Node ${process.versions.node} and npm ${npm}`);
}
console.log('Runtime versions match committed pins');
