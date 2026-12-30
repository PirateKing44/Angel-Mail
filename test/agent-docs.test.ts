import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error: plain .mjs scripts, no types
import { render, inline, slugify } from "../scripts/agent-docs/markdown.mjs";
// @ts-expect-error: plain .mjs scripts, no types
import * as build from "../scripts/agent-docs/build.mjs";
import { WORKFLOWS } from "../lib/agentprompts.ts";
import { DEMO_PERSONA } from "../lib/persona.ts";

const { PAGES, TOOL_GROUPS, EFFECTS, ROOT, SRC, SITE } = build;
const tools: { name: string; description: string; inputSchema: { properties?: Record<string, unknown> } }[] = build.readSnapshot();
const page = (file: string) => readFileSync(join(ROOT, SRC, file), "utf8");

// ---------- the Markdown renderer ----------

test("markdown: headings get GitHub's ids, numbered when repeated", () => {
  const { html, headings } = render("# Title\n\n## Draft, wait, revise\n\n## Draft, wait, revise\n\n### `search_mail`");
  assert.deepEqual(headings.map((h: { id: string }) => h.id), ["title", "draft-wait-revise", "draft-wait-revise-1", "search_mail"]);
  assert.match(html, /<h1 id="title">Title<\/h1>/);
  assert.match(html, /<h3 id="search_mail"><code>search_mail<\/code> <a class="anchor" href="#search_mail"/);
  assert.equal(slugify("Draft replies to what's waiting: draft_replies"), "draft-replies-to-whats-waiting-draft_replies");
});

test("markdown: code is escaped and left alone; fences keep their language", () => {
  const { html } = render("Use `<b>**x**</b>` here.\n\n```json\n{\"a\": \"<script>\"}\n```");
  assert.ok(html.includes("<code>&lt;b&gt;**x**&lt;/b&gt;</code>"));
  assert.ok(html.includes('<pre data-lang="json"><code>{&quot;a&quot;: &quot;&lt;script&gt;&quot;}</code></pre>'));
  assert.ok(!html.includes("<script>"));
});

test("markdown: links map to the site, unsafe ones become text", () => {
  const link = build.siteLink;
  assert.equal(inline("[Tools](tools.md#search_mail)", link), '<a href="/docs/tools#search_mail">Tools</a>');
  assert.equal(inline("[Home](index.md)", link), '<a href="/docs">Home</a>');
  assert.equal(inline("[x](https://example.com/a)", link), '<a href="https://example.com/a" rel="noopener">x</a>');
  assert.equal(inline("[bad](javascript:alert)", link), "bad");
  assert.equal(inline("[bad](data:text/html,x)", link), "bad");
  assert.equal(inline("**bold** and *it* and 2 * 3 * 4"), "<strong>bold</strong> and <em>it</em> and 2 * 3 * 4");
});

test("markdown: tables, lists, notes, rules and paragraphs", () => {
  const { html } = render("| A | B |\n| --- | --- |\n| `a\\|b` | 2 |\n\n- one\n  more\n- two\n\n1. first\n2. second\n\n> **Note** here\n\n---\n\nPlain\ntext");
  assert.ok(html.includes("<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td><code>a|b</code></td><td>2</td></tr></tbody></table>"));
  assert.ok(html.includes("<ul><li>one more</li><li>two</li></ul>"));
  assert.ok(html.includes("<ol><li>first</li><li>second</li></ol>"));
  assert.ok(html.includes('<aside class="note"><p><strong>Note</strong> here</p></aside>'));
  assert.ok(html.includes("<hr>"));
  assert.ok(html.includes("<p>Plain text</p>"));
  // An indented line on its own is a paragraph, not a lost line or an endless loop.
  assert.ok(render("  - indented").html.includes("<p>- indented</p>"));
});

// ---------- the tool snapshot ----------

test("tools.json lists exactly the tools in lib/agent.ts and lib/skilltools.ts", () => {
  const source = build.sourceTools();
  assert.deepEqual([...tools.map((t) => t.name)].sort(), [...source.names].sort(), "run the demo and npm run docs:agents -- --snapshot http://localhost:<port>");
  assert.deepEqual(source.needsSend, ["send_approved_email"]);
  // Parameters too: every property the snapshot has is still written in the source.
  const text = ["lib/agent.ts", "lib/skilltools.ts"].map((f) => readFileSync(join(ROOT, f), "utf8")).join("\n");
  for (const t of tools) for (const p of Object.keys(t.inputSchema.properties || {})) assert.ok(text.includes(`${p}:`) || text.includes(`"${p}"`), `${t.name}.${p} isn't in the source any more`);
});

test("tools.json names nobody: the demo persona became the owner", () => {
  const raw = readFileSync(join(ROOT, SRC, "tools.json"), "utf8");
  const first = DEMO_PERSONA.name.split(" ")[0];
  assert.doesNotMatch(raw, new RegExp(`\\b${first}\\b|${DEMO_PERSONA.email}`));
  assert.doesNotMatch(raw, /\{(owner|Owner|app)\}/);
  assert.equal(build.ownerless("Alex approves. Ask Alex's OK.\nAlex sees it.", "Alex"), "The owner approves. Ask the owner's OK.\nThe owner sees it.");
});

test("every tool is in exactly one group and says what it changes", () => {
  const grouped = TOOL_GROUPS.flatMap((g: { tools: string[] }) => g.tools);
  assert.equal(new Set(grouped).size, grouped.length, "a tool in two groups");
  assert.deepEqual([...grouped].sort(), tools.map((t) => t.name).sort());
  for (const t of tools) assert.ok(EFFECTS[t.name], `${t.name} has no line in EFFECTS`);
});

// ---------- the pages ----------

test("the permissions table covers each default tool once and excludes optional sending", () => {
  const optional = new Set(build.sourceTools().needsSend);
  const defaults = tools.map((t) => t.name).filter((name) => !optional.has(name));
  const safety = page("safety.md");
  const rows = safety.split("## What a new connection can do")[1].split("## ")[0];
  const listed = [...rows.matchAll(/^\| (`[^|]+) \|/gm)].flatMap((row) => [...row[1].matchAll(/`(\w+)`/g)].map((m) => m[1]));
  assert.deepEqual(listed.sort(), defaults.sort());
  assert.ok(rows.includes(`covers ${tools.length} tools`));
  assert.ok(rows.includes(`default token sees ${defaults.length} `));
});

test("the generated parts and the site are up to date (npm run docs:agents)", () => {
  assert.deepEqual(build.stale(), []);
});

test("every page is in the menu once, has one title, and every link and #anchor resolves", () => {
  const files = PAGES.map((p: { file: string }) => p.file);
  assert.equal(new Set(files).size, files.length);
  const ids = new Map<string, Set<string>>();
  for (const f of files) {
    const md = page(f);
    const { headings } = render(md);
    assert.equal(headings.filter((h: { level: number }) => h.level === 1).length, 1, `${f} has one title`);
    ids.set(f, new Set(headings.map((h: { id: string }) => h.id)));
  }
  for (const f of files) {
    for (const [, target, anchor] of page(f).matchAll(/\]\(([a-z0-9_-]+\.md)?(?:#([\w-]+))?\)/g)) {
      if (!target && !anchor) continue;
      const to = target || f;
      assert.ok(ids.has(to), `${f} links to ${to}, which isn't a page`);
      if (anchor) assert.ok(ids.get(to)!.has(anchor), `${f} links to ${to}#${anchor}, which isn't a heading`);
    }
  }
});

test("the workflows page and the reference cover every workflow and tool", () => {
  const wf = page("workflows.md");
  for (const w of WORKFLOWS) assert.ok(wf.includes(`\`${w.name}\``), w.name);
  const ref = page("tools.md");
  for (const t of tools) assert.ok(ref.includes(`### \`${t.name}\``), t.name);
  // The connect page carries the rule and every agent's setup; no app-only wording is left in it.
  const connect = page("connect.md");
  assert.ok(connect.includes("Email for the owner goes through Angel Mail"));
  assert.doesNotMatch(connect, /Create a token below|the instruction below/);
  assert.doesNotMatch(connect, /sterling-mail-plugins|sterling-mail@/);
  assert.ok(connect.includes("PirateKing44/angel-mail-plugins"));
  assert.ok(connect.includes("angel-mail@angel-mail"));
  assert.ok(connect.includes('**Verify:**'));
});

test("the docs promise only what the server does: no page says an agent can send on its own", () => {
  for (const p of PAGES) assert.doesNotMatch(page(p.file), /sends? (it|mail|email) (automatically|without (asking|approval))/i, p.file);
});

test("the site: one page per file, a Markdown copy, llms.txt and llms-full.txt", { skip: !existsSync(join(ROOT, SITE)) && "no cloud/site in this checkout" }, () => {
  const llms = readFileSync(join(ROOT, SITE, "llms.txt"), "utf8");
  assert.ok(llms.startsWith("# Angel Mail\n\n> "));
  for (const p of PAGES) {
    const name = p.file.replace(/\.md$/, "");
    assert.ok(llms.includes(`(https://angelmail.io/docs/${name}.md)`), name);
    const html = readFileSync(join(ROOT, SITE, "docs", name === "index" ? "index.html" : `${name}.html`), "utf8");
    assert.ok(html.includes(`<link rel="alternate" type="text/markdown" href="/docs/${name}.md"`), name);
    // The site's CSP has no inline scripts or styles.
    assert.doesNotMatch(html, /<script>|<style>| style="/, name);
    assert.ok(existsSync(join(ROOT, SITE, "docs", p.file)), `${p.file} copy`);
  }
  const full = readFileSync(join(ROOT, SITE, "llms-full.txt"), "utf8");
  for (const p of PAGES) assert.ok(full.includes(`<!-- page: ${p.file} -->`), p.file);
  for (const hub of ["agent", "claude", "chatgpt", "cursor", "openclaw", "grok-bot"]) {
    assert.ok(llms.includes(`https://angelmail.io/${hub}`), hub);
    const html = readFileSync(join(ROOT, SITE, `${hub}.html`), "utf8");
    assert.doesNotMatch(html, /<script>|<style>| style="/, hub);
    assert.ok(html.includes(`href="/${hub}.md"`), hub);
    assert.ok(existsSync(join(ROOT, SITE, `${hub}.md`)), hub);
    assert.doesNotMatch(readFileSync(join(ROOT, SITE, `${hub}.md`), "utf8"), /sterling/i, hub);
  }
  assert.ok(llms.includes("Hosted MCP") || llms.includes("hosted MCP"));
});

test("the site's docs reach angelmail.io: .vercelignore drops only the repo's own docs/ (the site project builds from this repo)", () => {
  const rules = readFileSync(join(ROOT, ".vercelignore"), "utf8").split("\n").map((l) => l.trim());
  assert.ok(!rules.includes("docs"), "a bare `docs` also drops cloud/site/docs: write /docs");
  assert.ok(rules.includes("/docs"));
  if (rules.includes("*.md")) {
    assert.ok(rules.indexOf("!cloud/site/docs/*.md") > rules.indexOf("*.md"), "the site's .md pages must be let back in after *.md");
    for (const hub of ["agent", "claude", "chatgpt", "cursor", "openclaw", "grok-bot"])
      assert.ok(rules.indexOf(`!cloud/site/${hub}.md`) > rules.indexOf("*.md"), hub);
  }
});
