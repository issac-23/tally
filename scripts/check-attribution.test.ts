// Written before the implementation. Ways findAttribution can go wrong:
//
//  1. A Dependabot body quoting the tool's name in third-party release notes
//     (list items, "remove <file> in favor of ...") is flagged. Must pass.
//  2. pr.body is null (a PR with no description) and the check throws.
//  3. commit.author or commit.committer is null/missing (deleted GitHub
//     account), or the whole commit.commit.author object is absent, and the
//     check throws or skips the rest of the commit.
//  4. Co-authored-by in other casing (Co-Authored-By), with trailing
//     whitespace, or with CRLF line endings, slips past.
//  5. Identity matched only by email, or only by name, is missed because the
//     check wants both.
//  6. Only the first page of a slurped commits array is read (gh pages at 30),
//     or the input is not flattened. A violation on the LAST commit of the
//     LAST page must still be found; a flat array must work too.
//  7. A clean PR is reported as failing (false positive).
//  8. A violation is reported against the wrong `where`, so the log points at
//     the wrong place: each rule is checked for its own location.
//  9. The session trailer / session URL is only caught when it is the whole
//     line, or only in the first commit.
// 10. "Generated with" is only checked in the PR body and not in the title or
//     in commit messages.
// Added for the gaps in #135:
// 11. PR title/body only get the GENERATED rule, so a body holding just a
//     session link, session trailer or co-author line passes. Same rules as
//     commit messages, reported as "pr title" / "pr body".
// 12. The commits endpoint caps at 250: fewer commits read than pr.commits
//     must fail, but only when pr.commits is a number (older fixtures omit it)
//     and never when the counts match or more were read.
// 13. Identity substring match flags a person whose name merely starts with the tool name; it must not.
//     The bot forms (name[bot], name-bot) and the vendor domain must still hit.
// 14. A PR opened through a GitHub App is missed, or a null / absent
//     performed_via_github_app (or a missing third arg) is flagged or throws.
// 15. The CLI exits 0/1/2 wrongly (e.g. 2 for missing args not enforced, 1 not
//     returned on a violation found only through the optional third file).
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findAttribution } from "./check-attribution.mjs";

// Built at runtime so this file never spells out what it blocks.
const T = ["Cl", "aude"].join("");
const V = ["Anthr", "opic"].join("");

type Id = { name: string; email: string } | null;
const commit = (
  sha: string,
  message = "add a thing",
  author: Id = { name: "Dev", email: "dev@example.com" },
  committer: Id = { name: "Dev", email: "dev@example.com" },
) => ({ sha, commit: { message, author, committer } });
const pr = (title = "add a thing", body: string | null = "does stuff", commits?: number) => ({ title, body, commits });
const wheres = (r: { where: string }[]) => r.map((v) => v.where);

describe("findAttribution", () => {
  it("passes a clean PR", () => {
    expect(findAttribution({ pr: pr(), commits: [commit("aaaaaaa1")] })).toEqual([]);
  });

  it("passes a dependabot body that quotes the name in release notes", () => {
    const body = `<ul>\n<li>${T} Opus 5.5</li>\n</ul>\nchore: remove ${T.toUpperCase()}.md in favor of AGENTS.md\n${V} released a thing`;
    expect(findAttribution({ pr: pr("bump x", body), commits: [commit("aaaaaaa1")] })).toEqual([]);
  });

  it("handles a null PR body and null identities", () => {
    const commits = [
      commit("aaaaaaa1", "x", null, null),
      { sha: "bbbbbbb2", commit: { message: "y" } },
      { sha: "ccccccc3", commit: null },
    ];
    expect(findAttribution({ pr: pr("t", null), commits: commits as never })).toEqual([]);
  });

  it("flags an identity matched by name alone, email alone, and the vendor domain", () => {
    const byName = commit("aaaaaaa1", "x", { name: T, email: "a@example.com" });
    const byEmail = commit("bbbbbbb2", "x", undefined, { name: "Dev", email: `noreply@${V.toLowerCase()}.com` });
    const r = findAttribution({ pr: pr(), commits: [byName, byEmail] });
    expect(wheres(r)).toEqual(["commit aaaaaaa author", "commit bbbbbbb committer"]);
  });

  it.each([
    ["Co-authored-by", "Co-authored-by"],
    ["Co-Authored-By", "Co-Authored-By"],
  ])("flags %s naming the tool, with trailing whitespace and CRLF", (_n, key) => {
    const message = `subject\r\n\r\n  ${key}: ${T} <noreply@${V.toLowerCase()}.com>  \r\n`;
    const r = findAttribution({ pr: pr(), commits: [commit("aaaaaaa1", message)] });
    expect(wheres(r)).toEqual(["commit aaaaaaa message"]);
  });

  it("flags a trailer behind a quote or list marker", () => {
    const body = `> Co-authored-by: ${T} <a@example.com>\n- Co-authored-by: ${T} <a@example.com>`;
    expect(wheres(findAttribution({ pr: pr("t", body), commits: [] }))).toEqual(["pr body", "pr body"]);
  });

  it("does not flag Co-authored-by naming a human", () => {
    const message = "subject\n\nCo-authored-by: Sam <sam@example.com>";
    expect(findAttribution({ pr: pr(), commits: [commit("aaaaaaa1", message)] })).toEqual([]);
  });

  it("flags a session trailer and a session URL", () => {
    const trailer = commit("aaaaaaa1", `s\n\n${T}-Session: abc`);
    const url = commit("bbbbbbb2", `s\n\nsee https://${T.toLowerCase()}.ai/code/session_123`);
    const r = findAttribution({ pr: pr(), commits: [trailer, url] });
    expect(wheres(r)).toEqual(["commit aaaaaaa message", "commit bbbbbbb message"]);
  });

  it("flags 'generated with/by' in title, body and commit messages, each in its own place", () => {
    const r = findAttribution({
      pr: pr(`Generated with ${T} Code`, `x\n🤖 Generated with [${T} Code](https://x)\n`),
      commits: [commit("aaaaaaa1", `s\n\n_Generated by [${T} Code](u)_`)],
    });
    expect(wheres(r)).toEqual(["pr title", "pr body", "commit aaaaaaa message"]);
  });

  it("does not flag 'generated by' without the tool name", () => {
    const r = findAttribution({ pr: pr("t", "Generated by codegen"), commits: [] });
    expect(r).toEqual([]);
  });

  it("reports the offending line", () => {
    const r = findAttribution({ pr: pr("t", `ok\nGenerated with ${T}`), commits: [] });
    expect(r).toEqual([{ where: "pr body", line: `Generated with ${T}` }]);
  });

  it("finds a violation on the last commit of the last page of slurped pages", () => {
    const page = (n: number) => Array.from({ length: 30 }, (_, i) => commit(`p${n}c${i}`.padEnd(8, "0")));
    const bad = commit("deadbeef", "s", { name: T, email: "x@example.com" });
    const pages = [page(1), page(2), [...page(3), bad]];
    const r = findAttribution({ pr: pr(), commits: pages as never });
    expect(wheres(r)).toEqual(["commit deadbee author"]);
  });

  it("accepts a flat commits array", () => {
    const bad = commit("deadbeef", "s", { name: T, email: "x@example.com" });
    expect(findAttribution({ pr: pr(), commits: [commit("aaaaaaa1"), bad] })).toHaveLength(1);
  });

  it.each([
    ["session URL", `see https://${T.toLowerCase()}.ai/code/session_123`],
    ["session trailer", `${T}-Session: abc`],
    ["co-author line", `Co-Authored-By: ${T} <noreply@${V.toLowerCase()}.com>`],
  ])("flags a %s in the PR body and the PR title", (_n, line) => {
    const r = findAttribution({ pr: pr(line, `x\n${line}`), commits: [] });
    expect(wheres(r)).toEqual(["pr title", "pr body"]);
  });

  it("flags fewer commits read than the PR has, only when the count is a number", () => {
    const some = [commit("aaaaaaa1"), commit("bbbbbbb2")];
    expect(wheres(findAttribution({ pr: pr("t", "b", 300), commits: [some] }))).toEqual(["commits"]);
    expect(findAttribution({ pr: pr("t", "b", 2), commits: [some] })).toEqual([]);
    expect(findAttribution({ pr: pr("t", "b", 1), commits: some })).toEqual([]);
    expect(findAttribution({ pr: { title: "t", body: "b", commits: "300" } as never, commits: some })).toEqual([]);
  });

  it("does not flag a human named like the tool, but flags bot forms and the domain", () => {
    const human = commit("aaaaaaa1", "x", { name: `${T}ette`, email: "c@example.com" });
    expect(findAttribution({ pr: pr(), commits: [human] })).toEqual([]);
    const bot = commit("bbbbbbb2", "x", { name: `${T.toLowerCase()}[bot]`, email: "a@example.com" });
    const dash = commit("ccccccc3", "x", { name: "Dev", email: `${T.toLowerCase()}-bot@example.com` });
    const domain = commit("ddddddd4", "x", { name: "Dev", email: `a@mail.${V.toLowerCase()}.com` });
    const r = findAttribution({ pr: pr(), commits: [bot, dash, domain] });
    expect(wheres(r)).toEqual(["commit bbbbbbb author", "commit ccccccc author", "commit ddddddd author"]);
  });

  it("flags a PR opened via a GitHub App, not null or absent", () => {
    const base = { pr: pr(), commits: [] };
    expect(wheres(findAttribution({ ...base, issue: { performed_via_github_app: { slug: T.toLowerCase() } } }))).toEqual([
      "pr opened via app",
    ]);
    expect(findAttribution({ ...base, issue: { performed_via_github_app: { slug: "some-other-app" } } })).toEqual([]);
    expect(findAttribution({ ...base, issue: { performed_via_github_app: null } })).toEqual([]);
    expect(findAttribution({ ...base, issue: {} })).toEqual([]);
    expect(findAttribution(base)).toEqual([]);
  });
});

describe("check-attribution CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "attr-"));
  const file = (name: string, data: unknown) => {
    const p = join(dir, name);
    writeFileSync(p, JSON.stringify(data));
    return p;
  };
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["scripts/check-attribution.mjs", ...args], { encoding: "utf8" });

  it("exits 0 clean, 1 on a violation (also via the app file), 2 on missing args", () => {
    const clean = file("pr.json", pr());
    const commits = file("commits.json", [[commit("aaaaaaa1")]]);
    expect(run(clean, commits).status).toBe(0);
    expect(run(clean, commits, file("issue.json", { performed_via_github_app: null })).status).toBe(0);

    const dirty = file("pr-bad.json", pr("t", `${T}-Session: abc`));
    const out = run(dirty, commits);
    expect(out.status).toBe(1);
    expect(out.stdout).toContain("pr body");
    expect(run(clean, commits, file("issue-app.json", { performed_via_github_app: { slug: T.toLowerCase() } })).status).toBe(1);

    expect(run().status).toBe(2);
    expect(run(clean).status).toBe(2);
  }, 60_000); // seven node spawns, slow under a loaded full run
});
