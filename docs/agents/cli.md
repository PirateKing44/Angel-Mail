# The angel command

`angel` is Angel Mail from a shell. It calls the same `/mcp` endpoint, with the same token, as an MCP client, so everything it writes lands in Agent drafts and every permission check applies. Use it for scripts, cron, and any agent that runs commands. Node 22, no packages.

Install it from a checkout of the app (https://github.com/PirateKing44/Angel-Mail) and sign in:

```bash
ln -sf "$PWD/cli/angel.mjs" ~/.local/bin/angel
angel login
```

`angel login` asks for the server once (for the hosted service, `https://app.angelmail.io`, with no `/mcp` on the end) and a token from Angel Mail → Settings → AI connections. Name the token after the agent: that name is what Agent drafts and Agent proposals show. The token is checked before it is kept, then stored in the macOS Keychain (service `angel-mail`) or in `~/.config/angel-mail/token` (mode 600). The server is saved to `~/.config/angel-mail/url`.

From a checkout of the app, the same command is `node cli/angel.mjs`.

## Authentication and environment

There is no default server. An environment variable wins over a saved file. If `ANGEL_MAIL_URL` is set and is not a valid address, the command does not fall through to the saved file.

| Variable | Required | What it is |
| --- | --- | --- |
| `ANGEL_MAIL_URL` | Yes, unless `angel login` already saved one | The server origin: `https://app.angelmail.io`, or `https://` on your own server, or `http://localhost`, `http://127.0.0.1` or `http://[::1]` with an optional port. No trailing slash. The command adds `/mcp`. |
| `ANGEL_MAIL_TOKEN` | Yes, unless `angel login` already saved one | An agent token, `smt_…`, from Settings → AI connections. It wins over the Keychain and the token file. Never printed. |
| `ANGEL_WORKER_TOKEN` | Only for `angel worker` | A worker token, `smw_…`, from Settings → AI connections → Add a worker. Not an agent token. `angel worker login` stores it (Keychain account `worker`, or `~/.config/angel-mail/worker-token`). |

Lookup order for the agent token: `ANGEL_MAIL_TOKEN`, then the Keychain, then `~/.config/angel-mail/token`. Lookup order for the server: `ANGEL_MAIL_URL`, then `~/.config/angel-mail/url`, then `cli/url.txt` beside a source checkout. A token file other people can read gets one warning on stderr (`chmod 600`).

```bash
export ANGEL_MAIL_URL=https://app.angelmail.io
export ANGEL_MAIL_TOKEN=smt_…
angel accounts
```

## Commands

`angel help`, `angel --help` and `angel -h` print the same usage. `--json` and `--help` / `-h` are accepted on every command except `login` and `worker login`, which take no flags. `--json` prints the server's structured answer (pretty-printed JSON) on stdout. The human text is for reading, not for parsing. Errors are one line on stderr, prefixed with `angel:`.

| Group | Command | What it calls |
| --- | --- | --- |
| Account | `angel accounts` | `list_accounts` |
| Read | `angel search "<gmail query>" [--account a@b] [--folder inbox] [--limit 20]` | `search_mail` |
| Read | `angel thread <thread-id> [--account a@b]` | `get_thread` |
| Drafts | `angel draft` with the flags below | `create_draft` |
| Drafts | `angel request-send` with the same flags, or `--draft-id`, plus `--no-track` | `request_send` |
| Drafts | `angel drafts [--status waiting\|scheduled\|sent\|returned\|discarded\|failed\|all] [--limit 30]` | `list_my_drafts` |
| Drafts | `angel review <review-id>` | `get_draft_review` |
| Drafts | `angel wait <review-id…> [--timeout 50]` | `wait_for_review` |
| Drafts | `angel revise <review-id>` with the draft flags | `revise_draft` |
| Drafts | `angel feedback [--account a@b] [--limit 30]` | `get_writing_feedback` |
| Proposals | `angel propose --file proposal.json` | `propose_actions` (`--file -` reads stdin) |
| Reminders | `angel reminders [--status waiting\|returned\|replied\|cancelled\|all] [--account a@b]` | `list_reminders` |
| Reminders | `angel remind <thread-id> <when> [--condition if_no_reply\|regardless] [--account a@b]` | `set_reminder` |
| Workflows | `angel workflows` | MCP `prompts/list` |
| Workflows | `angel workflow <name> [--account a@b] [--arg key=value …]` | MCP `prompts/get` |
| Any tool | `angel tools` | MCP `tools/list` |
| Any tool | `angel call <tool> '<json>'` | MCP `tools/call` |
| Worker | `angel worker login` | Stores an `smw_` token and checks it |
| Worker | `angel worker [--engine claude\|codex] [--skills draft,profile,triage] [--once]` | Long-waits for AI jobs on this computer |

Search with no query lists `--folder` (default `inbox`). A query searches all mail and uses Gmail syntax (`from:`, `to:`, `subject:`, `has:attachment`, `newer_than:7d`, `is:unread`). `--limit` is capped at 40 by the server (default 20).

### Draft flags

`angel draft`, `angel request-send` and `angel revise` share these flags. Repeat a flag or separate addresses with commas.

| Flag | Meaning |
| --- | --- |
| `--to`, `--cc`, `--bcc` | Recipients. `draft` needs `--to` or `--reply-to`. |
| `--subject` | Subject line. |
| `--body` | The text. |
| `--body-file <path>` | Read the text from a file. `-` reads stdin. Not together with `--body`. |
| `--html` | The body is HTML (`body_is_html`). |
| `--attach <path-or-url>` | Repeat for each file. An `http(s)` URL is passed through (the server fetches public https only). A local path is sent as base64. Over about 3 MB the command warns: requests over about 4 MB fail, so put a large file at a public https URL. |
| `--reply-to <thread-id>` | Reply in that conversation. |
| `--reply-all` | Reply to everyone on it. |
| `--account <address>` | Which linked inbox. Default is the primary one. |
| `--draft-id <id>` | `request-send` only. Ask the owner to send an existing draft. |
| `--no-track` | `request-send` only. Turns read-status tracking off (`track: false`). |

`angel revise` keeps the current files when you leave out `--attach`. It is refused once the owner has sent or discarded the item.

`angel drafts --status` defaults to `all`. `angel feedback --limit` defaults to 30 (the server caps it at 50). `angel wait --timeout` is 0 to 50 seconds and defaults to 50. `angel reminders --status` defaults to `waiting` on the server.

`angel workflow` arguments are `--arg key=value` (the value may contain `=`). `--account` is passed as the `account` argument. The eight workflows are `sort_inbox`, `draft_replies`, `write_email`, `follow_up`, `clean_up_subscriptions`, `revise_returned`, `learn_my_voice` and `inbox_brief`. `angel workflows` is the live list.

`angel call` takes a tool name and one optional JSON object. `angel propose --file` is that object's file form for `propose_actions`.

### A worker

`angel worker` makes this computer do Angel Mail's AI jobs (Draft for me, the profile, auto triage) with Claude Code or Codex on the owner's own plan. It uses the worker token, never the agent token. `--engine` is `claude` (the default) or `codex`. `--skills` is a comma-separated subset of `draft`, `profile`, `triage` (default all three). `--once` takes one job, or waits once, then stops. From a source checkout, `cli/install-worker.sh` keeps it running on a Mac that stays on.

```bash
angel worker login
angel worker --once
angel worker --engine codex --skills draft,profile
```

## JSON output

`--json` is the tool's structured content, the same object an MCP client receives. A few commands print the MCP result itself: `angel tools --json` prints the tools array, `angel workflows --json` prints the prompts array, and `angel workflow <name> --json` prints the `prompts/get` result (`messages`).

`list_accounts`:

```json
{ "accounts": [{ "email": "alex@example.com", "name": "Alex Morgan", "primary": true }] }
```

`search_mail` (`messages` here is a count):

```json
{
  "account": "alex@example.com",
  "threads": [{
    "thread_id": "t1",
    "subject": "Thursday",
    "participants": ["Jordan <jordan@example.com>"],
    "date": "2026-11-24T15:00:00.000Z",
    "snippet": "Can we move it?",
    "unread": true,
    "starred": false,
    "in_inbox": true,
    "messages": 2,
    "draft_id": null
  }]
}
```

`get_thread` (`messages` here is the conversation; each `text` is capped at 8,000 characters):

```json
{
  "thread_id": "t1",
  "subject": "Thursday",
  "starred": false,
  "in_inbox": true,
  "messages": [{
    "from": "Jordan <jordan@example.com>",
    "to": ["alex@example.com"],
    "cc": [],
    "date": "2026-11-24T15:00:00.000Z",
    "text": "Can we move it?",
    "attachments": []
  }]
}
```

`create_draft`, `request_send` and `revise_draft` return `status` (`waiting`), `review_id`, `review_url`, `draft_id`, `account`, `to`, `cc`, `subject`, `note` and `owner_name`. Give the owner `review_url`. Nothing is sent.

`list_my_drafts` returns `drafts[]` with `review_id`, `kind`, `status`, `account`, `to`, `subject`, `review_url`, `draft_id`, `thread_id`, `created_at`, `version`, `note`, and once sent `owner_changed` (what they edited). `scheduled_for` is set when they scheduled it.

`get_draft_review` adds `your_version`, `current_draft` (the saved Gmail draft while it waits or was returned), `final_version`, `diff` (`summary`, `paragraphs`), `owner_note` and `history`.

`wait_for_review` returns `decided` and `items`. `set_reminder` returns `thread_id`, `remind_at` (or `"someday"`), `condition` (`if_no_reply` or `regardless`), `left_inbox` and `reminder_id`. `propose_actions` returns `proposal_id`, `review_url`, `status` (`open`) and `items`.

### jq

```bash
angel accounts --json | jq -r '.accounts[] | "\(.email)\t\(.name)"'
angel search "is:unread newer_than:2d" --json | jq -r '.threads[] | [.thread_id, .subject] | @tsv'
angel drafts --status returned --json | jq -r '.drafts[] | [.review_id, .subject, .note] | @tsv'
angel review "$id" --json | jq '{status, note: .owner_note, summary: .diff.summary}'
```

## Workflow scripts

Each script stops on the first failure (`set -eu`). They assume `jq` and a token that can already run `angel accounts`.

### Morning triage

```bash
#!/bin/sh
set -eu
angel accounts --json | jq -r '.accounts[] | "\(.email)  \(.name)"'
angel search "in:inbox is:unread newer_than:1d" --limit 20 --json \
  | jq -r '.threads[] | [.thread_id, (.date[:10]), .subject] | @tsv'
# The steps an agent follows to sort the Inbox. Nothing is changed until the owner approves.
angel workflow sort_inbox
```

### Search and read a thread

```bash
#!/bin/sh
set -eu
query='from:jordan@example.com newer_than:14d'
id=$(angel search "$query" --limit 5 --json | jq -r '.threads[0].thread_id // empty')
if [ -z "$id" ]; then
  echo "angel: nothing matched" >&2
  exit 4
fi
angel thread "$id" --json | jq '{thread_id, subject, latest: .messages[-1] | {from, date, text}}'
```

### Draft, then the review queue

```bash
#!/bin/sh
set -eu
id=$(angel draft \
  --to "Jordan <jordan@example.com>" \
  --subject "Pilot" \
  --body "Thursday works on my side." \
  --json | jq -r '.review_id')
echo "Waiting in Agent drafts: $id"
angel wait "$id" --timeout 50
angel review "$id" --json | jq '{status, review_url, note: .owner_note, summary: .diff.summary}'
# After a return, the next version is: angel revise "$id" --body-file note-v2.md
```

### A follow-up reminder

```bash
#!/bin/sh
set -eu
thread_id='THREAD_ID'
angel remind "$thread_id" "tomorrow 9am" --condition if_no_reply --json
angel reminders --status waiting --json | jq -r '.reminders[] | [.thread_id, .remind_at, .condition, .subject] | @tsv'
```

A proposal file for `angel propose --file` is the `propose_actions` object. Replies in it become drafts only after the owner approves. Nothing is sent:

```json
{
  "title": "Newsletters you never open",
  "rationale": "Six senders, none opened in 30 days.",
  "items": [
    { "thread_id": "t31", "action": "unsubscribe", "reason": "8 emails in 30 days, all unread" },
    { "thread_id": "t32", "action": "done", "reason": "Shipping notice, delivered" }
  ]
}
```

## Errors and exit codes

| Exit | When | What to do |
| --- | --- | --- |
| 0 | The command finished. `angel search` with no matches still exits 0 and prints `Nothing found.` (or `"threads": []` with `--json`). | Read stdout. |
| 2 | Bad input: unknown command, an unexpected argument, `--body` and `--body-file` together, a missing `--to` / `--file` / review id, `--timeout` outside 0–50, `--arg` without `=`, unreadable file or JSON, a tool error that is not auth or not-found. Also a set-but-invalid `ANGEL_MAIL_URL` (`No server set`), because that value does not fall through. | Fix the command or the URL, then run it again. |
| 3 | Auth: no token, the token was refused (HTTP 401), the tool said the inbox is not linked, or the message matches token / unauthorized / forbidden. A worker token that fails its check exits 3 as well. | Make a token in Settings → AI connections and run `angel login`. For a worker, `angel worker login`. Pass `--account` with an address from `angel accounts`. |
| 4 | Not found: the tool said no such item, unknown tool, or isn't here, or the server returned JSON-RPC `-32602` (unknown workflow, missing workflow argument). | Check the id with `angel drafts` or `angel search`. `angel workflows` lists names. |
| 5 | The server or the network: the host could not be reached, the answer was not JSON, HTTP 500 and above, or the tool reported Gmail, a rate limit or a timeout. | Confirm `ANGEL_MAIL_URL`, then retry. |
| 130 | Ctrl-C while pasting a token at `angel login` or `angel worker login`. | Run the login again. |

A second failure in a pipeline is the shell's, not Angel Mail's. With `set -o pipefail`, a failing `angel` fails the pipeline even when `jq` would have exited 0.
