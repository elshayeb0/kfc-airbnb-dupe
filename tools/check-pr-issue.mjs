import { readFile } from "node:fs/promises";

const eventPath = process.env.GITHUB_EVENT_PATH;
const repository = process.env.GITHUB_REPOSITORY;
const token = process.env.GITHUB_TOKEN;
if (!eventPath || !repository || !token) throw new Error("Missing GitHub event, repository, or token context");
const event = JSON.parse(await readFile(eventPath, "utf8"));
const pr = event.pull_request;
if (!pr) throw new Error("Expected a pull request event");
if (pr.base.ref === "main" && pr.head.ref === "develop" && pr.head.repo.full_name === repository) {
  console.log("Release promotion: issue reference not required.");
  process.exit(0);
}
const line = (pr.body ?? "").split(/\r?\n/).find((value) => /^Related issues?:/i.test(value.trim()));
const references = line?.match(/#[1-9][0-9]*/g) ?? [];
if (references.length === 0) throw new Error("Add Related issue: #<issue-number> to the PR description; use non-closing references for partial work.");
for (const reference of new Set(references)) {
  const response = await fetch(`https://api.github.com/repos/${repository}/issues/${reference.slice(1)}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (!response.ok) throw new Error(`Cannot verify ${reference}: GitHub returned ${response.status}.`);
  const issue = await response.json();
  if (issue.pull_request) throw new Error(`${reference} is a pull request, not an issue.`);
  console.log(`Related issue ${reference} verified.`);
}
