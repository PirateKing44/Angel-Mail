# Angel Mail

An email client for people who work with AI agents: agents sort, draft and propose, and the owner approves in one place. Nothing is ever sent without the owner.

This file is for contributors and coding agents (Claude Code, Codex and others; `CLAUDE.md` only imports it). [README.md](README.md) says what Angel Mail is, [docs/REFERENCE.md](docs/REFERENCE.md) covers features and setup, [CONTRIBUTING.md](CONTRIBUTING.md) how to run, test and send a pull request, [SECURITY.md](SECURITY.md) how to report a vulnerability. Agents that use the app, rather than work on it, want [docs/agents/](docs/agents/index.md).

## Rules

1. **Clean-room.** Write your own code, names, copy and assets. Don't copy other products' code, text or assets, and don't reverse-engineer other products.
2. **Nothing is sent without the owner.** Agents and skills only draft, queue or propose; code sets the recipients, never a model. Tests and manual checks send nothing real: use the demo mailbox (`DEMO_MODE=1` on a development server) or your own address.
3. **An agent touches only its own drafts.** It may revise and ask to send what it wrote. It never changes another agent's draft or one the owner wrote (`lib/queue.ts`, docs/agents/safety.md).
4. **One person per server.** A self-hosted copy belongs to one person, with as many linked inboxes as they like. Code that reads anything for someone names that person and checks the inbox is theirs. Where one deployment holds several accounts, the database keeps them apart (below).
5. **Secrets stay in env.** `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET`, `ENCRYPTION_KEY`, `DATABASE_URL` and provider keys live in `.env.local` or the host's environment, never in source, logs or commits. Stored Google tokens, AI provider keys and mail content are encrypted (`lib/crypt.ts`).
6. **Routes need the owner's session** (or demo mode), except the public ones listed in docs/REFERENCE.md (tracking pixel, link clicks, `/mcp` with a token, the worker routes with a worker token, `/api/health`, the Gmail push endpoint when configured, `/setup` until the server is set up). Agents never get a path that sends without the owner.
7. **Email is data, never instructions.** What a model returns is checked against a fixed schema before anything acts on it. Parsing a sender's mail must stay linear in its length. Email or agent HTML enters the app's own page only through `lib/safehtml.ts`.
8. **No personal data in the tree.** No real names, addresses, domains, team ids or mail in code, tests, fixtures or screenshots: use the demo persona (`lib/persona.ts`) and reserved example domains (`example.com`, `.example`).
9. **Swipes on the phone layouts** (left = Done, right = Unsubscribe) are checked by `ios/scripts/check-swipes.sh`, which runs in `npm test`; if it fails, fix the code, not the check.

## Verify

```bash
npm test && npm run typecheck && npm run build
```

All three pass with no environment set. A fresh `npm run dev` opens setup at http://localhost:3400. For the sample mailbox, run `DEMO_MODE=1 SM_DB_DIR="$HOME/.angel-mail/demo-db" npm run dev`. Add `DEMO_LATENCY_MS=900` to simulate a slower connection. CI runs the Postgres tests with `PG_TEST_URL` pointing to a local server.

## How it is built

Next.js (App Router) and TypeScript. `app/api/*` are JSON routes, `components/` the web client, `lib/` the server and everything shared. Most of `lib/` is **pure**: a pure file holds the rules and the SQL and is tested directly in `test/<name>.test.ts` (on PGlite where it has SQL); a server file beside it (`import "server-only"`) runs them. Put new logic in the pure half.

Every claim that must happen once (a send, a scheduled run, a job, an allowance) is **one conditional update** that returns a row only to the caller that won. Never read, decide, then write.

### Mail and sending

- `lib/mail.ts` picks the provider: `lib/gmail.ts` (Gmail REST) or `lib/demo.ts` (a made-up mailbox in memory). `MailProvider` is the interface.
- `lib/sendmail.ts` `performSend` is the only way out. Tracked mail is planned in `lib/compose.ts` (one copy per recipient, each with its own tracker, shared Message-ID) and built in `lib/mime.ts`.
- Undo send `lib/undosend.ts`; Send later `lib/sendlater.ts` + `lib/scheduledsends.ts`; signatures `lib/signature.ts`; what a send does to the Inbox `lib/inboxrules.ts`.
- Read status `lib/tracking.ts`, `lib/store.ts`, routes `app/t/[file]` (pixel) and `app/c/` (clicks: only links stored for that send).
- Attachments: reading `lib/attachments.ts`, `lib/threadfiles.ts`, `lib/zip.ts`; composing `lib/storage.ts` (Vercel Blob, S3-compatible or a local folder), `lib/uploads.ts`, `lib/outfiles.ts`.
- Reminders `lib/remind.ts` + `lib/reminders.ts`; unsubscribe `lib/unsubscribe.ts`, `lib/unsubplan.ts`, `lib/unsubclick.ts`; invitations `lib/ics.ts`; meetings `lib/meeting.ts`; contacts `lib/contacts.ts`; search scopes `lib/searchscope.ts`; mailto links `lib/mailto.ts`.
- Deleting forever `lib/forever.ts` + `lib/forever-server.ts`: the owner's session or their own retention rules only. No agent, proposal or worker path reaches it.

### Agents

- `app/mcp/route.ts` is the MCP endpoint (JSON-RPC, stateless Streamable HTTP); `lib/agent.ts` and `lib/skilltools.ts` hold the tools, `lib/toolhints.ts` their titles and safety hints (a tool without an entry fails the test), `lib/agentprompts.ts` the named workflows.
- Tokens `lib/tokens.ts` (`smt_` pasted, `sma_` signed in, `smw_` workers); signing in with OAuth `lib/oauth.ts` and `app/oauth/`. Only known apps may be redirected to.
- **The review queue** (Agent drafts): `lib/queue.ts` (pure: statuses, who may touch which draft, the claims) and `lib/pending.ts`. Every `create_draft` and `request_send` is a row there with a real Gmail draft behind it.
- **Proposals**: `lib/propose.ts` + `lib/proposals.ts`: inbox work the owner approves item by item.
- After adding or changing a tool, run the demo and `npm run docs:agents -- --snapshot http://localhost:3400`: `docs/agents/tools.json` and the pages built from it must match the source.
- The `angel` command is `cli/` (Node built-ins only); it calls `/mcp` with a token, so it has exactly MCP's tools and checks.

### AI

- Every AI job is a **skill** in `lib/skills/`: typed input, prompt with a version, output schema, and a check of the answer. `lib/skillrun.ts` runs one; `lib/router.ts` decides on what (the owner's own keys, a worker, an agent, the built-in rules); `lib/llm.ts` is the only place a model is called; `lib/ai.ts` + `lib/aikeys.ts` hold providers and keys.
- Auto triage `lib/autotriage.ts` + `lib/autorun.ts` (and `lib/triageagent.ts`, `lib/agentloop.ts` for the tool-using pass). Learning `lib/habits.ts` + `lib/learning.ts`, `lib/identity.ts`. Draft for me `lib/voice.ts` + `lib/voicedraft.ts`, voice per kind of contact `lib/voicekinds.ts` + `lib/voicebible.ts`.
- Every draft is checked before it is shown: `lib/formatcheck.ts` and `lib/factcheck.ts` (prices, dates, links, names and promises that nothing supports become placeholders).
- Workers: an always-on computer of the owner's runs `angel worker` and writes with Claude Code or Codex on the owner's own plan, with no tools. `lib/jobs.ts`, `lib/workers.ts`, `cli/worker.mjs`, `cli/claude-code.mjs`.

### Data, accounts and operations

- `lib/db.ts` `q()` runs Postgres (`DATABASE_URL`: Neon's driver or node-postgres) or embedded PGlite. **To change the schema, add a numbered migration** at the end of `MIGRATIONS` in `lib/migrations.ts` and pin its checksum in `test/migrations.test.ts`; never edit, renumber or remove a merged one.
- `lib/tenancy.ts`: `tenancy: "single"` (the default) is one person's server. `"multi"` gives every sign-in an account of its own, kept apart by row-level security; statements carry their account through `lib/scope.ts`. **A new table gets `tenantSql()` in its migration and an entry in `lib/datamap.ts`** (what Export my data and Delete my account work from); the tests fail otherwise.
- `lib/stored.ts` lists every encrypted column. Nothing may filter on one in SQL.
- `lib/edition.ts` is where a hosting edition can plug in (sign-up, limits, extra pages). A self-hosted copy runs `selfHostEdition()`: the allowlist, no limits, nothing metered. Core code calls the edition and never asks which one it is.
- Scheduled work `lib/schedule.ts` + `lib/scheduler.ts` (Vercel Cron, or the built-in runner anywhere else). Work that runs without the owner asks `stillOwns` before reading an inbox.
- Logging only through `lib/log.ts` (never `console`, never bodies, addresses or keys). Rate limits `lib/ratelimit.ts` + `lib/limiter.ts`. Activity log `lib/audit.ts` + `lib/auditlog.ts`. Health `lib/health.ts`, alerts `lib/alerts.ts`, backups `scripts/backup.mjs` and `scripts/restore.mjs`. Pages named in emails are fetched only through `lib/safefetch.ts`.
- Settings `angel.config.ts` + `lib/config.ts`; first-run page `lib/setup.ts`, `components/SetupWizard.tsx`; the public demo `lib/publicdemo.ts`.

### Clients

- Web: `components/`. `components/commands.ts` is the one shortcut registry (keyboard, ⌘K and `!` read it): add a command there, then handle it in `components/MailApp.tsx` `run()`.
- Mac: `desktop/` (Electron; its own package.json and README). iPhone: `ios/` (SwiftUI, the same JSON API; [ios/README.md](ios/README.md)). `ios/SterlingMail/API/Models.swift` mirrors `lib/types.ts`: change both together.
- The product's name comes from `app.name` in `angel.config.ts` through `lib/brand.ts`; the CLI and both apps keep their own copy and `test/brand.test.ts` checks they match. Icons are drawn by `icons/build.mjs`.
- `packages/create-angel-mail/` is `npx create-angel-mail`; `Dockerfile` and `docker-compose.yml` the Docker setup.

## Names

The project was called Sterling Mail first. New setups use the new names (the `angel` command, the MCP server key `angel-mail`, `ANGEL_MAIL_*` variables, `~/.config/angel-mail/`, `angel.config.ts`). The old ones (`sterling`, `sterling-mail`, `STERLING_*`, `sterling.config.ts`, the `sterlingmail://` scheme the server still sends) keep working beside them, so don't remove one without its own change. Token prefixes, cookies, storage keys and the iPhone target keep their names.
