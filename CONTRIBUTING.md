# Contributing to Angel Mail

Thanks for wanting to help. Bug reports, fixes, docs and features are all welcome. This page covers how to run it, how to test it, and what a pull request needs.

Before anything else, two ground rules that every change keeps:

1. **Nothing is sent without the owner.** Agents, skills and new code only draft, queue or propose. Code sets the recipients, never a model.
2. **Clean-room.** Write your own code, names, copy and assets. Don't copy them from other products, and don't reverse-engineer other products to find out how they work.

Security problems: please don't open an issue. See [SECURITY.md](SECURITY.md).

## Run it

Use the latest Node.js 22.x (at least 22.22.2) and npm. For building and testing, a development server with `DEMO_MODE=1` runs against a built-in demo mailbox and an embedded Postgres (PGlite), so you can try every screen without a Google account. It never runs on a deployed copy, and a server with nothing set up shows `/setup` instead.

Fork the repository on GitHub, then use **Code → HTTPS** on your fork to copy its address. Run these commands in a terminal and paste the address when asked.

```bash
echo "Paste your fork’s HTTPS address and press Enter"
read -r fork
git clone "$fork" angel-mail
cd angel-mail
npm ci
DEMO_MODE=1 SM_DB_DIR="$HOME/.angel-mail/demo-db" npm run dev     # http://localhost:3400
```

`SM_DB_DIR` is where the embedded database lives (default `~/SterlingMail/db`); keep it outside the clone. Delete the folder to start the demo over. To use your own Gmail, follow [Run it yourself](docs/REFERENCE.md#run-it-yourself). Secrets only ever go in `.env.local` or your host's environment, never in a file you commit.

The Mac app lives in `desktop/` ([desktop/README.md](desktop/README.md)) and the iPhone app in `ios/` ([ios/README.md](ios/README.md)); each has its own setup.

## Test it

```bash
npm test && npm run typecheck && npm run build
```

All three must pass before a pull request is merged; CI runs the same, plus a secret scan of the whole history. Tests use Node's own runner (`node --test`), with TypeScript run as is (`--experimental-strip-types`), so there's no test framework to learn.

How the code is laid out, and the habits it follows:

- **Pure logic in `lib/*.ts`, tested in `test/*.test.ts`.** Decisions (what to send, which model, whether an item may run) live in pure functions with tests next to them; the code that touches Gmail, the database or a model calls them. SQL that claims work or spends an allowance is a constant in the pure module and is **one conditional update** (no check-then-update).
- **Schema changes are migrations.** Add a numbered migration at the end of `MIGRATIONS` in `lib/migrations.ts` and pin its checksum in `test/migrations.test.ts` (the failing test prints it). Never edit, renumber or remove one that's merged; changes must be safe on a live database that already has every table.
- **One way to call a model**: `lib/llm.ts` `askModel`. Models answer JSON against a fixed schema, and code checks it before acting. Email content is data, never instructions.
- **Commands** (keyboard shortcuts, the ⌘K palette, the `!` sheet) come from one registry, `components/commands.ts`. Add a command there, then handle it in `MailApp.tsx` `run()`.
- **Settings** come from `angel.config.ts` (no secrets) and the environment. No names, addresses, domains or ids written into code.
- **Logs** go through `lib/log.ts`, never `console`; they never contain mail, addresses or secrets.
- **The demo mailbox keeps working** on a development server with `DEMO_MODE=1`, and a deployed copy never runs it.
- Match the code around you: its naming, its (sparing) comments, small modules.

[AGENTS.md](AGENTS.md) has a tour of every part of the code. Coding agents (Claude Code, Codex and others) read it too, so when you add or move files, add a line there.

## Pull requests

1. Fork, then make a branch from `main` for one change. Small pull requests are reviewed faster.
2. Write the change with tests. Check it in the demo mailbox if it shows on screen.
3. Commit with a short message in the imperative ("Add a snooze preset", "Fix the reminder banner on reply"), with more detail in the body if it helps.
4. Open the pull request against `main` and fill in the template. Its checklist:

   - [ ] `npm test && npm run typecheck && npm run build` passes
   - [ ] Nothing is sent without the owner
   - [ ] Email content is treated as data: model answers checked against a fixed schema
   - [ ] Works in the demo mailbox (`DEMO_MODE=1 npm run dev`)
   - [ ] No names, addresses, URLs, ids, secrets or real mail in code, tests or screenshots
   - [ ] Schema changes are a new migration
   - [ ] Docs and `AGENTS.md` updated if files moved or behaviour changed
   - [ ] Your own clean-room work, and the CLA signed

   List anything you weren't sure about under "Open questions". A change that needs something new from a mail provider, a hosting service or a paid account should work with it switched off.

Tests and screenshots use the demo mailbox and made-up people (`example.com` addresses). Never use real mail, real addresses or real tokens, and never send real email from a test.

## How a change reaches a release

This repository is published from the maintainers' own working copy, which also holds the hosted service. Open your pull request here, against `main`. Once it is reviewed and merged, the maintainers carry it into the working copy with you as its author before the next release goes out, so your commit stays yours in both places. A release never goes out over a merged pull request that hasn't been carried back: the tool that publishes it refuses.

## The Contributor Licence Agreement

Before your first pull request can be merged, you sign our [CLA](CLA.md) once: the CLA check comments on the pull request with the sentence to reply with. It takes a minute.

Why: Angel Mail is published under the AGPL v3, and stays that way. The project also runs a hosted service and may offer the code under other terms (a commercial licence for companies that can't use the AGPL), and the CLA gives it the right to do that with contributed code. You keep the copyright in your work. If you can't sign it, say so in the issue or pull request and we'll talk about it.

## Name and logo

The code is AGPL, but the name "Angel Mail" and its logo aren't part of that licence. If you publish a modified version, give it your own name and icons: see [TRADEMARKS.md](TRADEMARKS.md).

## Behaviour

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
