// Fails a PR that carries AI-tool attribution. Usage:
//   node scripts/check-attribution.mjs <pr.json> <commits.json> [<issue.json>]
// A squash merge takes the PR title and body as its message, so those are checked too.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Character classes keep this file from spelling out the names it blocks.
const NAME = "(?:c[l]aude|anthr[o]pic)";
// Letter lookarounds, not substring: a person whose name merely starts with the tool name is not the tool.
const WORD = `(?<![a-z])${NAME}(?![a-z])`;
const IDENTITY = new RegExp(WORD, "i");
const CO_AUTHOR = new RegExp(`^co-authored-by:.*${WORD}`, "i");
const SESSION_TRAILER = /^c[l]aude-session:/i;
const SESSION_URL = /c[l]aude\.ai\/code\/session/i;
const GENERATED = /generated (?:with|by)\b.*c[l]aude/i;

const lines = (text) => (text ?? "").split(/\r?\n/).map((l) => l.replace(/^[\s>*-]+/, "").trim());

function textViolations(where, text, rules) {
  return lines(text)
    .filter((line) => rules.some((re) => re.test(line)))
    .map((line) => ({ where, line }));
}

const MESSAGE_RULES = [CO_AUTHOR, SESSION_TRAILER, SESSION_URL, GENERATED];

export function findAttribution({ pr, commits, issue = /** @type {any} */ (undefined) }) {
  const out = [
    ...textViolations("pr title", pr?.title, MESSAGE_RULES),
    ...textViolations("pr body", pr?.body, MESSAGE_RULES),
  ];
  const app = issue?.performed_via_github_app;
  if (app != null && IDENTITY.test(`${app.slug ?? ""} ${app.name ?? ""}`)) out.push({ where: "pr opened via app", line: app.slug ?? app.name ?? "unknown app" });
  // gh --paginate --slurp yields an array of pages; a flat array also works.
  const all = commits.flat();
  // The commits endpoint stops at 250, so anything past that was never read.
  if (typeof pr?.commits === "number" && all.length < pr.commits) {
    out.push({ where: "commits", line: `read ${all.length} of ${pr.commits} commits; cannot verify the rest` });
  }
  for (const c of all) {
    const sha = (c?.sha ?? "").slice(0, 7);
    for (const role of ["author", "committer"]) {
      const id = c?.commit?.[role];
      const line = `${id?.name ?? ""} <${id?.email ?? ""}>`;
      if (id && IDENTITY.test(line)) out.push({ where: `commit ${sha} ${role}`, line });
    }
    out.push(...textViolations(`commit ${sha} message`, c?.commit?.message, MESSAGE_RULES));
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [prFile, commitsFile, issueFile] = process.argv.slice(2);
  if (!prFile || !commitsFile) {
    console.error("usage: check-attribution.mjs <pr.json> <commits.json> [<issue.json>]");
    process.exit(2);
  }
  const read = (f) => JSON.parse(readFileSync(f, "utf8"));
  const found = findAttribution({
    pr: read(prFile),
    commits: read(commitsFile),
    issue: issueFile ? read(issueFile) : undefined,
  });
  if (found.length === 0) {
    console.log("attribution-guard: clean");
  } else {
    for (const v of found) console.log(`${v.where}: ${v.line}`);
    console.log(`attribution-guard: ${found.length} violation(s) of the no AI attribution rule`);
    process.exit(1);
  }
}
