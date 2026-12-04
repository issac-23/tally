// Fails a PR that carries AI-tool attribution. Usage:
//   node scripts/check-attribution.mjs <pr.json> <commits.json>
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Character classes keep this file from spelling out the names it blocks.
const NAME = "(?:c[l]aude|anthr[o]pic)";
const IDENTITY = new RegExp(NAME, "i");
const CO_AUTHOR = new RegExp(`^co-authored-by:.*${NAME}`, "i");
const SESSION_TRAILER = /^c[l]aude-session:/i;
const SESSION_URL = /c[l]aude\.ai\/code\/session/i;
const GENERATED = /generated (?:with|by)\b.*c[l]aude/i;

const lines = (text) => (text ?? "").split(/\r?\n/).map((l) => l.trim());

function textViolations(where, text, rules) {
  return lines(text)
    .filter((line) => rules.some((re) => re.test(line)))
    .map((line) => ({ where, line }));
}

export function findAttribution({ pr, commits }) {
  const out = [
    ...textViolations("pr title", pr?.title, [GENERATED]),
    ...textViolations("pr body", pr?.body, [GENERATED]),
  ];
  // gh --paginate --slurp yields an array of pages; a flat array also works.
  for (const c of commits.flat()) {
    const sha = (c?.sha ?? "").slice(0, 7);
    for (const role of ["author", "committer"]) {
      const id = c?.commit?.[role];
      const line = `${id?.name ?? ""} <${id?.email ?? ""}>`;
      if (id && IDENTITY.test(line)) out.push({ where: `commit ${sha} ${role}`, line });
    }
    out.push(
      ...textViolations(`commit ${sha} message`, c?.commit?.message, [
        CO_AUTHOR,
        SESSION_TRAILER,
        SESSION_URL,
        GENERATED,
      ]),
    );
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [prFile, commitsFile] = process.argv.slice(2);
  if (!prFile || !commitsFile) {
    console.error("usage: check-attribution.mjs <pr.json> <commits.json>");
    process.exit(2);
  }
  const read = (f) => JSON.parse(readFileSync(f, "utf8"));
  const found = findAttribution({ pr: read(prFile), commits: read(commitsFile) });
  if (found.length === 0) {
    console.log("attribution-guard: clean");
  } else {
    for (const v of found) console.log(`${v.where}: ${v.line}`);
    console.log(`attribution-guard: ${found.length} violation(s) of the no AI attribution rule`);
    process.exit(1);
  }
}
