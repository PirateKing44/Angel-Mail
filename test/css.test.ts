import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Every stylesheet's braces balance (comments and strings aside). A merge once dropped the closing
// brace of a phone @media block in app/globals.css, and every rule after it then applied only on a phone.
function depthProblem(css: string): string | null {
  let depth = 0;
  let line = 1;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === "\n") line++;
    else if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end < 0) return `unclosed comment at line ${line}`;
      line += css.slice(i, end).split("\n").length - 1;
      i = end + 1;
    } else if (c === '"' || c === "'") {
      const end = css.indexOf(c, i + 1);
      if (end < 0) return `unclosed string at line ${line}`;
      i = end;
    } else if (c === "{") depth++;
    else if (c === "}" && --depth < 0) return `an extra } at line ${line}`;
  }
  return depth ? `${depth} block(s) never closed` : null;
}

test("every stylesheet's braces balance", () => {
  const files = ["app", "app/setup", "app/status"].flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".css")).map((f) => join(d, f)));
  assert.ok(files.includes(join("app", "globals.css")));
  for (const f of files) assert.equal(depthProblem(readFileSync(f, "utf8")), null, f);
  assert.match(depthProblem("@media (x) { a { b: c; }") || "", /never closed/);
});
