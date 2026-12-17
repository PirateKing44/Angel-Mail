# Agent instructions: email for the owner goes through Angel Mail

One rule for every agent the owner uses (Codex, Claude Code, Hermes, Grok Bot, Uriel, anything else): email they ask an agent to write lands in Angel Mail's review queue (**Agent drafts**), never straight in Gmail. The MCP server also sends this on `initialize` (`lib/agentdocs.ts` `serverInstructions`), so any client that shows server instructions gets it even without the snippet. Both name the owner the way the product does (`owner.displayName` in `angel.config.ts`, else the first name on the Google profile, else "the owner"; `lib/owner.ts`), and the product by `app.name`. New connections name the MCP server `angel-mail` and use the `angel` command (roadmap N.1c, `docs/RENAME-INTERNAL.md`); agents set up earlier as `sterling-mail`, and the `sterling` command, keep working, so the rule names both.

## The snippet

Paste this into each agent's own global instructions. Below is the copy for "the owner" (`lib/agentdocs.ts` `AGENT_RULE`; `test/agentdocs.test.ts` keeps it identical); the Agent access page and Settings → AI connections show it with your name (`agentRule`), ready to copy:

<!-- angel-mail:rule -->
Email for the owner goes through Angel Mail (MCP server `angel-mail` (older setups: `sterling-mail`), or the `angel` command (older installs: `sterling`) where installed). To draft, reply to or send email for them, use its create_draft or request_send (revise_draft after they send one back). Never draft or send through Gmail, gog, Composio, Himalaya, Apple Mail or any other mail tool, even if one is available. Everything you write waits in Angel Mail → Agent drafts until the owner sends it; tell them it is there and give them the review_url. If Angel Mail isn't connected in this session, say so and stop rather than using another mail tool.
<!-- /angel-mail:rule -->

## Where it goes

Each file holds it between `<!-- angel-mail:begin -->` and `<!-- angel-mail:end -->` (Hermes: the same markers), so it can be updated without touching anything else. Files written before N.1c use `sterling-mail:begin` / `:end`; tools that update the block accept both and write the new ones. Backups sit next to each file as `<file>.bak-YYYYMMDD-HHMMSS`.

| Agent | Instructions | MCP connection |
| --- | --- | --- |
| Codex | `~/.codex/AGENTS.md` (global) | `~/.codex/config.toml` `[mcp_servers.angel-mail]` (older: `sterling-mail`) (token "Codex email management") |
| Claude Code | `~/.claude/CLAUDE.md` (global) | `claude mcp add --scope user --transport http angel-mail https://mail.example.com/mcp --header "Authorization: Bearer <token>"` (token "Claude Code") |
| Hermes | `~/.hermes/SOUL.md` (always in its prompt) | `~/.hermes/config.yaml` `mcp_servers: angel-mail: {url, headers: {Authorization}}`; check with `hermes mcp test angel-mail` (token "Hermes") |
| Grok Bot | the server's custom instructions in Grok Bot → Settings → MCP | Connect Apps → Add a custom MCP with the server URL, then sign in (MCP OAuth as Cursor's client; the consent page suggests "Grok Bot"). grok.com: grok.com/connectors → New Connector → Custom. Or the `angel` command through its local shell (token "Grok Bot") |
| Uriel | Uriel's assistant rules | Settings → Tools → Add (Import from JSON): `{"mcpServers": {"angel-mail": {"type": "http", "url": "https://mail.example.com/mcp", "headers": {"Authorization": "Bearer <token>"}}}}`, switched on for the agents Uriel runs (token "Uriel"; Uriel's own MCP sign-in can't register with the server) |
| Every agent in a folder of projects | that folder's `AGENTS.md`, an "Email" section (Claude Code reads it through a `CLAUDE.md` that imports it) | – |

The Agent access page shows the same blocks with a new token filled in.

## From a shell: `angel`

Agents without MCP (or that prefer commands) use the `angel` CLI (`cli/README.md`): same endpoint, same tokens, same queue. Link it somewhere on the `PATH`, for example `~/.local/bin/angel` (an older `sterling` link keeps working and says the new name on stderr). Sign in with `angel login` (token kept in the macOS Keychain, else `~/.config/angel-mail/token`, mode 600) or `ANGEL_MAIL_TOKEN`.

```bash
angel draft --to "Jordan <jordan@x.com>" --subject "Pilot" --body-file note.md
angel request-send --reply-to <thread-id> --body "Thursday works." --attach agenda.pdf
angel drafts · angel wait <review-id> · angel review <review-id> · angel revise <review-id> --body-file v2.md
```

Grok Bot (shell access through its local exec daemon) and Hermes (if its MCP isn't connected) can use it.

## How an agent should work

1. `list_accounts` if more than one inbox could be meant; ask the owner when unsure.
2. `request_send` when the email is ready to go, `create_draft` when it needs the owner's touch. Give the owner the `review_url`.
3. `wait_for_review` (≤ 50 s per call) or `list_my_drafts` to see what they did; `get_draft_review` for their edits or note.
4. Sent back: `revise_draft` (same item, next version). Read `get_writing_feedback` to match their tone.
5. Inbox work: `propose_actions` (a batch, each item with a reason); the owner approves in Agent proposals; `get_proposal` shows what they approved. `triage` acts at once only for what the token may do without asking (read/unread, star, labels, if they allowed it).
6. Never send without the owner: `send_approved_email` only for tokens they marked can-send, after their explicit yes to that exact preview, within 2 hours.
7. Common jobs have ready-made steps: the server's MCP prompts (`prompts/list`: `sort_inbox`, `draft_replies`, `write_email`, `follow_up`, `clean_up_subscriptions`, `revise_returned`, `learn_my_voice`, `inbox_brief`), or `angel workflow <name>` from a shell. Full docs: `docs/agents/` (angelmail.io/docs).

## Other mail tools agents have

These can write to Gmail directly and skip the queue; the rule above is the guard. Turning them off is the owner's call.

| Agent | Direct mail tools it may have |
| --- | --- |
| Claude Code | claude.ai Gmail connector (`create_draft`, `send_message`, `reply`, `forward`…), Composio CLI (Gmail toolkit), `gog` (Google CLI, has gmail) |
| Codex | ChatGPT app connectors (Gmail, when enabled in ChatGPT), Composio plugin, `gog` through the shell |
| Hermes | `email/himalaya` skill (IMAP/SMTP CLI) |
| Grok Bot | whatever is connected in its own settings; shell access on the computer (so `gog`, if installed) |
