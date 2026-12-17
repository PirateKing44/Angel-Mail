// The one instruction every agent gets about the owner's email (handoff 03), and the setup blocks the
// Agent access page shows per agent. Pure and shared: the MCP server sends serverInstructions() on
// initialize, AgentAccess shows agentRule() with the owner's name, and docs/agent-instructions.md
// carries AGENT_RULE (the rule for "the owner") word for word (a test checks it). The text uses the
// markers lib/brand.ts fill() replaces; it names the owner and then says they/them.
import { APP_NAME, DEFAULT_APP_NAME, OWNER_FALLBACK, fill, type Names } from "./brand.ts";
import { WORKFLOWS } from "./agentprompts.ts";
import { CLOUD_MCP_URL, PLUGINS_REPO, PLUGIN_NAME } from "./plugins.ts";

// The agent docs (docs/agents/, published at angelmail.io/docs by scripts/agent-docs.mjs, with
// llms.txt beside them for agents to read).
export const DOCS_URL = "https://angelmail.io/docs";

// The MCP server key new connections use is `angel-mail` (roadmap N.1c step 1, docs/RENAME-INTERNAL.md);
// agents set up earlier know it as `sterling-mail` and keep working, so the rule names both. The same
// holds for the command: `angel`, and `sterling` on older installs.
export const MCP_KEY = "angel-mail";
export const OLD_MCP_KEY = "sterling-mail";
const RULE = "Email for {owner} goes through {app} (MCP server `angel-mail` (older setups: `sterling-mail`), or the `angel` command (older installs: `sterling`) where installed). To draft, reply to or send email for them, use its create_draft or request_send (revise_draft after they send one back). Never draft or send through Gmail, gog, Composio, Himalaya, Apple Mail or any other mail tool, even if one is available. Everything you write waits in {app} → Agent drafts until {owner} sends it; tell them it is there and give them the review_url. If {app} isn't connected in this session, say so and stop rather than using another mail tool.";

// For each agent's own instruction file (~/.codex/AGENTS.md, ~/.claude/CLAUDE.md, Hermes SOUL.md…),
// with the owner's name (lib/owner.ts ownerName).
export function agentRule(owner: string, app = APP_NAME): string {
  return fill(RULE, { owner, app });
}

// The rule as docs/agent-instructions.md prints it: for "the owner", under the default name.
export const AGENT_RULE = agentRule(OWNER_FALLBACK, DEFAULT_APP_NAME);

// Sent to every MCP client on initialize (app/mcp/route.ts). On a self-hosted server the owner's own
// agents are told to keep every email for them on this server (STRICT); the cloud, listed in the
// Claude, ChatGPT and Cursor directories (roadmap PL.1), says what the tools do and leaves other tools
// alone, since the directories refuse a server that steers the model away from other tools. The rule
// itself still reaches an owner's agents through their own instruction files (agentRule).
const STRICT = "Drafting or sending email for {owner}: always use this server (create_draft, request_send, revise_draft). Never use another Gmail or email tool for it. Everything you write goes to {owner}'s review queue (Agent drafts) as a Gmail draft labelled with your name; nothing is sent until they press Send.";
const LISTED = "Drafting or sending email for {owner} with this server: create_draft, request_send and revise_draft put it in {owner}'s review queue (Agent drafts) as a Gmail draft labelled with your name; nothing is sent until they press Send.";
const instructions = (drafting: string) => [
  "{app}: {owner}'s email across their linked inboxes. Read, search and triage freely.",
  drafting,
  "Use request_send when you think the email is ready to go, create_draft when it needs {owner}'s touch. Both return review_url: give it to {owner}.",
  "After {owner} acts, list_my_drafts and get_draft_review show what they did (sent, their edits, or their note if they sent it back). To wait for them, call wait_for_review (up to 50 s per call) instead of polling. If they sent it back, revise_draft replaces it in the queue as the next version; read get_writing_feedback to match how they edit.",
  "If send_approved_email is available, call it only after showing {owner} the full preview from request_send and getting their explicit yes for that exact email, within 2 hours.",
  "Inbox work (archive, unsubscribe, remind, star, label, or a reply with its text): send a batch with propose_actions (each item with a one-line reason); {owner} approves in Agent proposals, item by item, and replies become drafts in Agent drafts. For a scheduled inbox pass, read triage_candidates first and set auto_run. triage only acts at once for what this token may do without asking; otherwise it becomes a proposal. get_proposal shows what they approved.",
  "Attachments: 25 MB in total (Gmail's limit); pass a public https url or small files as content_base64.",
  "Several inboxes are linked: call list_accounts and pass `account`; if it isn't clear which inbox the email should come from, ask {owner}.",
  "Unsubscribes {owner} asked for that need a button pressed wait in list_unsubscribe_queue; work through them with a browser when asked.",
  `Ready-made workflows are this server's prompts (prompts/list): ${WORKFLOWS.map((w) => w.name).join(", ")}.`,
  `Documentation for agents: ${DOCS_URL} (${DOCS_URL.replace(/\/docs$/, "")}/llms.txt).`,
].join(" ");

export function serverInstructions(n: Names, opts: { listed?: boolean } = {}): string {
  return fill(instructions(opts.listed ? LISTED : STRICT), n);
}

// The plugins (roadmap PL.1) live in the public repo PLUGINS_REPO (lib/plugins.ts) and connect to the
// hosted cloud's server, CLOUD_MCP_URL, so their blocks are offered only on that server: anywhere else
// a plugin would connect the agent to the wrong server, and the direct blocks below do the job. The
// older personal repo sterling-mail-plugins is no longer offered; plugins installed from it keep working.
const plugin = `${PLUGIN_NAME}@${PLUGIN_NAME}`;

export type AgentSetup = {
  id: string;
  name: string;
  steps: string;
  code: string;
  codeLabel: string;
  signIn?: boolean;
  // One line on the docs page, after the block, so each client can be checked the same way
  // (scripts/agent-docs/build.mjs; without one it says to ask the agent to list the linked inboxes).
  verify?: string;
};

// What to paste where, per agent. `token` is the new token (or a placeholder before one is made); the
// sign-in blocks (signIn) need none: the app opens the server's sign-in page once and keeps a
// refresh token, so every new chat is already connected.
export function agentSetups(base: string, token: string): AgentSetup[] {
  const url = `${base}/mcp`;
  const plugins = url === CLOUD_MCP_URL ? pluginSetups() : [];
  return [
    {
      id: "codex",
      name: "Codex",
      signIn: true,
      steps:
        "Once per Mac (the Codex app, CLI and IDE share it). In the Codex app: Settings → MCP servers → Add server → Streamable HTTP, name angel-mail, the URL below, Save, then Authenticate and Connect in the page that opens. Or run the lines below in Terminal. The first line removes an older entry (sterling-mail, or one with a pasted token), so Codex has the server once.",
      codeLabel: "Terminal",
      code: `codex mcp remove ${OLD_MCP_KEY}
codex mcp add ${MCP_KEY} --url ${url}
codex mcp login ${MCP_KEY}`,
    },
    {
      id: "chatgpt",
      name: "ChatGPT & Codex web",
      signIn: true,
      steps:
        "Once per ChatGPT account; it follows you to the web, the phone and Codex cloud. In ChatGPT: Plugins (or Settings → Apps & Connectors → Advanced → Developer mode) → create a plugin or connector, paste the URL below, choose OAuth, then Connect and approve in the page that opens.",
      codeLabel: "MCP server URL",
      code: url,
    },
    {
      id: "claude",
      name: "Claude Code",
      signIn: true,
      steps: "Once per Mac. Run the lines below (the first removes an older sterling-mail entry, so Claude Code has the server once), then in Claude Code type /mcp, pick angel-mail and choose Authenticate. Then put the instruction below in ~/.claude/CLAUDE.md.",
      codeLabel: "Terminal",
      code: `claude mcp remove --scope user ${OLD_MCP_KEY}
claude mcp add --scope user --transport http ${MCP_KEY} ${url}`,
    },
    {
      id: "claude-app",
      name: "Claude app",
      signIn: true,
      steps: `Once per Claude account; it follows you to claude.ai, the desktop app and the phone. Settings → Connectors → Add custom connector, name ${APP_NAME}, the URL below, Add, then Connect and approve.`,
      codeLabel: "Remote MCP server URL",
      code: url,
    },
    {
      id: "hermes",
      name: "Hermes",
      signIn: true,
      steps: "Once per Mac. Run the lines below (the first removes an older sterling-mail entry, or one with a pasted token); Hermes opens the sign-in page. Check with `hermes mcp test angel-mail`, then put the instruction below in ~/.hermes/SOUL.md.",
      codeLabel: "Terminal",
      code: `hermes mcp remove ${OLD_MCP_KEY}
hermes mcp add ${MCP_KEY} --url ${url} --auth oauth`,
    },
    {
      id: "gemini",
      name: "Gemini CLI",
      signIn: true,
      steps: "Once per Mac. Run the lines below (the first removes an older sterling-mail entry), then in Gemini CLI type /mcp auth angel-mail and approve the sign-in page it opens. Then put the instruction below in ~/.gemini/GEMINI.md.",
      codeLabel: "Terminal",
      code: `gemini mcp remove --scope user ${OLD_MCP_KEY}
gemini mcp add --scope user --transport http ${MCP_KEY} ${url}`,
    },
    {
      id: "grok",
      name: "Grok Bot",
      signIn: true,
      // Grok Bot signs in as Cursor's client (lib/oauth.ts lets its callbacks through and suggests the
      // name Grok Bot on the consent page).
      steps: `Once per Grok account. In Grok Bot: Connect Apps → Add a custom MCP, paste the URL below as the Server URL (or ask Grok Bot in a chat to add it), then approve the ${APP_NAME} page that opens and keep the name Grok Bot. Grok finds the tools by itself. Then add the instruction below to the server's custom instructions in Grok Bot.`,
      codeLabel: "MCP server URL",
      code: url,
    },
    {
      id: "grok-web",
      name: "grok.com",
      signIn: true,
      steps: `Once per Grok account, for Grok on the web and in its apps. grok.com/connectors → New Connector → Custom, paste the URL below, then approve the ${APP_NAME} page that opens. Then add the instruction below to Grok's custom instructions.`,
      codeLabel: "Connector URL",
      code: url,
    },
    {
      id: "cursor",
      name: "Cursor",
      signIn: true,
      steps: `Once per computer. Cursor → Settings → MCP & Integrations → New MCP server (it opens ~/.cursor/mcp.json), add the block below and save. Cursor shows the server as needing sign-in: click Connect (or Login) and approve the ${APP_NAME} page that opens; it comes back to Cursor by itself. Then put the instruction below in Cursor's rules (Settings → Rules).`,
      codeLabel: "~/.cursor/mcp.json",
      code: JSON.stringify({ mcpServers: { [MCP_KEY]: { url } } }, null, 2),
    },
    {
      id: "vscode",
      name: "VS Code",
      signIn: true,
      steps: `Once per computer, for VS Code's agent mode (and Copilot). Run the line below, then start the server in VS Code (MCP: List Servers → ${MCP_KEY} → Start) and allow the sign-in it asks for. Windsurf signs in the same way; any other editor connects with a token (Any other MCP client).`,
      codeLabel: "Terminal",
      code: `code --add-mcp '${JSON.stringify({ name: MCP_KEY, type: "http", url })}'`,
    },
    {
      id: "uriel",
      name: "Uriel",
      // Uriel's own MCP sign-in uses a fixed client id and never registers, so it connects with a token
      // in the header (an http server in Uriel's Tools settings, handed to the agents it runs).
      steps: `Once per Uriel. Create a token below, then in Uriel: Settings → Tools → Add (Import from JSON), paste the block below and save. Switch it on for the agents that should work in your mail (Claude Code, Codex and the others Uriel runs). A Uriel chat can add it for you too: give it the block and ask it to add the MCP server. Then put the instruction below in Uriel's assistant rules.`,
      codeLabel: "Import from JSON",
      code: JSON.stringify({ mcpServers: { [MCP_KEY]: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2),
    },
    {
      id: "openclaw",
      name: "OpenClaw",
      // OpenClaw's own MCP OAuth returns to the gateway's public origin, which lib/oauth.ts only lets
      // through on this computer (loopback), so it connects with a token in the header, like Uriel.
      steps: `Once per OpenClaw gateway. Create a token below, then run the lines below on the computer that runs OpenClaw: they add ${APP_NAME} as a remote MCP server (Streamable HTTP) with the token in its header and check it. Then add the instruction below to OpenClaw's instructions.`,
      codeLabel: "Terminal",
      code: `openclaw mcp set ${MCP_KEY} '${JSON.stringify({ url, transport: "streamable-http", headers: { Authorization: `Bearer ${token}` } })}'
openclaw mcp doctor ${MCP_KEY} --probe`,
    },
    {
      id: "shell",
      name: "Shell (angel)",
      steps: `For agents that run commands instead of MCP (scripts, cron). Install once: ln -sf <${APP_NAME} clone>/cli/angel.mjs ~/.local/bin/angel (an older sterling link keeps working). Then sign in once with the token (kept in the macOS Keychain, or ~/.config/angel-mail/token elsewhere), and add the instruction below to the agent.`,
      codeLabel: "Terminal",
      verify: "Run `angel accounts`. It lists the linked inboxes.",
      code: `angel login   # paste ${token}\nangel draft --to someone@example.com --subject "Hello" --body-file note.md\nangel drafts`,
    },
    ...plugins,
    {
      id: "generic",
      name: "Any other MCP client",
      steps: `Streamable HTTP, one JSON-RPC message per POST (no SSE stream needed). Sign-in is only for the apps listed here and agents on this computer; any other app or device connects with a token of its own: Create a token below, give it a name you'll recognise, and put the URL and header in the app's MCP settings. The token works only for this server and only until you revoke it here; its name is what you'll see in Agent drafts.`,
      codeLabel: "URL and header",
      code: `${url}\nAuthorization: Bearer ${token}`,
    },
  ];
}

// Claude Code and Codex install the plugin from the repo's marketplaces (each brings the server, with
// sign-in, and the skill). Grok Bot takes plugins only from Cursor's Marketplace, which lists one after
// a review: until then Grok Bot connects as a custom connector (the grok block).
function pluginSetups(): AgentSetup[] {
  return [
    {
      id: "claude-plugin",
      name: "Claude Code plugin",
      signIn: true,
      steps: `On any computer, in Claude Code: add the ${APP_NAME} marketplace once and install the plugin (it brings the server and a skill on how to use it). Then type /mcp, pick ${PLUGIN_NAME} and choose Authenticate. Then put the instruction below in ~/.claude/CLAUDE.md.`,
      codeLabel: "In Claude Code",
      code: `/plugin marketplace add ${PLUGINS_REPO}
/plugin install ${plugin}`,
    },
    {
      id: "codex-plugin",
      name: "Codex plugin",
      signIn: true,
      steps: `On any computer: add the ${APP_NAME} marketplace once and install the plugin (the server and a skill on how to use it). Codex opens the sign-in page the first time; approve it.`,
      codeLabel: "Terminal",
      code: `codex plugin marketplace add ${PLUGINS_REPO}
codex plugin add ${plugin}`,
    },
  ];
}

// Settings → AI connections lists these agents by name, each with its setup blocks above and the
// connections that are its own (matched on the label the owner gave it or the name the app signed in
// with). Connections that match none are listed under "Other apps".
// `local`: the Mac app can set it up in one click (desktop/agents.mjs has the same ids).
export type AgentApp = { id: string; name: string; about: string; setups: string[]; match: RegExp; local?: boolean };
export const AGENT_APPS: AgentApp[] = [
  { id: "codex", name: "Codex", about: "The Codex app, CLI and IDE, and ChatGPT", setups: ["codex", "chatgpt", "codex-plugin"], match: /codex|chatgpt|openai/i, local: true },
  { id: "claude", name: "Claude", about: "Claude Code and the Claude app", setups: ["claude", "claude-app", "claude-plugin"], match: /claude|anthropic/i, local: true },
  { id: "grok", name: "Grok Bot", about: "Grok Bot and grok.com, as a connected app (or the angel command)", setups: ["grok", "grok-web", "shell"], match: /grok|xai/i },
  { id: "cursor", name: "Cursor", about: "Cursor's editor and agents, VS Code and Windsurf; any other app with a token", setups: ["cursor", "vscode", "generic"], match: /cursor|vs ?code|copilot|windsurf|zed/i },
  { id: "uriel", name: "Uriel", about: "Your Uriel workspace and the agents it runs, with a token", setups: ["uriel"], match: /uriel|aionui/i },
  { id: "hermes", name: "Hermes", about: "The Hermes agent on your Mac", setups: ["hermes"], match: /hermes|nous/i, local: true },
  { id: "google", name: "Google Gemini CLI", about: "Google's Gemini CLI agent", setups: ["gemini"], match: /gemini|google/i, local: true },
  { id: "openclaw", name: "OpenClaw", about: "The OpenClaw agent, as a remote MCP server with a token", setups: ["openclaw"], match: /openclaw|clawhub/i },
];

export function agentOf(t: { label: string; clientName?: string }): string | null {
  const text = `${t.label} ${t.clientName || ""}`;
  return AGENT_APPS.find((a) => a.match.test(text))?.id || null;
}
