# Security policy

Angel Mail reads and sends email on its owner's behalf and lets AI agents work in the mailbox, so we take reports about it seriously. Thank you for helping keep its users safe.

## Reporting a vulnerability

Please **don't open a public issue, discussion or pull request** for a security problem.

- **Preferred:** GitHub's private vulnerability reporting. On this repository, open the **Security** tab and choose **Report a vulnerability**.
- **Or by email:** `angel@angelmail.io`

Tell us what you found, the version or commit, how you deployed it (Vercel, Docker, your own Node server, the Mac or iPhone app), the steps to reproduce it, and what an attacker gains. A proof of concept helps; please use the demo mailbox (`DEMO_MODE=1`) or an account of your own.

What happens next:

- We acknowledge your report within **3 business days**.
- We aim to fix critical issues within **14 days**, and others as soon as we reasonably can. We keep you posted along the way and agree with you when to disclose.
- With your permission we credit you in the release notes. There is **no bug bounty**: we don't pay for reports.

## Supported versions

Fixes go into the latest release and `main`. Older releases don't get security updates; please upgrade. If you host it yourself, update when a release says it contains a security fix.

## Scope

**In scope**: the code in this repository, including:

- The web app and its API (`app/`, `lib/`), and above all the routes anyone can reach: the read pixel `/t/…`, link clicks `/c/…`, `/mcp`, `/oauth/*`, `/.well-known/*`, `/api/auth/*`, `/api/health`, the worker routes `/api/jobs/*`, and uploads `/api/uploads`.
- What agents can do over MCP and the `angel` CLI (`lib/agent.ts`, `cli/`), and token handling (`lib/tokens.ts`, `lib/oauth.ts`).
- Fetching pages named in emails (`lib/safefetch.ts`) and the headless browser that presses unsubscribe buttons (`lib/unsubclick.ts`, `lib/unsubplan.ts`).
- How attachments and email HTML are served and shown (`lib/attachments.ts`, `components/`).
- The Mac app (`desktop/`) and the iPhone app (`ios/`).

**Promises we make, and want to hear about if they break:**

- **Nothing is sent without the owner.** An agent can only draft or queue (`request_send`); sending needs the owner's own approval, or a token the owner marked can-send used on that exact queued email within 2 hours, and each decision is one conditional database update. Any way for an agent, a token or an email's content to send mail, change recipients or approve on the owner's behalf is critical.
- Link clicks only forward to links stored for that email, never to an address taken from the request.
- Pages named in emails are only fetched over public https, checked again on every redirect; the unsubscribe browser never signs in, enters personal details beyond the inbox's own address, pays or solves CAPTCHAs.
- Secrets stay in the environment; Google refresh tokens and AI keys are stored encrypted, access tokens hashed.
- Email content is treated as data: what a model returns is checked against a fixed schema before anything acts on it.

**Out of scope:**

- Weaknesses of a particular deployment you don't run (misconfigured hosting, a weak `SESSION_SECRET`, leaked keys of an operator), and anything needing an already compromised device, browser or server.
- The demo mailbox being open: `DEMO_MODE=1` is for building Angel Mail on a development server and never runs on a deployed copy.
- Read tracking working as documented (docs/REFERENCE.md "What read status can and cannot know").
- Problems in Gmail, Google sign-in, Vercel, Neon, model providers or other services, unless Angel Mail uses them unsafely. Report those to the vendor.
- Denial of service by sheer volume, social engineering, physical attacks, and reports from automated scanners without a demonstrated impact.
- Missing hardening headers or best practices without a way to exploit them.

## Safe harbour

If you act in good faith under this policy, we won't pursue legal action against you or ask anyone else to. That means: only test against the demo mailbox, your own deployment or your own account; don't read, change or delete other people's mail or data, and stop as soon as you reach any; don't degrade the service for others; give us reasonable time to fix the issue before telling anyone else. If in doubt, ask us first at the address above.
