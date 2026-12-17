import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The README is the repository's front page (README.1) and docs/REFERENCE.md is everything technical:
// every link between them, to other files and to their own headings has to work.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const noCode = (md: string) => md.replace(/```[\s\S]*?```/g, "");
// GitHub's heading anchors: lower case, punctuation dropped, spaces to hyphens.
const anchors = (md: string) =>
  new Set([...noCode(md).matchAll(/^#{1,6} (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").trim().replace(/ /g, "-")));

for (const page of ["README.md", "docs/REFERENCE.md"]) {
  test(`${page}: every local link, picture and anchor exists`, () => {
    const md = noCode(read(page));
    const links = [...md.matchAll(/\]\(([^)\s]+)\)/g), ...md.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
    const bad: string[] = [];
    for (const l of links) {
      if (/^(https?:|mailto:)/.test(l)) continue;
      const [file, hash] = l.split("#");
      const path = file ? join(dirname(page), decodeURI(file)) : page;
      if (!existsSync(join(ROOT, path))) bad.push(l);
      else if (hash && path.endsWith(".md") && !anchors(read(path)).has(hash)) bad.push(l);
    }
    assert.deepEqual(bad, []);
  });
}

test("the README points where it should: the product, the newsletter, a way to sponsor", () => {
  const md = read("README.md");
  for (const l of ["https://angelmail.io", "https://angelmail.io/download", "https://angelmail.io/iphone", "https://angelmail.io/sponsor"]) assert.ok(md.includes(`(${l})`), l);
  assert.match(md, /\/bonus\)/);
  assert.match(read(".github/FUNDING.yml"), /"https:\/\/angelmail\.io\/sponsor"/);
});
