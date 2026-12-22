# Angel Mail reference

Everything Angel Mail does and every setting, for people who use it, run it or build on it. New here? Start with the [README](../README.md).

The name shown everywhere comes from `app.name` in [`angel.config.ts`](../angel.config.ts). The project was called Sterling Mail first. New setups use the new names (the `angel` command, the MCP server key `angel-mail`, `ANGEL_MAIL_*` variables); the old ones (`sterling`, `sterling-mail`, `STERLING_*`, the `sterlingmail://` scheme) keep working. Token prefixes (`smt_`) and bundle ids stay.

A fast, keyboard-first Gmail client for people who work with AI agents: snippets, read status on every email you send, and one place to approve what agents draft and propose. One web app runs as the Mac app, on iPhone from the Home Screen, and in any browser.

## What works

| Feature | How |
| --- | --- |
| Mark Done | `E` (archives in Gmail). `Shift E` moves it back. `Z` undoes. |
| Undo send | After Send the email waits 10 seconds ("Sending…" with Undo). `Z`, `⌘Z` or Undo brings it back into the composer to edit. Settings → Inbox → Sending → Undo send: off, 5, 10, 20 or 30 seconds. The iPhone app has the same Undo on its "Sending…" note. |
| Send later | In the composer, the calendar on the Send button (or `⌘⇧L`): pick In 1 hour, Tomorrow morning (8:00 AM), Tomorrow afternoon, Monday morning, type a time (`tomorrow 8am`, `fri 3pm`, `dec 1 9:30am`), or choose an exact day and time. The email is saved to Drafts and goes out at that time from the server, even with every device closed within 5 minutes of that time (a task every 5 minutes: Vercel Cron on Vercel, the built-in runner elsewhere; and right away when the Inbox loads with one due). "Scheduled for Tomorrow, 8:00 AM" with Undo. Waiting ones are in **Scheduled** in the folder panel, with the time on each row (in Drafts too); opening one takes it off the schedule while you edit, and closing it puts it back for the same time (Change time or Don't schedule in the composer). One sent or deleted from Gmail in the meantime isn't sent again. On the iPhone: the calendar next to ↑ in the composer, and Scheduled in the folders. |
| Drafts | `D`, or `G` then `D`. Closing a message with `Esc` saves it as a Gmail draft. |
| Every shortcut | `!` or `?` opens the shortcut sheet. `⌘K` opens the command palette. |
| Move around | `J` / `K` next and previous, `Enter` open, `Esc` back, `/` search (Gmail search syntax works; it looks in the folder you're in, and the **Search in** chips, or Tab, widen it to Inbox, Done, Sent, Spam, Trash or Everywhere). |
| Message addresses | Click or tap the sender or recipient line to see names and addresses for From, Reply-To, To, Cc and Bcc when present on your copy. Use the copy icon beside an address. On the web and Mac you can also copy To and Cc together. Hover a name or focus its copy button to see that person's mail and links in the right panel. The minus button collapses the message. |
| Write | `C` compose, `R` reply, `Enter` reply all (in a thread), `F` forward, `⌘Enter` send, `⌘⇧,` discard. |
| Triage | `S` star, `U` read or unread, `#` trash, `⌘⇧1` spam (in Spam: not spam, back to the Inbox). |
| Shred and Delete forever | `⌘⌫` (or **Shred** under a conversation) deletes it from Gmail for good, skipping Trash, after you confirm; for 5 seconds `Z` takes it back. In Trash and Spam the same key is **Delete forever**, and a bar over the list empties the folder (type `delete`). Angel Mail also forgets its own records of a shredded conversation. Agents can't do any of this. |
| Free up space | Settings → Free up space: Trash, Spam, emails over 10 MB, old files, old promotions and old sign-in codes, each with its size; Review and pick, or delete the whole group (type `delete`). Starred mail is never in a group. |
| Retention rules | Settings → Free up space → Retention rules: mail from a sender or domain, with a label, in a Gmail category, or sign-in codes, deleted forever once it is old enough. Preview before saving; each rule first runs 20 hours after it is saved, then daily (task `retention`, 13:45 UTC), up to 2,000 emails a day; never starred mail or mail you sent. |
| Folders | `G` then `I` Inbox, `S` Starred, `D` Drafts, `Q` Agent drafts, `P` Agent proposals, `T` Sent, `E` Done, `!` Spam, `#` Trash, `A` All Mail, `;` Snippets. |
| Snippets | Create under Snippets (`G` then `;`, then `C`). In any email type `;` and a name, or press `⌘;`. `{first_name}`, `{last_name}`, `{name}`, `{email}` fill from the first recipient. Each snippet shows sends and open rate. |
| Link clicks | Every http(s) link in the new text of a tracked email goes through `<your server>/c/<id>/<n>` for that recipient, records the click (person, time, desktop or mobile) and forwards to the real page. Works in every mail app, including ones that never load tracking images. Only links on words are tracked ("book a call"); a link whose visible text is a web address is left as is, because a shown address that differs from the real one sends mail to spam (test 5 did). Typed addresses still become clickable links. Email and phone links and the quoted thread are left alone; link checkers (HEAD requests) and security scanners are not counted. A click also turns the ✓ green. |
| Schedule | Press `B` in a conversation (or **Schedule** in the toolbar): title from the subject, everyone on the thread as guests, day / time / length, video (None, Google Meet or Zoom; Zoom when the email names it or Zoom is connected, else Google Meet). **Save & send invites** makes the Zoom meeting in your own Zoom account (Settings → Calendar & video → Connect Zoom; picking Zoom without it shows a **Connect Zoom** button) and an event on the current inbox's Google Calendar with the join link; Google emails the invites. The first time per inbox, Google asks you to allow calendar access. |
| Reminders | Follow-up reminders. An email you send that asks for an answer (a question, "let me know", "could you…") gets an **auto reminder**: if nobody replies in 2 weekdays, it comes back to the top of your Inbox at 8:00 AM, unread, with "Auto reminder returned" in the conversation. A reply cancels it. The composer's footer shows what will happen (`Auto: TUE, 8:00 AM`); click it or press `⌘⇧H` to pick another time or "don't remind me". On any conversation press `H` (or the 🕒) and type a time (`8 am`, `3 days`, `aug 7`, `tomorrow 9am`) or pick tomorrow / next week / this weekend / someday, with "if no reply" or "regardless"; a conversation in the Inbox leaves it until then (`Z` undoes). Waiting ones are in **Reminders** (`G` then `H`). **Reminder settings** in the folder panel (or ⌘K) holds the default (2 days, 8:00 AM, if no reply), which sent mail gets one by itself, and weekdays only. Works on every linked inbox. Checked every minute while Angel Mail is open on any device (Mac app, iPhone, browser), plus a daily Vercel cron at 12:00 UTC (8:00 AM Eastern in summer, 7:00 AM in winter; the Hobby plan allows one run a day), so a reminder that comes due while nothing is open is back by the next morning or the moment you open the app. |
| Attachments | Each file is a card at the top of its message, under who sent it: type, name and size, with a download button. Click a PDF or picture to preview it in the app (`←` `→` move between files, `Esc` closes); other files download. `⌘O` opens the newest one. The Mac app saves to Downloads and says so; the iPhone app opens files in Quick Look, where Share saves them to Files or opens them in another app. Pictures inside an email show in place. The right-hand panel lists every file in the open conversation by the day it was sent, newest first, with **Download all** for a day's files as one .zip; the paperclip in the conversation's header (or `⌘⇧O`) opens the same list as a window, also on a phone. Works for every linked inbox. |
| Draft for me | In any draft, tap **Draft for me** (or press `⌘J`): Claude writes the email in your voice and puts it in the composer, saved as a draft for you to read, change and send. Nothing is sent. Words you typed first count as notes on what to say ("yes, Tuesday 3pm"); `⌘Z` brings them back. On an open conversation, `⌘J` opens a reply that drafts itself. It writes from **your voice file** (How you use email → Your voice: paste your voice notes or a few lines on how you write), the style learned from your mail, and real emails you sent from that inbox, to the same person first. **No API cost:** the Mac app runs Claude Code on your own plan (Max), signed in on that Mac (`claude`, then sign in, once). Nothing runs in the background. On the iPhone or in a browser it is written by your **worker** (an always-on Mac running Claude Code on your plan, see Workers below; the phone shows "Mac mini is writing…"), else by Claude Sonnet on an Anthropic key (paid per draft); or pick any connected model for it in Settings → AI connections → Draft for me (GPT-5.6 Sol on an OpenAI key, Gemini, OpenRouter, Ollama…). With none of these it says so, naming the worker. |
| Attach files | The paperclip in the composer, `⌘⇧U`, or drop files anywhere on the composer. A screenshot pasted (or a picture dropped) into the text goes in the text; everything else becomes a card under it with its size, upload progress and × to remove. Up to 25 MB in all (Gmail's limit); more than that and Angel Mail says so. On iPhone the paperclip offers Photo Library, Take Photo and Choose File. Forward brings the email's files along (remove any you don't want); Reply doesn't. Drafts keep their files. Tracked email sends each recipient their own copy, files included. |
| Read status | Sent one copy per recipient: each recipient gets their own copy with their own 1x1 tracking image, and your Sent folder keeps a clean copy. So the card names who opened, and who has not. Sent messages show ✓ (not opened) or a green ✓✓ (opened). Hover for "Opened N times" with each person, the time, and desktop or mobile. Updates live while the thread is open. |
| "Sent with Angel Mail" | Every email you send ends with a small grey line under your signature, "Sent with Angel Mail", linking to the project's site. It's on unless you turn it off: Settings → Inbox → Sending. The link is never a tracked click link. |

## Claude, Codex and other agents (MCP)

**Docs for agents:** [docs/agents](agents/index.md), also at [angelmail.io/docs](https://angelmail.io/docs) (with [llms.txt](https://angelmail.io/llms.txt)): connecting each agent, the named workflows, recipes, the full tool reference and the protocol. **Workflows** are MCP prompts an agent picks from its menu (`sort_inbox`, `draft_replies`, `write_email`, `follow_up`, `clean_up_subscriptions`, `revise_returned`, `learn_my_voice`, `inbox_brief`); from a shell, `angel workflows`. After changing a tool or a workflow, `npm run docs:agents` (see AGENTS.md).

`https://<your server>/mcp` (for example `https://mail.example.com/mcp`) is a Model Context Protocol server. Apps connect once by signing in (MCP OAuth: `lib/oauth.ts`, `/.well-known/oauth-protected-resource/mcp`, `/oauth/authorize|token|register|revoke`, client metadata documents and dynamic registration, PKCE, 1-hour access tokens, 90-day rotating refresh tokens, all hashed). Each connection is a row in **Agent access** with the same can-send and may-do-without-asking settings as a token, and Disconnect ends it. **Agent access** shows the one-time step per app:

- Codex (app, CLI, IDE; once per Mac): Settings → MCP servers → Add server → `https://mail.example.com/mcp` → Authenticate, or `codex mcp add angel-mail --url https://mail.example.com/mcp` then `codex mcp login angel-mail`
- Claude Code: `claude mcp add --scope user --transport http angel-mail https://mail.example.com/mcp`, then `/mcp` → Authenticate. Claude app and ChatGPT: add a custom connector with the URL (once per account, all devices)
- Hermes: `hermes mcp add angel-mail --url https://mail.example.com/mcp --auth oauth`
- Grok Bot: Connect Apps → Add a custom MCP with the URL, then approve (it signs in as Cursor's client). grok.com: grok.com/connectors → New Connector → Custom
- Cursor: add `{"mcpServers": {"angel-mail": {"url": "https://mail.example.com/mcp"}}}` to `~/.cursor/mcp.json`, then Connect. VS Code: `code --add-mcp '{"name":"angel-mail","type":"http","url":"https://mail.example.com/mcp"}'`. Windsurf: the URL, then sign in
- Uriel: Settings → Tools → Import from JSON, an `http` server with the URL and `Authorization: Bearer <token>` (Uriel connects with a token, not by signing in)
- Only these apps sign in: callbacks on this computer (loopback, for agents running there), Cursor's and VS Code's own schemes (`cursor://`, `vscode://`, `vscode-insiders://`, `windsurf://`) and https on Claude, ChatGPT, Grok, Cursor and VS Code (`lib/oauth.ts redirectKind`). Any other site, app scheme or fixed client id is refused, so a link someone sends you can't connect their site to your mail. `OAUTH_REDIRECT_HOSTS` (comma-separated) replaces the list of hosts. Every other app, agent or device connects with a token you make for it (Settings → AI connections → Any other MCP client) and can revoke there. Each sign-in step is one `oauth …` log line (hosts and kinds, no codes or addresses)
- Plugins for Claude, ChatGPT and Cursor / Grok Bot (`integrations/angel-mail-plugins`, published as the public repo `PirateKing44/angel-mail-plugins`) point at the hosted cloud, `https://app.angelmail.io/mcp`; a server of your own connects as above. For the directories' reviews every tool carries a title and the MCP safety hints (`lib/toolhints.ts`), sign-in offers the OpenID `openid` and `email` scopes with a UserInfo endpoint (`/oauth/userinfo`: the signed-in address, `email_verified`, a stable `sub`; nothing else), and `OPENAI_APPS_CHALLENGE` (the token OpenAI's Plugins dashboard shows) is served at `/.well-known/openai-apps-challenge` for its domain check (404 while unset)
- Already connected as `sterling-mail`? That keeps working; the setup lines above remove it first if you run them
- Scripts and the `angel` command keep using a pasted `smt_` token (`angel login` stores it in the macOS Keychain)

**One rule for every agent.** The server tells every MCP client on connect to draft and send the owner's email (named as `owner.displayName` in `angel.config.ts`, else the first name on the signed-in Google profile) only through Angel Mail (never another Gmail or email tool), and the same sentence goes into each agent's own instructions: `docs/agent-instructions.md` has the text, where each agent keeps its own instructions (`~/.codex/AGENTS.md`, `~/.claude/CLAUDE.md`, `~/.hermes/SOUL.md`, `~/LocalProjects/AGENTS.md`), and which direct mail tools each agent also has. **Agent access** shows a ready block per agent (Claude Code, Codex, Hermes, Grok Bot, any MCP client) with the new token filled in, plus the instruction to paste.

**From a shell:** `angel` (`cli/README.md`; `sterling` still works) does the same over the same endpoint and tokens, for agents and scripts that prefer commands: `angel draft --to … --body-file note.md`, `angel drafts`, `angel wait <id>`, `angel revise <id> …`.

### The review queue (Agent drafts)

Everything an agent writes for you through Angel Mail lands in one place: **Agent drafts** (folder panel under Drafts, `G` then `Q`, or the green count on the rail). It doesn't matter which tool the agent picked:

| Agent calls | You see | Sends when |
| --- | --- | --- |
| `create_draft` | "Draft", with the agent's name | you press Send |
| `request_send` | "Wants to send", with the agent's name | you press Send (or, for a token marked **Can send after you review**, the agent calls `send_approved_email` after your yes in the conversation: the frozen email, once, within 2 hours) |

Each one is a real Gmail draft, so it also shows in Drafts (with the agent's chip) and in Gmail or any other mail app. `Enter` opens it in the normal composer with a banner: **Send** (`⌘↵`, through the normal send path: tracking, files, signature, reminders), **Send back** (`⌘⇧E`, with a note for the agent; the draft keeps your edits), **Discard** (`⌘⇧,`, deletes the draft). What goes out is what is in the composer, your edits included. `⌘⇧E` and `⌘⇧,` also work on the highlighted row of the list; the right panel previews it. A draft you send or delete in Gmail or any other mail app is noticed within 2 minutes (sent if that inbox wrote in the conversation since, else discarded). Every decision is one conditional update, so an item can never be sent twice (two tabs, phone and Mac, or an agent racing you). Old `/approve?id=…` links open the item. On the iPhone app the banner in the Inbox opens the list; tap opens the composer with the same three actions, swipe left sends back.

### Feedback to the agent

The handoff goes both ways. When you send an agent's draft, Angel Mail keeps what you sent and what you changed (subject, recipients added or removed, the text paragraph by paragraph); the list says "Sent · you changed the subject and 2 paragraphs" and **View changes** shows it struck through and rewritten. When you send one back, your note goes with it. The agent sees all of this (`list_my_drafts`, `get_draft_review`), can wait for you without polling (`wait_for_review`, up to 50 s per call), and can **revise in place** (`revise_draft`): the same item comes back as "v2 · Codex revised after your note: '…'" and counts in the badge again, with no duplicate. `get_writing_feedback` gives an inbox's last 50 decisions (your edits and notes, across agents) so agents can learn your tone; nothing on the server writes for them. Each agent only sees and revises its own items. No push notifications yet (needs an APNs key).

### Agents handling the inbox

Agents can also propose inbox work: `propose_actions` sends a batch (archive these 12 newsletters, unsubscribe from those 3, remind me about this one Tuesday, star, label, and "I drafted replies to these 4", linked to their Agent drafts), each item with a one-line reason. It waits in **Agent proposals** (`G` then `P`, under Agent drafts, one badge for both): a card per batch with the items grouped by action, each showing the conversation and the agent's reason. Approve all, or `J`/`K` to move, `X` to select and `⌘↵` to approve the selection; Dismiss for the rest. Approving runs the same code as your own keys (archive, star, read, label, trash, the real ⌘D unsubscribe with its 6-second window, Remind me), and one Undo (`Z`) puts the whole batch back. Every item records who decided it and when (the owner's name, "<name> (iPhone)", or "<agent> (allowed)"; with no `owner.displayName`, the first name on the Google profile). On the iPhone app: Agent drafts → Proposals, swipe right to approve, left to dismiss, Approve all.

Per token, **Agent access** has "May do without asking": mark read/unread, star/unstar, add labels. Off by default. Those happen at once (and are logged); everything else becomes a proposal, and trash always asks. `triage` follows the same rule: without permission it turns into a proposal and returns its `review_url`. Proposals never send mail; unsubscribes follow the usual rules (never sign-in, payment or CAPTCHA). `get_proposal` tells the agent what you approved.

Tools: `list_accounts`, `search_mail`, `get_thread`, `triage`, `propose_actions`, `get_proposal`, `get_read_status`, `list_snippets`, `create_snippet`, `create_draft`, `request_send`, `get_send_status`, `list_my_drafts`, `get_draft_review`, `revise_draft`, `wait_for_review`, `get_writing_feedback`, `list_reminders`, `set_reminder`, `cancel_reminder`, `list_unsubscribe_queue`, `complete_unsubscribe`, and, for tokens with **Can send after you review**, `send_approved_email`. `create_draft` and `request_send` return `review_id` and `review_url`; `list_my_drafts` shows the calling token's items and what you did with each (waiting, sent, returned with your note, discarded).

## Run it yourself

Your own copy of Angel Mail, on your own computer or server, reading your own Gmail. It belongs to one person: you sign in, link as many of your inboxes as you like, and anyone else runs a copy of their own. Plan on about 20 minutes, most of it in Google's console.

You need:

- A Google account (Gmail or Google Workspace).
- For your computer, install the latest [Node.js 22.x](https://nodejs.org/en/download) (22.22.2 or later in that series) and Git.
- For a server: [Docker](https://docs.docker.com/engine/install/), and a domain name you can point at it.

Choose where to run Angel Mail before creating your Google app. Use [A](#a-on-your-computer) for a computer, [B](#b-on-your-own-server-with-docker) for a Docker server, or [C](#c-on-vercel) for Vercel. For Vercel, complete C steps 1 and 2 first so you have the address Google needs.

### Step 1: your Google app

Angel Mail reads and sends your mail through a Google app that you make, in your own Google account. Nobody else's app ever touches your mail.

1. Open https://console.cloud.google.com/projectcreate, name the project **Angel Mail**, press **Create**, and make sure it is the selected project (top left).
2. **APIs & Services → Library**: search **Gmail API** and press **Enable**. Do the same for **Google Calendar API**.
3. Menu → **Google Auth platform → Branding → Get started**. App name *Angel Mail*, your address as the support email → **Next**. Audience: **External** → **Next**. Contact: your address → **Next** → accept → **Continue** → **Create**.
4. **Audience → Publish app → Confirm.** (Left in *Testing*, Google signs you out every 7 days.)
5. **Data Access → Add or remove scopes.** Paste these into *Manually add scopes* → **Add to table** → **Update** → **Save**:
   ```text
   openid
   email
   profile
   https://mail.google.com/
   https://www.googleapis.com/auth/calendar.events
   ```
   Full Gmail access lets each recipient get their own copy (read status per person) and lets you delete mail for good.
6. **Clients → Create client.** Type **Web application**. Under **Authorized redirect URIs** press **Add URI** and enter your address followed by `/api/auth/callback`, exactly:
   - on your computer: `http://localhost:3400/api/auth/callback`
   - on a server: `https://mail.example.com/api/auth/callback` (your domain)
   - on Vercel: `https://<your project>.vercel.app/api/auth/callback`

   Press **Create** and keep the **client ID** and **client secret** for the next step.

### A. On your computer

1. Get the code and install it:
   ```bash
   git clone https://github.com/PirateKing44/Angel-Mail.git angel-mail
   cd angel-mail
   npm install
   ```
2. Write your settings file. Put your Gmail address on the first line; the three secrets are made on your computer and never leave it:
   ```bash
   (umask 077
   cat > .env.local <<END
   ALLOWED_EMAILS=you@gmail.com
   APP_URL=http://localhost:3400
   GOOGLE_CLIENT_ID=
   GOOGLE_CLIENT_SECRET=
   SESSION_SECRET=$(openssl rand -base64 32)
   ENCRYPTION_KEY=k1:$(openssl rand -base64 32)
   CRON_SECRET=$(openssl rand -base64 32)
   END
   )
   ```
   Or let one command do steps 1 and 2 for you: `npx create-angel-mail angel-mail --email you@gmail.com`, then `cd angel-mail && npm install`.
3. Open `.env.local` in any text editor and paste the client ID and client secret from Step 1 after `GOOGLE_CLIENT_ID=` and `GOOGLE_CLIENT_SECRET=`. Save it.
4. Start it:
   ```bash
   npm run dev
   ```
5. Open http://localhost:3400 and press **Sign in with Google** with the address from step 2. Google says it hasn't verified the app (it's your own app): press **Advanced → Go to Angel Mail**, tick **every** box, and press **Continue**. Angel Mail opens. If you land on Agent proposals, select **Inbox** or press `G` then `I`.

It runs while that terminal window is open. Mail you send from here can't report who opened it, because people's mail apps can't reach your computer: for that, use B or C.

### B. On your own server, with Docker

1. Point your domain (for example `mail.example.com`) at the server with an **A record** at your domain registrar.
2. On the server, get the code:
   ```bash
   git clone https://github.com/PirateKing44/Angel-Mail.git angel-mail
   cd angel-mail
   ```
3. Write the settings file (your address and your domain on the first two lines):
   ```bash
   (umask 077
   cat > .env <<END
   ALLOWED_EMAILS=you@gmail.com
   APP_URL=https://mail.example.com
   GOOGLE_CLIENT_ID=
   GOOGLE_CLIENT_SECRET=
   SESSION_SECRET=$(openssl rand -base64 32)
   ENCRYPTION_KEY=k1:$(openssl rand -base64 32)
   CRON_SECRET=$(openssl rand -base64 32)
   POSTGRES_PASSWORD=$(openssl rand -hex 24)
   SM_TRUSTED_PROXY_HOPS=1
   END
   )
   ```
4. Open `.env` (`nano .env`) and paste the client ID and client secret from Step 1. Save it.
5. Start it. The first build takes 3 to 5 minutes:
   ```bash
   docker compose up -d --build
   ```
   That starts the database, the app, and a second copy that runs the scheduled work (reminders, auto triage, send later). The app listens only on the server itself, port 3400.
6. Put https in front with [Caddy](https://caddyserver.com/docs/install) (it gets the certificate by itself). Add this to `/etc/caddy/Caddyfile`, with your domain:
   ```text
   mail.example.com {
     reverse_proxy 127.0.0.1:3400
   }
   ```
   Then `sudo systemctl reload caddy`.
7. Open `https://mail.example.com` and sign in as in A, step 5.

To update later: `git pull && docker compose up -d --build`. Your mail settings and database stay in Docker's volumes ([Backups](#backups)).

### C. On Vercel

Use **Pro or higher** for this deployment. Send later runs every five minutes in [vercel.json](../vercel.json). [Vercel rejects schedules more frequent than daily on Hobby](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing). To run the same schedule on your own machine, use A or B.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FPirateKing44%2FAngel-Mail&project-name=angel-mail&repository-name=angel-mail&env=SESSION_SECRET%2CENCRYPTION_KEY%2CCRON_SECRET&envDescription=Three%20random%20secrets%3A%20run%20openssl%20rand%20-base64%2032%20once%20for%20each%20(ENCRYPTION_KEY%20as%20k1%3A%20followed%20by%20it).%20Google%20and%20who%20may%20sign%20in%20come%20after%20the%20deploy%2C%20at%20%2Fsetup.&envLink=https%3A%2F%2Fgithub.com%2FPirateKing44%2FAngel-Mail%2Fblob%2Fmain%2Fdocs%2FREFERENCE.md%23run-it-yourself&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%2C%7B%22type%22%3A%22blob%22%2C%22access%22%3A%22private%22%7D%5D)

1. Press the button. It copies the code into your GitHub, adds a Neon database and a private file store, and asks for three secrets. Make each one in a terminal and paste it in:
   - `SESSION_SECRET`: `openssl rand -base64 32`
   - `ENCRYPTION_KEY`: `echo "k1:$(openssl rand -base64 32)"`
   - `CRON_SECRET`: `openssl rand -base64 32`
2. Wait for the deploy (about 3 minutes) and note the address, `https://<your project>.vercel.app`. Complete [Step 1](#step-1-your-google-app) using that address for the redirect URI, then return here for step 3.
3. In the project: **Settings → Environment Variables**, add for Production: `ALLOWED_EMAILS` (your address), `APP_URL` (the address from step 2), `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (from Step 1).
4. **Deployments → ⋯ on the latest → Redeploy** (about 2 minutes).
5. Open the address and sign in as in A, step 5.

### If something goes wrong

| You see | Do |
| --- | --- |
| The setup page instead of your Inbox | A setting is missing; the page says which. Add it and restart (A: stop with Ctrl-C and `npm run dev`; B: `docker compose up -d`; C: redeploy) |
| `redirect_uri_mismatch` | The redirect URI in Step 1 must match your address to the letter: `http` or `https`, the port, `/api/auth/callback`, no slash at the end |
| *has not completed the Google verification process* | Step 1.4: **Publish app** |
| "This server belongs to one person" | You signed in with an address that isn't the one in `ALLOWED_EMAILS` |
| *Gmail API has not been used in project* | Step 1.2, then wait a minute |
| Signed in, but mail doesn't load | A box was left unticked: remove the app at https://myaccount.google.com/permissions and sign in again |

### After you sign in

- **AI:** Settings → AI connections. Paste an Anthropic or OpenAI key, or connect Claude Code, Codex or a local Ollama. Sorting and Draft for me run on what you connect.
- **Agents:** Settings → AI connections → your agent, for the one-time step that connects Claude, ChatGPT, Codex, Cursor or Grok to your copy.
- **Phone and Mac:** the [Mac app](https://angelmail.io/download) and the [iPhone app](https://angelmail.io/iphone) ask which server on first open: choose your own and enter your address.

## Configuration

Two places, kept apart. [`angel.config.ts`](../angel.config.ts) holds what isn't secret: the product's name, how it names you, which mail providers and AI engines are on. Every line is optional and documented there. Secrets live only in env (`.env.local`, or Vercel env when deployed; [`.env.example`](../.env.example) lists them). When the server starts it prints a checklist of what is still missing, for example `✗ SESSION_SECRET missing: …`, and the app shows `/setup` until nothing is.

**Auto triage is on by itself** for every inbox you connect, up to three times a day: it reads new Inbox mail and puts suggestions in Agent proposals, and nothing happens until you approve. On Automatic it uses a worker of yours that is online, else your own AI key (which your provider bills: at most 25 emails a run), else the free built-in rules. Turn it off per inbox in Settings → Auto triage.

Scheduled work (reminders, unsubscribe retries, auto triage) runs from Vercel Cron on Vercel (`vercel.json`). Anywhere else (`next start` on a server, Docker, a laptop) the server runs it itself, at the same times, and claims each run in the database so two copies never run it twice; `SM_RUNNER=off` turns that off, `SM_RUNNER=on` turns it on everywhere.

### Editions

What you run is the self-host edition (`edition: "self-host"`, the default in `angel.config.ts`): the allowlist decides who signs in, and nothing is metered or limited. The hosted service plugs into the same code through a few extension points (`lib/edition.ts`: sign-up, plan limits, the AI allowance, extra Settings pages and routes, its own tables). Its package, `cloud/`, is private: it lives only in the private repository, is left out of the open-source release, and the app builds, tests and runs the same without it (`npm run typecheck:core` and `npm run build:core` check that).

### Encryption keys

Google's tokens, model keys and the mail Sterling Mail keeps (agent drafts and their versions, proposal snapshots, AI jobs, your profile and voice) are stored encrypted with AES-256-GCM. With nothing set, the key comes from `SESSION_SECRET`, as it always has. To keep the two apart, so a new `SESSION_SECRET` only signs everyone out, set `ENCRYPTION_KEY` to an id and 32 random bytes:

```bash
ENCRYPTION_KEY=k1:$(openssl rand -base64 32)
```

Every stored value names the key it was written with, and the key from `SESSION_SECRET` stays readable, so nothing has to be migrated first. To rotate, put the new key first and keep the old one after it (`ENCRYPTION_KEY=k2:…,k1:…`), then `POST /api/rekey` while signed in (it rewrites your rows with the first key, in slices: run it until it answers `done: true`; `GET` only counts). Then the old key can go. A value written with a key that is no longer listed fails loudly, naming its key id.

### Accounts and row-level security

Every table carries an `account_id` with a Postgres row-level security policy on it (`lib/tenancy.ts`). A self-hosted copy belongs to one person: one account, one sign-in (the first address in `ALLOWED_EMAILS`), and as many linked inboxes as you like. It runs every query exactly as before: nothing to set up (`tenancy: "single"`, the default in `angel.config.ts`).

`tenancy: "multi"` is for hosting many accounts on one database: each sign-in gets an account of its own, every statement is sent together with its account, and Postgres hides and refuses every other account's rows. Row-level security never applies to the tables' owner, a superuser or a role with `BYPASSRLS` (Neon's default role has it), so statements run as a separate role that the server switches to per statement. Make it once, as the database owner (the role in `DATABASE_URL`, which keeps running the migrations), then name it in `angel.config.ts`:

```sql
create role sterling_app nologin nobypassrls;
grant sterling_app to neondb_owner;  -- the role in DATABASE_URL
grant usage on schema public to sterling_app;
grant select, insert, update, delete on all tables in schema public to sterling_app;
grant usage, select on all sequences in schema public to sterling_app;
alter default privileges in schema public grant select, insert, update, delete on tables to sterling_app;
alter default privileges in schema public grant usage, select on sequences to sterling_app;
```

```ts
tenancy: "multi",
database: { appRole: "sterling_app" },
```

Or set them in the environment instead, which wins over the file: `SM_TENANCY=multi` and `SM_DB_APP_ROLE=sterling_app` (handy when one checkout deploys both a single-owner copy and a multi-account one).

The app never creates roles. Without `database.appRole` the boot checklist warns that the policies only hold if `DATABASE_URL`'s role owns no tables and can't bypass them.

## Connect your Gmail

Your own Google app is Step 1 of [Run it yourself](#run-it-yourself). On a running copy, `/setup` shows the same steps with your server's redirect URI filled in, and checks what is still missing. A server belongs to one person, so `ALLOWED_EMAILS` is your own address; someone else runs a server of their own.

### Gmail push (optional)

Without it, new mail is picked up when the Inbox is opened and by the daily scheduled tasks. With it, Gmail tells the app through Google Cloud Pub/Sub the moment an inbox changes: the change goes into the action log and reminders someone has answered are cancelled straight away. It stays off until a topic and a way to check the pushes are set. In your own Google Cloud project (the app creates nothing there):

1. Enable the **Cloud Pub/Sub API** and create a topic, for example `gmail-push`. Its full name is `projects/<project-id>/topics/gmail-push`.
2. On the topic's permissions, give `gmail-api-push@system.gserviceaccount.com` the role **Pub/Sub Publisher** (Gmail publishes as that account).
3. Create a service account for the subscription to sign its pushes with, for example `gmail-push-invoker@<project-id>.iam.gserviceaccount.com` (no roles needed).
4. Create a **push** subscription on the topic: endpoint `https://<your domain>/api/push/gmail`, **Enable authentication** with that service account; leave the audience empty (it is then the endpoint's address) or set it and put the same value in `GMAIL_PUSH_AUDIENCE`.
5. Set `GMAIL_PUSH_TOPIC=projects/<project-id>/topics/gmail-push` and `GMAIL_PUSH_SERVICE_ACCOUNT=<that service account's address>` (or `providers.gmail.push` in `angel.config.ts`, see the comment there) and restart. The start-up checklist says "Gmail push on".

Every linked inbox is then watched (label INBOX) and the watch is renewed once a day by the `gmailpush` task (`/api/cron/gmailpush`); an inbox linked later gets its watch the first time its Inbox is opened. The endpoint only believes a push carrying Google's signed token for that service account and audience, and answers anything else with 401. If your host can't check the token, a shared secret in the push URL works instead: `GMAIL_PUSH_TOKEN` (`openssl rand -hex 32`, env only) with endpoint `https://<your domain>/api/push/gmail?token=<it>` and no authentication on the subscription; the token ends up in the subscription's settings and in request logs, so prefer the signed token. Unset the settings and the next daily run stops every watch.

## Zoom

Each person connects their own Zoom account (Settings → Calendar & video → **Connect Zoom**, or the button the meeting panel shows when Zoom is picked), and their meetings are made in that account. For that the server needs a Zoom app:

1. In the Zoom App Marketplace, Develop → Build app → **General app**, **User-managed**.
2. OAuth redirect URL and allow list: `https://<your domain>/api/zoom/callback` (strict mode on). `ZOOM_OAUTH_REDIRECT_URL` replaces it if your `APP_URL` differs.
3. Scopes: `meeting:write:meeting`, `meeting:delete:meeting`, `user:read:user`.
4. Set `ZOOM_OAUTH_CLIENT_ID` and `ZOOM_OAUTH_CLIENT_SECRET` (a secret: env only).
5. So that removing the app in Zoom also deletes its connection here: copy the app's **Secret token** (Features → Access) into `ZOOM_WEBHOOK_SECRET_TOKEN` (env only), then set the **Deauthorization URL** (Basic information, Production) to `https://<your domain>/api/zoom/deauthorize`. Zoom checks the address when you save it.

The development credentials let anyone on your own Zoom account connect; people on other Zoom accounts can connect once Zoom has reviewed and published the app, with its production credentials in the same two variables. Tokens are stored encrypted; Disconnect revokes them at Zoom.

Older setup, still read: a **Server-to-Server OAuth** app (scope `meeting:write:meeting:admin`) with `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID` and `ZOOM_CLIENT_SECRET` makes every meeting on that one Zoom account, for anyone who hasn't connected their own. Meetings get a waiting room either way.

## Read status needs a public address

Recipients' mail apps load the tracking image from `APP_URL`. On localhost no one outside this Mac can reach it, so opens are only recorded once the app is deployed:

1. Create a Vercel project from this repo (root directory: the repo root).
2. Add a Neon Postgres database from the Vercel Marketplace; it sets `DATABASE_URL`.
3. Set `APP_URL` (for example `https://mail.example.com`), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET`, `ALLOWED_EMAILS`, and `CRON_SECRET` (any long random string; Vercel's cron sends it to `/api/cron/reminders`).
4. Attachments: create a **private** Blob store and link it to the project (`vercel blob create-store angel-mail-uploads --access private`, then connect it; that sets `BLOB_READ_WRITE_TOKEN`). Elsewhere, an S3-compatible bucket works too (AWS S3, Cloudflare R2, MinIO): set `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (plus `S3_ENDPOINT` and `S3_REGION` for R2 or MinIO, see `.env.example`) and let the bucket's CORS rules allow PUT with a content-type header from your address. `storage.uploads` in `angel.config.ts` picks one when both are set; the boot checklist says which is in use.
5. Add the production redirect URI to the Google OAuth client.

Tables are created on first request.

### What read status can and cannot know

- **Your own opens are ignored.** Signing in sets a cookie on your browsers that the pixel recognises, opens in the first 10 seconds after sending are dropped, and the app strips its own pixels when it shows your sent mail.
- **Security scanners are ignored** (Mimecast, Proofpoint, Barracuda and similar).
- **Opens are only seen when the reader's app loads images.** Readers who block remote images or trackers (a mail app's tracker blocking, for example) are not tracked, by design.
- **Gmail recipients**: Gmail fetches images through Google's proxy, so the open time is real but the device shows as "Device hidden".
- **Apple Mail with Mail Privacy Protection** preloads images, sometimes before a person reads the email. These show as "Apple Mail (Privacy Protection)".
- Each recipient's copy has its own tracker, so opens are per person. Your own address (if you Cc yourself) gets an untracked copy.
- Gmail normally ignores a second message with the same Message-ID, so the per-recipient copies should not show up in Sent. If Gmail keeps them anyway, the send reports `extraSentCopies`; they are left in place, not deleted.

## Status, alerts and the activity log

**Activity.** Settings → Account → Activity lists what happened, newest first: every send (and every send that failed), each decision on an agent's draft or proposal, what agents did over MCP (drafts, send requests, proposals, reminders), tokens and workers created, paused or revoked, model keys saved or removed, settings changed, exports, sign-ins and the deletion of an account. Each event says who (you, an agent by its name, a worker, a scheduled task), when, which inbox and which ids. It never holds mail: no text, no subjects, no recipients' addresses (only how many). Filter it by kind, or download it as JSON. Events are kept 365 days; the daily `ops` task deletes older ones. They are part of Export my data and go with Delete my account (one event recording the deletion stays until it ages out).

**Status page.** `/status` is public and shows what `/api/health` says, in words, refreshed every minute: the server's version, the database, migrations, whether mail is set up and the oldest waiting AI job. Nothing else. For incident history and checks from outside your server, point an uptime service (Better Stack, UptimeRobot, Upptime, Instatus, …) at `https://<your domain>/api/health` (200 healthy, 503 not) and set `STATUS_PAGE_URL` to its public page; `/status` then links to it. Nothing is created anywhere for you.

**Alerts.** Set `ALERT_WEBHOOK_URL` to a Slack or Discord incoming webhook (https; it is a secret, env only). The `ops` scheduled task then looks at the health check, the AI job queue (a job waiting over an hour), each scheduled task's latest run (failed, stuck, or missed by over an hour), the Gmail push queue (an inbox waiting over 30 minutes, or 50 at once) and sends that failed in the last hour, and posts what is wrong. Each problem is posted once (claimed in the database, so two servers never both post it), again after 24 hours if it lasts, and once more when it clears. Messages carry task names and counts, never an address or an email's text. It runs every 15 minutes with the built-in runner and once a day (14:30 UTC) on Vercel's Hobby plan; Vercel Cron runs are recorded in `scheduled_runs` too, so a failed or missed one shows up.

## Backups

Only the database matters: composer uploads wait at most a week and are gone once the email is sent, and the mail itself stays in Gmail. A backup holds every table, with Google tokens, model keys and stored drafts encrypted, so it opens only with the same `ENCRYPTION_KEY` (or `SESSION_SECRET`, if you never set one). Keep the key somewhere other than the backup.

**Neon (hosted).** Neon keeps the history itself. To go back, restore the branch to a moment before the problem (the Neon Console's restore page, or `neon branches restore main ^self@2026-11-01T10:00:00Z --preserve-under-name main-before-restore`, which keeps the current state as a branch of its own), or first make a branch as it was then (`neon branches create --name check --parent 2026-11-01T10:00:00Z`), point a preview's `DATABASE_URL` at it, look, and only then restore `main`. How far back you can go depends on the plan's history retention. An extra copy of your own: `DATABASE_URL=… node scripts/backup.mjs`.

**Any Postgres (Docker, a server).** `node scripts/backup.mjs` runs `pg_dump --format=custom` on `DATABASE_URL` into `./backups/` (`--out` for elsewhere; needs the Postgres 17 client tools). With Docker Compose you can also run it inside the database container:

```bash
docker compose exec -T postgres pg_dump -U angel --format=custom angel > angel-$(date +%F).dump
```

Run it from cron for nightly copies. To restore, make an empty database and restore into it, never over the one in use:

```bash
createdb angel_restored    # or: docker compose exec postgres createdb -U angel angel_restored
node scripts/restore.mjs backups/postgres-….dump --to postgres://angel:…@localhost:5432/angel_restored
```

Then point `DATABASE_URL` at it and start the server: `schema_migrations` came along, so the migrations see it as up to date and run only what is newer than the backup.

**Embedded database (no `DATABASE_URL`).** Stop the server, then `node scripts/backup.mjs` copies the folder in `SM_DB_DIR` (default `~/SterlingMail/db`). `node scripts/restore.mjs backups/pglite-… --to <new folder>` copies it back into a new folder; start with `SM_DB_DIR=<new folder>`. `test/backup.test.ts` runs this round trip on every `npm test`: back up, restore into a new folder, migrations find nothing to do, every table's row count matches.

## Mac app

Open the .dmg (from GitHub Releases, or built as below) and drag Angel Mail to Applications. If macOS refuses the first time, right-click the app and choose Open.

The app opens the server in `desktop/url.txt` (git-ignored, one line, e.g. `https://mail.example.com`); a build without one asks on first run (desktop/README.md). Google does not allow sign-in inside app windows, so **Sign in** and **Add account** open in your browser; when you finish, the browser asks to open Angel Mail and the app signs itself in (single-use code, 2 minutes).

Rebuild after changing `desktop/`: `cd desktop && npm ci && npm run package` writes the app, a .dmg and a .zip to `~/SterlingMail/build/` (desktop/README.md has the settings, signing and the GitHub Actions release), then replace the app in Applications. Changes to the web app need no rebuild.

## Workers (an always-on Mac writes for the phone)

A worker is one of your own computers that stays on (a Mac mini) running `angel worker`: Draft for me from the iPhone and in a browser, the profile in How you use email, and auto triage set to "Claude Code on your worker" all run there, with Claude Code on your own plan. No API cost, no open port: the worker connects out and long-waits for work (one request about every 50 s when idle). Its token can take jobs and answer them, nothing else.

1. Angel Mail → Settings → AI connections → **Add a worker…**, name it after the computer ("Mac mini"), copy the token.
2. On that computer: install Node 22 and Claude Code, run `claude` and sign in, clone this repository, then in the clone:

```bash
ANGEL_MAIL_URL=https://your-angel-mail.example cli/install-worker.sh
```

It checks Claude Code is signed in, asks for the token (kept in the Keychain), installs the LaunchAgent `ai.angelmail.worker` (starts at login, restarted if it stops; log `_local/logs/worker.log`; a worker installed earlier as `dev.sterlingai.worker` is replaced) and offers `pmset` so the Mac never sleeps and starts again after a power cut. Turn on automatic login so it comes back after a restart. Settings → AI connections then shows it online, whether Claude Code is signed in, and its last job; the switch pauses it, Revoke ends it. `--engine codex` runs Codex instead; `cli/install-worker.sh --uninstall` removes it (under either label). Don't install one on a laptop: the Mac app drafts there on demand.

## iPhone

`ios/` is a native iPhone app (SwiftUI, iOS 26) on the same JSON API as the web app. It follows iOS throughout: large titles, the glass bars, the back swipe, sheets, Dynamic Type and dark mode, in Sterling green on cream.

- **Inbox and folders**: ☰ for folders, your inbox's initial for inboxes and settings, Search and Compose in the bottom bar. Swipe left for **Done** (full swipe) or **Remind me**; swipe right to **unsubscribe** (on any mail from someone else; the same real unsubscribe as ⌘D). Long-press a row for the rest. Undo in the toast. Pull to refresh; the last list shows at once on launch.
- **Conversation**: earlier messages folded, read status ✓ / ✓✓ with "Opened by…" (tap for each open and click), invitations with Yes / Maybe / No, attachments in Quick Look (Share saves or sends them), the reminder row. Done, Remind me, Trash, Forward, Reply and Reply all in the bottom bar; Schedule, Unsubscribe, Mark unread and Spam under •••. Links open in an in-app Safari sheet, `mailto:` in the composer.
- **Composer**: a sheet; × keeps the draft, ↑ sends. Bubbles for To / Cc / Bcc (space, comma or return; tap one to edit, copy or remove), From when several inboxes are linked, rich text (bold, italic, links), snippets `{ }`, **Draft for me** (✨), attachments (paperclip, photos, camera), Remind me (shows the auto reminder), read status on or off, the signature behind •••. Drafts save to Gmail as you type.
- **Inboxes and settings**: switch or add inboxes, **Agent drafts** and agent proposals (approve, send back, discard), and the snippets, signature, reminder, unsubscribe and agent-access screens from the web app.

Sign-in: Google refuses embedded web views, so **Sign in** and **Add inbox** open Google in the system sign-in sheet (ASWebAuthenticationSession) and come back through `sterlingmail://auth` and `/api/auth/handoff`, the same single-use code the Mac app uses.

Build: copy `ios/Local.example.xcconfig` to `ios/Local.xcconfig` (git-ignored: your Apple team, bundle id and server), `cd ios && xcodegen generate`, then open `SterlingMail.xcodeproj` in Xcode. To point it at a server on this Mac, add the launch argument `-SMURL http://localhost:3400`. See `ios/README.md` for putting it on the phone.

Without the app: open the production address in Safari, Share → **Add to Home Screen**. It gets the web app's phone layout; sign-in then happens in Safari itself.

## Make Angel Mail your default email app

Once Angel Mail is the default, clicking an email address on a website or in another app opens a new email in Angel Mail. To, Cc, Bcc, subject and body come from the link (RFC 6068). Nothing is sent from a link until you press Send.

- **Mac app**: Settings (⌘,) → Inbox → Email links → **Make default**. Mail → Settings → General → Default email reader works too. The app declares `mailto:`, so it appears in that list once it is in Applications. A link opens a new email in the open window, or starts the app with one. If your current default is another email app, this replaces it.
- **Chrome, Edge and Firefox (web app)**: Settings → Inbox → Email links → **Use Angel Mail**. That browser then hands email links to your server (`/?mailto=…`), which opens the composer after sign-in. Safari can't register a handler and always follows the Mac's default. If Chrome still opens Gmail, remove Gmail's handler under `chrome://settings/handlers`.
- **iPhone app**: `mailto:` links already open the native composer. iOS, though, sends links from Safari and other apps only to the app set under **Settings → Apps → Default Apps → Email**. Until your build is listed there, tapping an address opens Apple Mail, or Mail's account setup if Mail has no accounts. iOS lists an app only after Apple grants its team the Default Email App entitlement for that bundle id. Request it once, then turn it on in the build and choose the app on the phone (ios/README.md "Default email app" has the steps). Until then, long-press an address, copy it and paste it into the composer.

## Importing snippets

Snippets from another app come across as a JSON file, `[{ "name", "subject", "bodyHtml" }]`, imported with **Snippets → Import JSON**. Importing again updates snippets with the same name instead of duplicating them.

## Tests

```bash
npm test          # open classifier, pixel handling, MIME building, snippet variables, reminder timing and replies
npm run typecheck
npm run build
```

## Licence

Angel Mail is free software under the [GNU Affero General Public License v3.0](../LICENSE) (`AGPL-3.0-only`): if you run a modified copy as a service, its users can get your source. The name and logo are not covered by the licence ([TRADEMARKS.md](../TRADEMARKS.md)). Contributing: [CONTRIBUTING.md](../CONTRIBUTING.md) (with the [CLA](../CLA.md)). Security: [SECURITY.md](../SECURITY.md).
