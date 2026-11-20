import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
// A fixed command through the shell: Node refuses to start Windows .cmd files directly (EINVAL) since its 2024 security fix.
const npm = execSync('npm --version', { encoding: 'utf8' }).trim();
if (process.versions.node !== manifest.engines.node || npm !== manifest.engines.npm) {
  console.error(`[TOOLCHAIN_VERSION_MISMATCH] Expected Node ${manifest.engines.node} and npm ${manifest.engines.npm}; detected Node ${process.versions.node} and npm ${npm}.`);
  process.exitCode = 2;
} else {
  console.log('Runtime versions match committed pins');
}
