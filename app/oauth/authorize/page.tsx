import { redirect } from "next/navigation";
import { currentEmail, signConsent } from "@/lib/auth.ts";
import { q } from "@/lib/db.ts";
import { checkAuthorize, suggestLabel } from "@/lib/oauth.ts";
import { log } from "@/lib/log.ts";
import { asSystem } from "@/lib/scope.ts";
import { fetchClientDocument, pageOrigin } from "@/lib/oauthhttp.ts";
import { APP_NAME } from "@/lib/brand.ts";

// The OAuth authorize endpoint: an app the owner uses (Codex, Claude, ChatGPT, Grok, Cursor, VS Code)
// sends the owner here once to connect. They sign in with Google if needed, name the connection, choose
// whether it may send, and approve; /oauth/approve then sends the app back with a code. Any other app
// is refused here (lib/oauth.ts redirectKind) and connects with a token from AI connections instead.

export const dynamic = "force-dynamic";

const STYLE = `
.oauth{min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Inter",system-ui,sans-serif}
.oauth-card{width:100%;max-width:440px;background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:28px;box-shadow:var(--shadow)}
.oauth-card h1{font-size:20px;margin:0 0 6px}
.oauth-card p{margin:0 0 14px;color:var(--muted)}
.oauth-card strong{color:var(--ink)}
.oauth-card label{display:block;margin:14px 0 6px;font-weight:600}
.oauth-card input[type=text]{width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink);font:inherit}
.oauth-check{display:flex!important;gap:10px;align-items:flex-start;font-weight:400!important}
.oauth-check input{margin-top:4px}
.oauth-list{margin:0 0 14px;padding-left:18px;color:var(--muted)}
.oauth-actions{display:flex;gap:10px;margin-top:22px}
.oauth-actions button{flex:1;padding:10px;border-radius:8px;border:1px solid var(--line);font:inherit;font-weight:600;cursor:pointer;background:var(--panel);color:var(--ink)}
.oauth-actions button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.oauth-host{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;color:var(--ink)}
`;

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="oauth">
      <style>{STYLE}</style>
      <div className="oauth-card">{children}</div>
    </main>
  );
}

const hostOf = (uri: string) => {
  try {
    const u = new URL(uri);
    return u.protocol === "http:" || u.protocol === "https:" ? u.host : `${u.protocol}//${u.host}`;
  } catch {
    return uri;
  }
};

export default async function Authorize({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(raw)) if (typeof v === "string") p.set(k, v);
  const origin = await pageOrigin();

  // Registered apps belong to no account (lib/datamap.ts system).
  const checked = await asSystem("oauth client", () => checkAuthorize(q, p, origin, fetchClientDocument));
  // Each step is one log line (no codes, no addresses), so a sign-in that stops shows where.
  const host = hostOf(p.get("redirect_uri") || "");
  if (!checked.ok) log.warn("oauth authorize refused", { client: p.get("client_id")?.slice(0, 80), redirectHost: host, reason: checked.redirect ? new URL(checked.to).searchParams.get("error") : checked.message });
  if (!checked.ok && checked.redirect) redirect(checked.to);
  if (!checked.ok)
    return (
      <Shell>
        <h1>Can't connect this app</h1>
        <p>{checked.message}</p>
      </Shell>
    );

  const email = await currentEmail();
  if (!email) redirect(`/api/auth/google?next=${encodeURIComponent(`/oauth/authorize?${p}`)}`);

  const req = checked.req;
  log.info("oauth authorize", { client: req.clientName || "unnamed", redirectHost: host, redirectKind: req.redirectKind });
  const ticket = await signConsent(email, { ...req });
  const offerSend = req.scope.split(" ").includes("mail.send");
  const local = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(req.redirectUri);
  return (
    <Shell>
      <h1>
        Connect {req.clientName || "an app"} to {APP_NAME}
      </h1>
      <p>
        Signed in as <strong>{email}</strong>.
      </p>
      <ul className="oauth-list">
        <li>It can read, search and triage all your linked inboxes.</li>
        <li>Everything it writes waits in Agent drafts until you send it.</li>
        <li>It stays connected in every new chat until you revoke it in Agent access.</li>
      </ul>
      <p>
        You'll go back to{" "}
        <span className="oauth-host">{local ? "this computer" : req.redirectKind === "app" ? `the ${hostOf(req.redirectUri).replace(/:\/\/.*$/, "")} app on this device` : hostOf(req.redirectUri)}</span>
        {local ? ` (${hostOf(req.redirectUri)})` : ""}. Connect only if you started this yourself just now.
      </p>
      <form method="post" action="/oauth/approve">
        <input type="hidden" name="ticket" value={ticket} />
        <label htmlFor="label">Name in Agent drafts</label>
        <input id="label" name="label" type="text" list="agent-names" defaultValue={suggestLabel(req.clientName, req.clientId, req.redirectUri)} maxLength={60} required />
        <datalist id="agent-names">
          <option value="Codex" />
          <option value="Claude" />
          <option value="ChatGPT" />
          <option value="Hermes" />
          <option value="Grok Bot" />
          <option value="Uriel" />
          <option value="Cursor" />
        </datalist>
        {offerSend && (
          <label className="oauth-check">
            <input type="checkbox" name="can_send" value="1" />
            <span>Can send an email after you approve its exact preview in the conversation (within 2 hours)</span>
          </label>
        )}
        <div className="oauth-actions">
          <button type="submit" name="decision" value="deny">
            Cancel
          </button>
          <button type="submit" name="decision" value="allow" className="primary">
            Connect
          </button>
        </div>
      </form>
    </Shell>
  );
}
