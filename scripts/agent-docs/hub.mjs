// Product-site agent hub (angelmail.io/agent and one page per client). Built with the agent docs
// (scripts/agent-docs/build.mjs) so the install lines stay the same as Settings → AI connections.
// Plain files on top of style.css and docs.css: no inline style or script (the site's CSP).
import { join } from "node:path";
import { CLOUD_MCP_URL, PLUGIN_NAME, PLUGINS_REPO } from "../../lib/plugins.ts";
import { escapeHtml, render } from "./markdown.mjs";

const SITE = "cloud/site";
const slug = `${PLUGIN_NAME}@${PLUGIN_NAME}`;
const repo = PLUGINS_REPO;
const gh = `https://github.com/${repo}`;
const mcp = CLOUD_MCP_URL;
const docs = "https://angelmail.io/docs";
const verify = 'Ask your agent: "List my linked inboxes."';

const HUBS = [
  {
    file: "agent",
    title: "Angel Mail for agents",
    description: "Which surface to use with Angel Mail: hosted MCP, the official plugin, or the angel command. Nothing is sent until the owner approves it.",
    md: `# Angel Mail for agents

Angel Mail is an email client for people who work with AI agents. Pick one surface. All three reach the same linked Gmail inboxes, and all three keep the same rule: the agent drafts and proposes, the owner sends and approves.

## Which surface to use

| Surface | Used by | Authentication | What you get |
| --- | --- | --- | --- |
| Hosted MCP | Claude, ChatGPT, Codex, Cursor, Grok Bot, OpenClaw | OAuth at \`${mcp}\` (OpenClaw: a token in the header). No API key | The full tool list inside the client |
| Official plugin | Claude Code and Codex today; ChatGPT, Claude's directory, Cursor and Grok Bot once each lists it | OAuth on first connect | MCP at \`${mcp}\` plus a skill, one install (\`${slug}\` from \`${repo}\`) |
| The angel command | Scripts, cron, any agent that runs shell commands | \`angel login\`, or \`ANGEL_MAIL_TOKEN\` | The same tools as commands. \`--json\` for scripts |

On a server of your own, swap the host and keep the \`/mcp\` path.

## The owner stays in the loop

- **Agent drafts.** \`create_draft\` and \`request_send\` (and \`angel draft\` / \`angel request-send\`) save a Gmail draft and wait. Nothing is sent until the owner presses Send. Give them the \`review_url\`.
- **Agent proposals.** Archive, unsubscribe, remind, star, label and replies go out as one batch with \`propose_actions\`. The owner approves item by item. Replies they approve become drafts in Agent drafts.
- \`send_approved_email\` is absent unless the owner turned on Can send for this connection. Use it only after you showed the \`request_send\` preview and they said yes to that exact email, within 2 hours.

## Quick start

1. Pick a surface in the table.
2. Connect it. Server: \`${mcp}\`. Plugin: \`${slug}\` from \`${repo}\`. Command: [The angel command](${docs}/cli.md).
3. ${verify} From a shell: \`angel accounts\`.

## Clients

- [Claude](/claude) — Claude Code and the Claude app
- [ChatGPT](/chatgpt) — ChatGPT and Codex on the web
- [Cursor](/cursor) — Cursor's editor and agents
- [OpenClaw](/openclaw) — a remote MCP server with a token
- [Grok Bot](/grok-bot) — Grok Bot and grok.com

## Docs

Every docs page is Markdown at the same address with \`.md\`. [llms.txt](https://angelmail.io/llms.txt) is the index. [llms-full.txt](https://angelmail.io/llms-full.txt) is every docs page in one file.

- [Quickstart](${docs}/quickstart.md)
- [Connect your agent](${docs}/connect.md)
- [Tool reference](${docs}/tools.md)
- [The angel command](${docs}/cli.md)
- [Workflows](${docs}/workflows.md)
- [Recipes](${docs}/recipes.md)
- [Safety and permissions](${docs}/safety.md)
- [Troubleshooting](${docs}/troubleshooting.md)

Pricing: one plan, $11.11 a month or $77.77 the first year (then $99.99 a year). The MCP server, the command and the plugins are included. [Pricing](https://angelmail.io/#pricing).

Plugins: ${gh}.
`,
  },
  {
    file: "claude",
    title: "Claude · Angel Mail",
    description: "Connect Claude Code and the Claude app to Angel Mail: the official plugin, or the hosted MCP server, then one verify prompt.",
    md: `# Claude

Claude Code and the Claude app connect to Angel Mail over MCP at \`${mcp}\`. Sign in once. No API key.

The official plugin is \`${slug}\` from \`${repo}\`.

## Claude Code plugin

In Claude Code:

\`\`\`bash
/plugin marketplace add ${repo}
/plugin install ${slug}
\`\`\`

Then type \`/mcp\`, pick \`angel-mail\` and choose Authenticate.

## Claude Code, without the plugin

\`\`\`bash
claude mcp add --scope user --transport http angel-mail ${mcp}
\`\`\`

Then type \`/mcp\`, pick \`angel-mail\` and choose Authenticate. Put the instruction from [Connect your agent](${docs}/connect.md) in \`~/.claude/CLAUDE.md\`.

## Claude app

Settings → Connectors → Add custom connector. Name it Angel Mail. Remote MCP server URL:

\`\`\`text
${mcp}
\`\`\`

Add, then Connect and approve. It follows the account to claude.ai, the desktop app and the phone.

## Check it

${verify}

The agent calls \`list_accounts\` and returns the linked inboxes.

## Docs

- [Connect your agent](${docs}/connect.md)
- [Tool reference](${docs}/tools.md)
- [Safety](${docs}/safety.md)
- [All clients](/agent)
`,
  },
  {
    file: "chatgpt",
    title: "ChatGPT · Angel Mail",
    description: "Connect ChatGPT to Angel Mail with the hosted MCP server or the official plugin, then one verify prompt.",
    md: `# ChatGPT

ChatGPT connects to Angel Mail over MCP at \`${mcp}\`. Sign in once. No API key. The connection follows the account to the web, the phone and Codex on the web.

## Custom connector

In ChatGPT: Plugins (or Settings → Apps & Connectors → Advanced → Developer mode) → create a plugin or connector, paste the URL, choose OAuth, then Connect and approve.

\`\`\`text
${mcp}
\`\`\`

## Official plugin

Once Angel Mail is listed in ChatGPT's plugin directory, search for Angel Mail and install it. It points at the same server and includes a skill on how to use it. Approve the Angel Mail page that opens. Until then, use the custom connector above.

## Check it

${verify}

The agent calls \`list_accounts\` and returns the linked inboxes.

Codex on this computer can also add the server directly. See [Connect your agent](${docs}/connect.md).

## Docs

- [Connect your agent](${docs}/connect.md)
- [Tool reference](${docs}/tools.md)
- [Recipes](${docs}/recipes.md)
- [All clients](/agent)
`,
  },
  {
    file: "cursor",
    title: "Cursor · Angel Mail",
    description: "Connect Cursor to Angel Mail with the official plugin or a hosted MCP entry in mcp.json, then one verify prompt.",
    md: `# Cursor

Cursor connects to Angel Mail over MCP at \`${mcp}\`. Sign in once. No API key.

## MCP config

Cursor → Settings → MCP & Integrations → New MCP server (it opens \`~/.cursor/mcp.json\`). Add:

\`\`\`json
{
  "mcpServers": {
    "angel-mail": {
      "url": "${mcp}"
    }
  }
}
\`\`\`

Save. Click Connect (or Login) and approve the Angel Mail page. Put the instruction from [Connect your agent](${docs}/connect.md) in Cursor's rules.

## Check it

${verify}

The agent calls \`list_accounts\` and returns the linked inboxes.

## Docs

- [Connect your agent](${docs}/connect.md)
- [Tool reference](${docs}/tools.md)
- [The angel command](${docs}/cli.md)
- [All clients](/agent)

Once Angel Mail is listed in Cursor's Marketplace, the plugin (\`${slug}\`, the same server plus a skill) installs from Cursor's plugins. Until then, use the MCP config above.
`,
  },
  {
    file: "openclaw",
    title: "OpenClaw · Angel Mail",
    description: "Connect OpenClaw to Angel Mail as a remote MCP server with a token, then one verify prompt.",
    md: `# OpenClaw

OpenClaw connects to Angel Mail as a remote MCP server (Streamable HTTP) at \`${mcp}\`, with a token in the header.

## Get a token

Angel Mail → Settings → AI connections → OpenClaw → Create a token. Give it a name you'll recognise: that name is what Agent drafts and Agent proposals show. It works only for your Angel Mail account and only until you revoke it there.

## Add the server

On the computer that runs OpenClaw:

\`\`\`bash
openclaw mcp set angel-mail '{"url":"${mcp}","transport":"streamable-http","headers":{"Authorization":"Bearer smt_YOUR_TOKEN"}}'
openclaw mcp doctor angel-mail --probe
\`\`\`

Replace \`smt_YOUR_TOKEN\` with the token. Then add the instruction from [Connect your agent](${docs}/connect.md) to OpenClaw's instructions.

A token rather than OpenClaw's OAuth sign-in: OpenClaw signs in through its gateway's own address, and Angel Mail lets only the apps it lists, and agents on the same computer, sign in.

## Check it

${verify}

The agent calls \`list_accounts\` and returns the linked inboxes.

## Docs

- [Connect your agent](${docs}/connect.md)
- [Tool reference](${docs}/tools.md)
- [Safety](${docs}/safety.md)
- [All clients](/agent)
`,
  },
  {
    file: "grok-bot",
    title: "Grok Bot · Angel Mail",
    description: "Connect Grok Bot and grok.com to Angel Mail with a custom MCP server or the official plugin, then one verify prompt.",
    md: `# Grok Bot

Grok Bot and grok.com connect to Angel Mail over MCP at \`${mcp}\`. Sign in once. No API key.

## Custom MCP

In Grok Bot: Connect Apps → Add a custom MCP, paste the URL as the Server URL, then approve the Angel Mail page and keep the name Grok Bot.

\`\`\`text
${mcp}
\`\`\`

Add the instruction from [Connect your agent](${docs}/connect.md) to the server's custom instructions.

## grok.com

grok.com/connectors → New Connector → Custom, paste the same URL, then approve.

## Plugin

Grok Bot installs plugins from Cursor's Marketplace. Once Angel Mail is listed there, install it from Grok Bot's Plugins page (\`${slug}\`, the same server plus a skill). Until then, use the custom MCP above.

## Shell

For a Grok session that runs commands instead of MCP, use [the angel command](${docs}/cli.md) with a token.

## Check it

${verify}

The agent calls \`list_accounts\` and returns the linked inboxes. From a shell, \`angel accounts\` prints the same list.

## Docs

- [Connect your agent](${docs}/connect.md)
- [The angel command](${docs}/cli.md)
- [Tool reference](${docs}/tools.md)
- [All clients](/agent)
`,
  },
];

function hubHtml(page, md) {
  const { html } = render(md, { link: (href) => href });
  return `<!doctype html>
<!-- Built by scripts/agent-docs/build.mjs from scripts/agent-docs/hub.mjs. Edit that file, then run npm run docs:agents. -->
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(page.title)}</title>
  <meta name="description" content="${escapeHtml(page.description)}">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/style.css">
  <link rel="stylesheet" href="/docs.css">
  <link rel="alternate" type="text/markdown" href="/${page.file}.md" title="This page as Markdown">
  <link rel="help" href="/llms.txt" title="Angel Mail for agents">
  <script src="/docs.js" defer></script>
  <script src="/ads.js" defer></script>
</head>
<body class="docs">
  <a class="skip" href="#content">Skip to the page</a>
  <header class="top">
    <div class="wrap docs-wrap">
      <a class="brand" href="/"><img src="/icon.svg" alt="">Angel Mail</a>
      <nav>
        <a href="/docs">Docs</a>
        <a href="/agent">Agents</a>
        <a href="/llms.txt">llms.txt</a>
        <a href="https://app.angelmail.io">Sign in</a>
      </nav>
    </div>
  </header>
  <main class="wrap docs-wrap docs-main docs-body" id="content">
${html}
    <p class="docs-source">For agents: this page as <a href="/${page.file}.md">Markdown</a>. The index is <a href="/llms.txt">llms.txt</a>; every docs page is in <a href="/llms-full.txt">llms-full.txt</a>.</p>
  </main>
  <footer>
    <div class="wrap docs-wrap">
      <a href="/">Angel Mail</a>
      <a href="/agent">Agents</a>
      <a href="/docs">Docs</a>
      <a href="/privacy">Privacy</a>
      <a href="/terms">Terms</a>
    </div>
  </footer>
</body>
</html>
`;
}

// { relative path: text }, same shape as scripts/agent-docs/build.mjs outputs().
export function hubFiles() {
  const files = {};
  for (const page of HUBS) {
    const md = page.md.trim() + "\n";
    files[join(SITE, `${page.file}.md`)] = md;
    files[join(SITE, `${page.file}.html`)] = hubHtml(page, md);
  }
  return files;
}
