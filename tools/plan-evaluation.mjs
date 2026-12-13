import { readFile } from 'node:fs/promises';
import { parseEvaluationManifest } from '../apps/api/dist/setup/evaluation/manifest.js';
import { planEvaluation } from '../apps/api/dist/setup/evaluation/plan.js';

const args = process.argv.slice(2);
if (args.length !== 6 || args[0] !== '--date' || args[2] !== '--database' || args[4] !== '--generation' || !/^[1-9][0-9]*$/.test(args[5])) throw new TypeError('Usage: npm run evaluation:plan -- --date YYYY-MM-DD --database aero_eval_egp_NAME --generation N');
const manifest = parseEvaluationManifest(JSON.parse(await readFile(new URL('../docs/requirements/evaluation-seed.json', import.meta.url), 'utf8')));
const references = JSON.parse(await readFile(new URL('../docs/requirements/reference-data.json', import.meta.url), 'utf8'));
const plan = planEvaluation(manifest, references, args[1], args[3], Number(args[5]));
console.log(JSON.stringify(plan, null, 2));
// A plan is reviewable even when blocked; nonzero exit prevents automation treating it as seed readiness.
if (plan.blockers.length > 0) process.exitCode = 2;
