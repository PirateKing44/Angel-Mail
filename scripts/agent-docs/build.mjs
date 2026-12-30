// The agent docs (roadmap DX.1): docs/agents/*.md is the one source. This fills the generated parts in
// those files from the code (the connect blocks from lib/agentdocs.ts, the workflows from
// lib/agentprompts.ts, the tool reference from docs/agents/tools.json) and, where cloud/site is
// present, builds angelmail.io/docs from them: one HTML page per file, a Markdown copy beside it, and
// llms.txt / llms-full.txt for agents. The open-source repo carries docs/agents itself.
//
//   npm run docs:agents                      write everything
//   npm run docs:agents -- --check           exit 1 if anything is out of date (test/agent-docs.test.ts)
//   npm run docs:agents -- --snapshot <url>  refresh tools.json from a running demo server's tools/list
//
// The tool list can't be imported here (the server code needs Next to load), so it is a snapshot,
// taken from the demo (`DEMO_MODE=1 npx next dev`, no token: it lists every tool, send included) and
// written with the owner as "the owner"; the test fails when a tool is added, renamed or removed in
// lib/agent.ts or lib/skilltools.ts without a new snapshot.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_APPS, AGENT_RULE, DOCS_URL, agentSetups } from "../../lib/agentdocs.ts";
import { CLOUD_MCP_URL, PLUGIN_NAME, PLUGINS_REPO } from "../../lib/plugins.ts";
import { hubFiles } from "./hub.mjs";
import { WORKFLOWS, workflowText } from "../../lib/agentprompts.ts";
import { DEFAULT_APP_NAME, OWNER_FALLBACK, fill } from "../../lib/brand.ts";
import { DEFAULT_REPO_URL } from "../../lib/publicdemo.ts";
import { escapeHtml, render, slugify } from "./markdown.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const SRC = "docs/agents";
export const SITE = "cloud/site";
export const SITE_URL = DOCS_URL.replace(/\/docs$/, "");
// The address the examples use: the hosted service. Self-hosters put their own server's in its place.
export const CLOUD_URL = "https://app.angelmail.io";
export const SAMPLE_TOKEN = "smt_YOUR_TOKEN";
const NAMES = { owner: OWNER_FALLBACK, app: DEFAULT_APP_NAME };

// Every page, in reading order: the file, its title in the menu, its group and one line about it
// (the page's description and its line in llms.txt).
export const PAGES = [
  { file: "index.md", nav: "Overview", group: "Get started", about: "What Angel Mail gives an AI agent, the promise it keeps, and where to start." },
  { file: "quickstart.md", nav: "Quickstart", group: "Get started", about: "Connect an agent and run a first workflow in about two minutes." },
  { file: "connect.md", nav: "Connect your agent", group: "Get started", about: "Exact setup for Claude, ChatGPT, Codex, Cursor, Grok Bot, OpenClaw, VS Code, Gemini CLI, Hermes and any MCP client." },
  { file: "workflows.md", nav: "Workflows", group: "Use it", about: "The named workflows (MCP prompts): sort the inbox, draft replies, follow up, clean up subscriptions, learn the owner's voice." },
  { file: "recipes.md", nav: "Recipes", group: "Use it", about: "Use cases with the exact calls: the draft and review loop, a scheduled inbox pass, attachments, several inboxes." },
  { file: "concepts.md", nav: "How it works", group: "Use it", about: "The review queue, proposals, skills and tickets, the profile and voice, reminders, read status and workers." },
  { file: "tools.md", nav: "Tool reference", group: "Reference", about: "Every MCP tool with its parameters, what it changes and what it returns." },
  { file: "protocol.md", nav: "MCP over HTTP", group: "Reference", about: "The endpoint, sign-in and tokens, JSON-RPC with curl, errors and rate limits." },
  { file: "cli.md", nav: "The angel command", group: "Reference", about: "Install the angel command, every flag, JSON output, workflow scripts and exit codes." },
  { file: "safety.md", nav: "Safety and permissions", group: "Trust", about: "Default access, optional permissions, approval in the app or chat, and per-recipient open and click tracking." },
  { file: "troubleshooting.md", nav: "Troubleshooting", group: "Trust", about: "What each error means and what to do about it." },
];

// Tool reference groups, in order. Every tool in the snapshot belongs to exactly one (the test checks).
export const TOOL_GROUPS = [
  { title: "Inboxes and reading", about: "Find and read mail. Nothing here changes anything.", tools: ["list_accounts", "search_mail", "get_thread", "get_read_status"] },
  {
    title: "Writing: the review queue",
    about: "Everything an agent writes waits in Agent drafts as a real Gmail draft until the owner sends it.",
    tools: ["create_draft", "request_send", "revise_draft", "list_my_drafts", "get_draft_review", "get_send_status", "wait_for_review", "get_writing_feedback", "send_approved_email"],
  },
  { title: "Inbox work: proposals", about: "Archive, unsubscribe, remind, star, label or reply, as a batch the owner approves item by item.", tools: ["propose_actions", "get_proposal", "triage", "triage_candidates"] },
  { title: "Skills", about: "Angel Mail's own AI jobs for an agent to run: the material and instructions come from the server, the agent writes the answer, the server checks and stores it.", tools: ["sort_conversations", "draft_reply", "build_voice_profile"] },
  { title: "Who the owner is", about: "The profile behind triage and every draft.", tools: ["profile_material", "save_profile"] },
  { title: "Reminders", about: "Bring a conversation back at a time, unless someone answers first.", tools: ["list_reminders", "set_reminder", "cancel_reminder"] },
  { title: "Unsubscribing", about: "Pages that need a button pressed, for an agent with a browser.", tools: ["list_unsubscribe_queue", "complete_unsubscribe"] },
  { title: "Snippets", about: "Reusable email text.", tools: ["list_snippets", "create_snippet"] },
];

// What each tool changes, said plainly (the annotations only say read-only or not).
export const EFFECTS = {
  list_accounts: "Read only.",
  search_mail: "Read only.",
  get_thread: "Read only.",
  get_read_status: "Read only.",
  create_draft: "Saves a Gmail draft and puts it in Agent drafts. Never sends.",
  request_send: "Queues a Gmail draft marked “Wants to send” for approval. Never sends. Tracking defaults to on. Pass track: false to turn it off.",
  revise_draft: "Replaces one of your drafts with the next version. Never sends.",
  list_my_drafts: "Read only.",
  get_draft_review: "Read only.",
  get_send_status: "Read only.",
  wait_for_review: "Read only. Holds the request up to 50 seconds.",
  get_writing_feedback: "Read only.",
  send_approved_email: "Sends. Offered only to tokens the owner allowed to send, and only after their explicit yes to that exact email, within 2 hours.",
  propose_actions: "Creates a proposal. Nothing happens until the owner approves, except what the token may do on its own.",
  get_proposal: "Read only.",
  triage: "Acts at once only for what the token may do on its own (read, star, label); anything else becomes a proposal.",
  triage_candidates: "Reads candidate conversations. With only_due it can claim the scheduled pass.",
  sort_conversations: "Reads candidates and can claim a scheduled pass. Submitting the answer creates a proposal and applies only actions already allowed for this connection. Never sends.",
  draft_reply: "First call reads; second call saves the reply in Agent drafts. Never sends.",
  build_voice_profile: "First call reads; second call saves the voice profile. Changes no mail.",
  profile_material: "Reads. With only_due it also takes the job, so no other agent writes the profile at the same time.",
  save_profile: "Saves the profile. Changes no mail.",
  list_reminders: "Read only.",
  set_reminder: "Sets the reminder at once, like pressing H: a conversation in the Inbox leaves it until then.",
  cancel_reminder: "Removes the reminder at once; with move_to_inbox, also brings the conversation back.",
  list_unsubscribe_queue: "Read only.",
  complete_unsubscribe: "Records the result of an unsubscribe you finished in a browser.",
  list_snippets: "Read only.",
  create_snippet: "Saves a snippet.",
};

// ---------- the tool snapshot ----------

// The demo names its owner after the made-up persona (lib/persona.ts); the docs say "the owner".
export function ownerless(text, name) {
  if (!name) return text;
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return String(text)
    .replace(new RegExp(`(^|[.!?]\\s+|\\n)${n}\\b`, "g"), "$1The owner")
    .replace(new RegExp(`\\b${n}\\b`, "g"), "the owner");
}

function deepMap(v, f) {
  if (typeof v === "string") return f(v);
  if (Array.isArray(v)) return v.map((x) => deepMap(x, f));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepMap(x, f)]));
  return v;
}

// tools/list as the docs keep it: name, description, input schema, annotations, sorted as listed.
export function snapshotFrom(tools, ownerName) {
  return tools.map((t) => deepMap({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations || {} }, (s) => ownerless(s, ownerName)));
}

// Tool names as written in the source, and which ones need a token that may send.
export function sourceTools(root = ROOT) {
  const names = [];
  const needsSend = [];
  for (const f of ["lib/agent.ts", "lib/skilltools.ts"]) {
    const text = readFileSync(join(root, f), "utf8");
    for (const m of text.matchAll(/^\s{4,6}name: "([a-z_]+)",\n(\s+needsSend: true)?/gm)) {
      names.push(m[1]);
      if (m[2]) needsSend.push(m[1]);
    }
  }
  return { names, needsSend };
}

// ---------- generated blocks ----------

const fence = (code, lang = "") => "```" + lang + "\n" + code + "\n```";
const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

function typeOf(p) {
  if (!p) return "";
  if (p.enum) return p.enum.map((x) => `\`${x}\``).join(" · ");
  if (p.type === "array") return `array of ${p.items?.type === "object" ? "objects" : `${p.items?.type || "values"}s`}`;
  return p.type || "any";
}

// One row per parameter; the fields of an array of objects as `name[].field`.
function paramRows(schema) {
  const req = new Set(schema.required || []);
  const rows = [];
  for (const [k, p] of Object.entries(schema.properties || {})) {
    const old = /^Old name of /.test(p.description || "");
    rows.push(`| \`${k}\` | ${typeOf(p)} | ${req.has(k) ? "yes" : ""} | ${cell(old ? `${p.description} Don't use it in new code.` : p.description || "")} |`);
    if (p.type === "array" && p.items?.type === "object") {
      const sub = new Set(p.items.required || []);
      for (const [sk, sp] of Object.entries(p.items.properties || {})) rows.push(`| \`${k}[].${sk}\` | ${typeOf(sp)} | ${sub.has(sk) ? "yes" : ""} | ${cell(sp.description || "")} |`);
    }
  }
  return rows;
}

export function toolsBlock(tools, needsSend = []) {
  const by = new Map(tools.map((t) => [t.name, t]));
  const out = [];
  for (const g of TOOL_GROUPS) {
    out.push(`## ${g.title}`, "", g.about, "");
    for (const name of g.tools) {
      const t = by.get(name);
      if (!t) continue;
      out.push(`### \`${name}\``, "", t.description, "");
      out.push(`**What it changes:** ${EFFECTS[name] || (t.annotations?.readOnlyHint ? "Read only." : "Changes something.")}${needsSend.includes(name) ? " Listed only for tokens allowed to send." : ""}`, "");
      const rows = paramRows(t.inputSchema || {});
      if (rows.length) out.push("| Parameter | Type | Required | Description |", "| --- | --- | --- | --- |", ...rows, "");
      else out.push("No parameters.", "");
    }
  }
  return out.join("\n").trim();
}

export function toolListBlock(tools) {
  const by = new Map(tools.map((t) => [t.name, t]));
  const rows = TOOL_GROUPS.flatMap((g) => g.tools.filter((n) => by.has(n)).map((n) => `| [\`${n}\`](tools.md#${n}) | ${cell(firstSentence(by.get(n).description))} |`));
  return ["| Tool | What it does |", "| --- | --- |", ...rows].join("\n");
}

const firstSentence = (s) => (String(s).match(/^.*?[.!?](?=\s|$)/) || [String(s)])[0];

// The workflow text with its arguments shown as placeholders.
function sampleText(w) {
  const args = Object.fromEntries(w.arguments.map((a) => [a.name, a.required ? `<${a.name}>` : ""]));
  return workflowText(w, args, NAMES);
}

export function workflowsBlock() {
  const out = [];
  for (const w of WORKFLOWS) {
    out.push(`### ${w.title}: \`${w.name}\``, "", fill(w.description, NAMES), "");
    if (w.arguments.length) {
      out.push("| Argument | Required | Description |", "| --- | --- | --- |");
      for (const a of w.arguments) out.push(`| \`${a.name}\` | ${a.required ? "yes" : ""} | ${cell(a.description)} |`);
      out.push("");
    } else out.push("No arguments.", "");
    out.push(`**Tools it uses:** ${w.tools.map((t) => `[\`${t}\`](tools.md#${t})`).join(", ")}`, "");
    out.push("What the agent receives:", "", fence(sampleText(w), "text"), "");
  }
  return out.join("\n").trim();
}

export function workflowListBlock() {
  return ["| Workflow | What it does |", "| --- | --- |", ...WORKFLOWS.map((w) => `| [\`${w.name}\`](workflows.md#${slugify(`${w.title}: ${w.name}`)}) | ${cell(fill(w.description, NAMES))} |`)].join("\n");
}

// The setup steps are written for Settings → AI connections, where the token and the instruction sit
// under them; on a docs page they point at where those are.
export const forDocs = (steps) =>
  steps
    .replace(/Create a token below/g, "Make a token in Angel Mail → Settings → AI connections")
    .replace(/until you revoke it here/g, "until you revoke it in Settings → AI connections")
    .replace(/the instruction below/g, "the instruction at the top of this page")
    .replace(/\bthis instruction\b/g, "the instruction at the top of this page");

export function connectBlock() {
  const setups = new Map(agentSetups(CLOUD_URL, SAMPLE_TOKEN).map((s) => [s.id, { ...s, steps: forDocs(s.steps) }]));
  const out = [];
  const seen = new Set();
  for (const app of AGENT_APPS) {
    out.push(`### ${app.name}`, "", `${app.about}.`, "");
    for (const id of app.setups) {
      const s = setups.get(id);
      if (!s || seen.has(id)) continue;
      seen.add(id);
      const lang = /Terminal|Claude Code/.test(s.codeLabel) ? "bash" : s.code.trim().startsWith("{") ? "json" : "text";
      const verify = s.verify || 'Ask your agent: "List my linked inboxes."';
      out.push(`#### ${s.name}`, "", `${s.signIn ? "**Sign-in, no token.** " : "**With a token.** "}${s.steps}`, "", `${s.codeLabel}:`, "", fence(s.code, lang), "", `**Verify:** ${verify}`, "");
    }
  }
  const rest = [...setups.values()].filter((s) => !seen.has(s.id));
  if (rest.length) {
    out.push("### Everything else", "");
    for (const s of rest) out.push(`#### ${s.name}`, "", s.steps, "", `${s.codeLabel}:`, "", fence(s.code, "text"), "");
  }
  return out.join("\n").trim();
}

export const ruleBlock = () => fence(AGENT_RULE, "text");

export function blocks(tools, needsSend) {
  return {
    connect: connectBlock(),
    rule: ruleBlock(),
    workflows: workflowsBlock(),
    "workflow-list": workflowListBlock(),
    tools: toolsBlock(tools, needsSend),
    "tool-list": toolListBlock(tools),
  };
}

// <!-- generated:name --> … <!-- /generated:name --> gets the block's current text; the rest of the
// file is left as written. An unknown block name is an error, so a typo can't hide.
export function fillBlocks(md, made, file = "") {
  return md.replace(/<!-- generated:([\w-]+) -->\n[\s\S]*?<!-- \/generated:\1 -->/g, (_, name) => {
    if (!(name in made)) throw new Error(`${file}: no generated block called ${name}`);
    return `<!-- generated:${name} -->\n${made[name]}\n<!-- /generated:${name} -->`;
  });
}

// ---------- the site ----------

// A link in a page → the site's address: "tools.md#x" → "/docs/tools#x", "index.md" → "/docs".
export function siteLink(href) {
  const m = href.match(/^(?:\.\/)?([a-z0-9_-]+)\.md(#[\w-]+)?$/i);
  if (!m) return href;
  return `${m[1] === "index" ? "/docs" : `/docs/${m[1]}`}${m[2] || ""}`;
}

const pageName = (file) => file.replace(/\.md$/, "");
const pageUrl = (file) => (file === "index.md" ? "/docs" : `/docs/${pageName(file)}`);
const titleOf = (md) => (md.match(/^# (.+)$/m) || [, "Angel Mail"])[1].replace(/`/g, "");

export function pageHtml(page, md) {
  const { html, headings } = render(md, { link: siteLink });
  const title = titleOf(md);
  const at = PAGES.indexOf(page);
  const prev = PAGES[at - 1];
  const next = PAGES[at + 1];
  const groups = [...new Set(PAGES.map((p) => p.group))];
  const nav = groups
    .map((g) => `<p class="docs-nav__group">${escapeHtml(g)}</p><ul>${PAGES.filter((p) => p.group === g).map((p) => `<li><a href="${pageUrl(p.file)}"${p === page ? ' aria-current="page"' : ""}>${escapeHtml(p.nav)}</a></li>`).join("")}</ul>`)
    .join("");
  const toc = headings.filter((h) => h.level === 2);
  const md_ = `/docs/${pageName(page.file)}.md`;
  return `<!doctype html>
<!-- Built by scripts/agent-docs/build.mjs from docs/agents/${page.file}: edit that file, then run npm run docs:agents. -->
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(page.file === "index.md" ? "Angel Mail for AI agents · Docs" : `${title} · Angel Mail docs`)}</title>
  <meta name="description" content="${escapeHtml(page.about)}">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/style.css">
  <link rel="stylesheet" href="/docs.css">
  <link rel="alternate" type="text/markdown" href="${md_}" title="This page as Markdown">
  <link rel="help" href="/llms.txt" title="Angel Mail docs for agents">
  <script src="/docs.js" defer></script>
  <script src="/ads.js" defer></script>
</head>
<body class="docs">
  <a class="skip" href="#content">Skip to the page</a>
  <header class="top">
    <div class="wrap docs-wrap">
      <a class="brand" href="/"><img src="/icon.svg" alt="">Angel Mail <span class="docs-badge">Docs</span></a>
      <nav>
        <a href="/docs">Docs</a>
        <a href="/agent">Agents</a>
        <a href="/llms.txt">llms.txt</a>
        <a href="https://app.angelmail.io">Sign in</a>
      </nav>
    </div>
  </header>
  <div class="docs-shell">
    <nav class="docs-nav" aria-label="Documentation">${nav}</nav>
    <main class="docs-main" id="content">
      <article class="docs-body">
${html}
      </article>
      <nav class="docs-pager" aria-label="Next and previous page">${prev ? `<a class="docs-pager__prev" href="${pageUrl(prev.file)}"><span>Previous</span>${escapeHtml(prev.nav)}</a>` : "<span></span>"}${next ? `<a class="docs-pager__next" href="${pageUrl(next.file)}"><span>Next</span>${escapeHtml(next.nav)}</a>` : ""}</nav>
      <p class="docs-source">For agents: this page as <a href="${md_}">Markdown</a>, every page in one file at <a href="/llms-full.txt">llms-full.txt</a>, the index at <a href="/llms.txt">llms.txt</a>.</p>
    </main>
    ${toc.length > 1 ? `<aside class="docs-toc" aria-label="On this page"><p>On this page</p><ul>${toc.map((h) => `<li><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`).join("")}</ul></aside>` : "<span></span>"}
  </div>
  <footer>
    <div class="wrap docs-wrap">
      <a href="/">Angel Mail</a>
      <a href="/docs">Docs</a>
      <a href="/privacy">Privacy policy</a>
      <a href="/terms">Terms of service</a>
    </div>
  </footer>
</body>
</html>
`;
}

// llms.txt (llmstxt.org): the name, one line, then every page as a link with what it holds.
export function llmsTxt() {
  const groups = [...new Set(PAGES.map((p) => p.group))];
  return [
    "# Angel Mail",
    "",
    `> Angel Mail is an email client for people who work with AI agents. Agents drive it through a hosted MCP server (${CLOUD_MCP_URL}, OAuth for Claude, ChatGPT, Codex, Cursor and Grok Bot; OpenClaw with a token), the official plugin \`${PLUGIN_NAME}@${PLUGIN_NAME}\`, and the angel command. Agents can read, search and sort linked Gmail inboxes, draft replies and propose inbox work. New connections can save drafts and manage reminders immediately. Sending requires owner approval. Open and click tracking is on by default and can be switched off per email.`,
    "",
    "Key facts for answering questions about Angel Mail:",
    "",
    `- Surfaces: hosted MCP (Claude, ChatGPT, Codex, Cursor, Grok Bot, OpenClaw, Gemini CLI, Hermes, VS Code); official plugin (\`${PLUGIN_NAME}@${PLUGIN_NAME}\` from ${PLUGINS_REPO}, server ${CLOUD_MCP_URL}: Claude Code and Codex install it today, ChatGPT, Cursor and Grok Bot once their directories list it); the angel command for scripts and cron (\`angel login\` or \`ANGEL_MAIL_TOKEN\`).`,
    "- OpenClaw connects over MCP with a token in the header (\`openclaw mcp set\`).",
    "- On your own server, swap the host and keep the `/mcp` path.",
    "- Pricing: one plan, $11.11 a month or $77.77 the first year (then $99.99 a year). The MCP server, the command and the plugins are included.",
    `- Plugins: https://github.com/${PLUGINS_REPO}`,
    "- Docs below are also Markdown at the same path with `.md`. llms-full.txt is every docs page in one file.",
    "",
    "## Agents",
    "",
    "- [AI agent hub](https://angelmail.io/agent): which surface to use (hosted MCP, official plugin, the angel command), the human-in-the-loop model, and where to start.",
    "- [Claude](https://angelmail.io/claude): Claude Code plugin or `claude mcp add`, and the Claude app connector.",
    "- [ChatGPT](https://angelmail.io/chatgpt): custom connector at the MCP URL; the official plugin once listed.",
    "- [Cursor](https://angelmail.io/cursor): `~/.cursor/mcp.json`; the plugin once Cursor's Marketplace lists it.",
    "- [OpenClaw](https://angelmail.io/openclaw): `openclaw mcp set` with the MCP URL and a token.",
    "- [Grok Bot](https://angelmail.io/grok-bot): custom MCP; the plugin once Cursor's Marketplace lists it.",
    "",
    `Source code (open source, self-host on Vercel, Docker or your own computer): ${DEFAULT_REPO_URL}`,
    "",
    ...groups.flatMap((g) => [`## ${g}`, "", ...PAGES.filter((p) => p.group === g).map((p) => `- [${p.nav}](${SITE_URL}/docs/${pageName(p.file)}.md): ${p.about}`), ""]),
  ].join("\n");
}

export function llmsFull(sources) {
  return [
    "# Angel Mail docs for AI agents (every page)",
    "",
    `Built from ${PAGES.length} pages at ${DOCS_URL}. Links like tools.md#search_mail point at ${DOCS_URL}/tools.md.`,
    "",
    ...PAGES.map((p) => `<!-- page: ${p.file} -->\n\n${sources[p.file].trim()}\n`),
  ].join("\n");
}

// ---------- everything ----------

export function readSnapshot(root = ROOT) {
  return JSON.parse(readFileSync(join(root, SRC, "tools.json"), "utf8"));
}

// What every output file should hold now: { path: text }.
export function outputs(root = ROOT) {
  const tools = readSnapshot(root);
  const made = blocks(tools, sourceTools(root).needsSend);
  const files = {};
  const sources = {};
  for (const p of PAGES) {
    const path = join(SRC, p.file);
    sources[p.file] = fillBlocks(readFileSync(join(root, path), "utf8"), made, path);
    files[path] = sources[p.file];
  }
  if (existsSync(join(root, SITE))) {
    for (const p of PAGES) {
      files[join(SITE, "docs", p.file === "index.md" ? "index.html" : `${pageName(p.file)}.html`)] = pageHtml(p, sources[p.file]);
      files[join(SITE, "docs", p.file)] = sources[p.file];
    }
    files[join(SITE, "llms.txt")] = llmsTxt();
    files[join(SITE, "llms-full.txt")] = llmsFull(sources);
    Object.assign(files, hubFiles());
  }
  return files;
}

export function stale(root = ROOT) {
  return Object.entries(outputs(root))
    .filter(([path, text]) => {
      try {
        return readFileSync(join(root, path), "utf8") !== text;
      } catch {
        return true;
      }
    })
    .map(([path]) => path);
}

async function snapshot(url) {
  const call = async (method, params = {}) => {
    const r = await fetch(`${url.replace(/\/$/, "")}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const j = await r.json();
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  };
  const { tools } = await call("tools/list");
  // The demo's owner name, from a tool that says it (owner_name) or the persona's default.
  const name = (await import("../../lib/persona.ts")).DEMO_PERSONA.name.split(" ")[0];
  writeFileSync(join(ROOT, SRC, "tools.json"), JSON.stringify(snapshotFrom(tools, name), null, 2) + "\n");
  return tools.length;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--snapshot");
  if (at !== -1) {
    const n = await snapshot(args[at + 1] || "http://localhost:3400");
    console.log(`tools.json: ${n} tools`);
  }
  if (args.includes("--check")) {
    const bad = stale();
    if (bad.length) {
      console.error(`Out of date (run npm run docs:agents):\n  ${bad.join("\n  ")}`);
      process.exit(1);
    }
    console.log("Agent docs are up to date.");
  } else {
    const files = outputs();
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(ROOT, path)), { recursive: true });
      writeFileSync(join(ROOT, path), text);
    }
    console.log(`Wrote ${Object.keys(files).length} files.`);
  }
}
