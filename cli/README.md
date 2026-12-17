# angel

Angel Mail from the shell, for scripts, cron, and any agent that runs commands. It calls the same `/mcp` endpoint as an MCP client, so everything it writes lands in Agent drafts and every permission check applies. Nothing is sent until the owner presses Send.

Node 22 or newer. No dependencies.

From a checkout of the app (https://github.com/PirateKing44/Angel-Mail):

```bash
ln -sf "$PWD/cli/angel.mjs" ~/.local/bin/angel
angel login
```

`angel login` asks for the server once. For the hosted service that is `https://app.angelmail.io` (no `/mcp` on the end). It then asks for a token from Angel Mail → Settings → AI connections (the token starts with `smt_`). The token is checked, then kept in the macOS Keychain (service `angel-mail`) or in `~/.config/angel-mail/token` (mode 600). The server is saved to `~/.config/angel-mail/url`.

Or skip the prompt:

```bash
export ANGEL_MAIL_URL=https://app.angelmail.io
export ANGEL_MAIL_TOKEN=smt_…
angel accounts
```

`ANGEL_MAIL_URL` and `ANGEL_MAIL_TOKEN` win over the saved files. If `ANGEL_MAIL_URL` is set and is not a valid address, the command does not fall through to the saved one. There is no default server.

## Commands

```bash
angel accounts
angel search "from:jordan newer_than:7d" [--account you@example.com] [--limit 20]
angel thread <thread-id>
angel draft --to "Jordan <jordan@example.com>" --subject "Pilot" --body-file note.md [--attach deck.pdf]
angel request-send …same flags…               # ready for the owner to send
angel drafts [--status returned]
angel review <review-id>
angel wait <review-id> [--timeout 50]
angel revise <review-id> --body-file v2.md
angel feedback
angel propose --file proposal.json
angel reminders
angel remind <thread-id> "tomorrow 9am"
angel workflows
angel workflow write_email --arg to=jordan@example.com --arg about="Friday instead"
angel tools
angel call <tool> '<json>'
```

`--json` prints the server's answer as JSON. The human text is for reading. `--body-file -` reads stdin. Exit codes: `0` ok, `2` bad input, `3` auth, `4` not found, `5` server or network. Errors are one line on stderr.

`angel worker` runs this computer's AI jobs with a separate worker token (`smw_`, Settings → AI connections → Add a worker):

```bash
angel worker login
angel worker --once
angel worker [--engine codex] [--skills draft,profile,triage]
```

The full flag list, JSON shapes, `jq` recipes, workflow scripts and the exit-code table are in the [command reference](https://angelmail.io/docs/cli).
