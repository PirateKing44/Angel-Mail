"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  STEPS,
  cleanValues,
  envLines,
  looksLikeClientId,
  vercelLines,
  type SetupState,
  type SetupValues,
  type StepId,
} from "@/lib/setup.ts";

// The first-run setup page (app/setup, lib/setup.ts). Five steps, then the lines to copy for where
// this server runs. Secrets are generated here in the browser and never sent anywhere; the server
// only ever gets the non-secret values, and only when the person presses Write on a dev server.

type Secrets = { SESSION_SECRET?: string; ENCRYPTION_KEY?: string; CRON_SECRET?: string };
type AiChoice = "rules" | "key" | "ollama" | "worker";

function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes));
}

function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn"
      onClick={() => {
        navigator.clipboard?.writeText(text).then(
          () => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          },
          () => undefined,
        );
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

function Code({ text }: { text: string }) {
  return (
    <div className="setup-code">
      <pre>{text}</pre>
      <Copy text={text} />
    </div>
  );
}

function Status({ ok, yes, no }: { ok: boolean; yes: string; no: string }) {
  return <span className={`chip${ok ? " on" : ""}`}>{ok ? `✓ ${yes}` : no}</span>;
}

const WHERE: Record<SetupState["platform"], string> = {
  local: "a dev server on this computer",
  docker: "Docker",
  vercel: "Vercel",
  server: "a production server",
};

export function SetupWizard() {
  const [state, setState] = useState<SetupState | null>(null);
  const [error, setError] = useState("");
  const [step, setStep] = useState<StepId>("google");
  const [values, setValues] = useState<SetupValues>({});
  const [secrets, setSecrets] = useState<Secrets>({});
  const [ai, setAi] = useState<AiChoice>("rules");
  const [code, setCode] = useState("");
  const [checking, setChecking] = useState(false);
  const [wrote, setWrote] = useState("");
  const loaded = useRef(false);

  const load = useCallback(async () => {
    setChecking(true);
    try {
      const r = await fetch("/api/setup", { cache: "no-store" });
      // It answered before and now doesn't: the server just became set up, so sign in.
      if (r.status === 404 && loaded.current) return void location.replace("/");
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `Setup check failed (${r.status})`);
      loaded.current = true;
      setState(j as SetupState);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    // The link printed at start-up carries the setup code; keep it here, out of the address bar.
    const params = new URLSearchParams(location.search);
    const c = params.get("code");
    if (c) {
      setCode(c);
      history.replaceState(null, "", "/setup");
    }
    load();
  }, [load]);

  // Prefill the address from where the page was opened, once.
  useEffect(() => {
    if (state && values.appUrl === undefined) setValues((v) => ({ ...v, appUrl: state.appUrlSet ? state.appUrl : state.origin }));
  }, [state, values.appUrl]);

  const cleaned = useMemo(() => cleanValues(values), [values]);

  if (!state) {
    return (
      <div className="setup">
        <div className="setup-inner">
          <h1>Set up</h1>
          <p className="muted">{error || "Checking this server…"}</p>
        </div>
      </div>
    );
  }

  const set = (k: keyof SetupValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValues((v) => ({ ...v, [k]: e.target.value }));
  // The redirect URI follows the address typed below, so what Google gets matches APP_URL.
  const redirect = cleaned.values.APP_URL ? `${cleaned.values.APP_URL}/api/auth/callback` : state.redirectUri;
  const at = STEPS.findIndex((s) => s.id === step);
  const generate = () => setSecrets({ SESSION_SECRET: randomSecret(), ENCRYPTION_KEY: `k1:${randomSecret()}`, CRON_SECRET: randomSecret() });

  const write = async () => {
    setWrote("");
    setError("");
    try {
      const r = await fetch("/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, values }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `Couldn't write (${r.status})`);
      setWrote(`Wrote ${j.written.join(", ")} to ${j.file}. Now paste the secrets below into the same file yourself, then press Re-check (restart npm run dev if it doesn't change).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const envText = envLines(cleaned.values, secrets);
  const fileName = state.platform === "docker" ? ".env (next to docker-compose.yml)" : state.platform === "local" ? ".env.local (in the project folder)" : "your server's environment";
  const missing = state.checks.filter((c) => c.level === "error");

  return (
    <div className="setup">
      <div className="setup-inner">
        <header className="setup-head">
          <div className="logo">{state.appName[0]}</div>
          <div>
            <h1>Set up {state.appName}</h1>
            <p className="muted">
              Running on {WHERE[state.platform]}.{" "}
              {state.configured ? "This server is set up: you're seeing this page because you're signed in." : "Five steps to your own inbox. Nothing secret leaves this page."}
            </p>
          </div>
          <span className="spacer" />
          <button type="button" className="btn" onClick={load} disabled={checking}>
            {checking ? "Checking…" : "Re-check"}
          </button>
        </header>

        {state.demo && !state.configured && (
          <p className="setup-note">
            The demo mailbox keeps running until a Google client is set. <a href="/">Back to the demo</a>
          </p>
        )}
        {state.urlNotes.map((n) => (
          <p key={n} className="setup-note warn">
            {n}
          </p>
        ))}
        {error && <p className="setup-note bad">{error}</p>}

        <div className="setup-body">
          <nav className="setup-steps">
            {state.steps.map((s, i) => (
              <button key={s.id} type="button" className={`setup-step${s.id === step ? " on" : ""}`} onClick={() => setStep(s.id)}>
                <span className={`setup-dot${s.done ? " done" : ""}`}>{s.done ? "✓" : i + 1}</span>
                {s.title}
              </button>
            ))}
            {state.configured && !state.demo && (
              <a className="btn primary setup-signin" href="/api/auth/google">
                Sign in with Google
              </a>
            )}
          </nav>

          <section className="setup-page">
            {step === "google" && (
              <>
                <h2>1. Your own Google client</h2>
                <p>
                  {state.appName} reads and sends your mail through a Google OAuth client that belongs to you, in your own Google Cloud project. Nobody else's app sees your mail.{" "}
                  <Status ok={state.google.clientId && state.google.clientSecret} yes="set on this server" no="not set yet" />
                </p>
                <ol className="setup-list">
                  <li>
                    Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud Console → New project</a> and name it {state.appName}.
                  </li>
                  <li>
                    In <b>APIs &amp; Services → Library</b>, enable {state.apis.map((a, i) => <span key={a}>{i ? " and " : ""}<b>{a}</b></span>)}.
                  </li>
                  <li>
                    Open the <b>OAuth consent screen</b> (Google Auth Platform) and choose who uses it:
                    <ul>
                      <li>
                        <b>Google Workspace</b> (a company domain): user type <b>Internal</b>. No review, no warning screen.
                      </li>
                      <li>
                        <b>Personal Gmail</b>: user type <b>External</b>, add yourself as a test user, then <b>Publish app</b>. Left in Testing, Google signs you out every 7 days. Published without Google&apos;s review is fine for yourself: you click past an &quot;unverified app&quot; screen once, and up to 100 people can use it.
                      </li>
                    </ul>
                  </li>
                  <li>
                    Under <b>Data access</b>, add these scopes (full Gmail access is what lets each recipient get their own copy through Gmail&apos;s SMTP servers):
                    <Code text={state.scopes.join("\n")} />
                  </li>
                  <li>
                    Under <b>Clients</b>, create a client of type <b>Web application</b> with this <b>Authorized redirect URI</b>:
                    <Code text={redirect} />
                    {state.platform === "local" && <span className="muted">Add your deployed address too later (https://…/api/auth/callback), so one client works for both.</span>}
                  </li>
                  <li>
                    Google shows a <b>client ID</b> and a <b>client secret</b>. Put the ID here; the secret goes straight into env yourself (step 2 shows where).
                    <label className="setup-field">
                      <span>Client ID</span>
                      <input value={values.clientId || ""} onChange={set("clientId")} placeholder="1234567890-abc….apps.googleusercontent.com" spellCheck={false} />
                    </label>
                    {values.clientId && !looksLikeClientId(values.clientId) && <span className="setup-bad">That doesn&apos;t look like a client ID: it ends in .apps.googleusercontent.com.</span>}
                  </li>
                </ol>
                <label className="setup-field">
                  <span>This server&apos;s address (APP_URL)</span>
                  <input value={values.appUrl || ""} onChange={set("appUrl")} placeholder="https://mail.example.com" spellCheck={false} />
                </label>
              </>
            )}

            {step === "secrets" && (
              <>
                <h2>2. Secrets</h2>
                <p>
                  These stay in env only: never in angel.config.ts, never in the database, never in git. Generate them here (in your browser; they aren&apos;t sent anywhere) and paste them into {fileName}.
                </p>
                <ul className="setup-checks">
                  <li>
                    <code>SESSION_SECRET</code> signs your sign-in{state.secrets.encryptionKey ? "" : " and, while ENCRYPTION_KEY isn't set, encrypts stored Google tokens and mail"}. <Status ok={state.secrets.session === "ok"} yes="set" no={state.secrets.session === "short" ? "too short (32+ characters)" : "missing"} />
                  </li>
                  <li>
                    <code>ENCRYPTION_KEY</code> for data kept encrypted at rest, kept apart from the session secret. <Status ok={state.secrets.encryptionKey} yes="set" no="not set" />
                  </li>
                  <li>
                    <code>CRON_SECRET</code> lets the scheduler call the scheduled-task routes{state.platform === "vercel" ? " (Vercel Cron sends it)" : " (only needed if an outside cron calls them)"}. <Status ok={state.secrets.cronSecret} yes="set" no="not set" />
                  </li>
                  <li>
                    <code>GOOGLE_CLIENT_SECRET</code> from step 1. <Status ok={state.google.clientSecret} yes="set" no="missing" />
                  </li>
                </ul>
                <p>
                  <button type="button" className="btn primary" onClick={generate}>
                    {secrets.SESSION_SECRET ? "Generate new values" : "Generate values"}
                  </button>{" "}
                  <span className="muted">
                    {state.secrets.encryptionKey
                      ? "Changing SESSION_SECRET later signs everyone out. Stored Google tokens and mail are encrypted with ENCRYPTION_KEY, so keep that one safe: without it they can't be read."
                      : "Changing SESSION_SECRET later signs everyone out and makes stored Google tokens unreadable, so set it once."}
                  </span>
                </p>
                {secrets.SESSION_SECRET && <Code text={envLines({}, secrets)} />}
              </>
            )}

            {step === "access" && (
              <>
                <h2>3. Who may sign in</h2>
                {state.access.signUps && (
                  <p>
                    New accounts sign up through this server&apos;s edition (with an invite while the beta is invite-only), so nobody has to be listed here. <Status ok yes="sign-ups on" no="" /> Addresses or a domain listed below are let in without an invite.
                  </p>
                )}
                <p>
                  {state.access.signUps ? "Listed now:" : "Only this Google account can open this server."} <Status ok={state.access.emails + state.access.domains > 0} yes={`${state.access.emails} address${state.access.emails === 1 ? "" : "es"}${state.access.domains ? `, ${state.access.domains} domain${state.access.domains === 1 ? "" : "s"}` : ""}`} no="nobody yet" />
                </p>
                <label className="setup-field">
                  <span>{state.access.signUps ? "Email addresses (ALLOWED_EMAILS)" : "Your Google account (ALLOWED_EMAILS)"}</span>
                  <input value={values.emails || ""} onChange={set("emails")} placeholder="you@gmail.com" spellCheck={false} />
                </label>
                {!state.access.signUps && (
                  <p className="muted">
                    A server belongs to one person. Your other inboxes are linked after you sign in; someone else runs a server of their own.
                  </p>
                )}
                {state.access.refused.map((r) => (
                  <p key={r.domain} className="setup-bad">
                    ALLOWED_DOMAINS: {r.domain} is ignored ({r.why}).
                  </p>
                ))}
              </>
            )}

            {step === "ai" && (
              <>
                <h2>4. AI</h2>
                <p>Sorting, drafts in your voice and your profile can run on any of these. Pick one now; you can change it any time after signing in.</p>
                <div className="setup-choices">
                  {(
                    [
                      ["rules", "Rules only", "Free, no key: sorting by rules and by how you handle each sender. Nothing to set."],
                      ["key", "A model key", "Your own Anthropic or OpenAI key (also Gemini, OpenRouter, any OpenAI-compatible endpoint)."],
                      ["ollama", "Ollama", "A model on this computer. Only a loopback address (localhost), so it has to run where the server runs."],
                      ["worker", "A worker", "`angel worker` on an always-on computer of yours runs Claude Code or Codex on your own plan."],
                    ] as [AiChoice, string, string][]
                  ).map(([id, title, text]) => (
                    <button key={id} type="button" className={`setup-choice${ai === id ? " on" : ""}`} onClick={() => setAi(id)}>
                      <b>{title}</b>
                      <span>{text}</span>
                    </button>
                  ))}
                </div>
                {ai === "rules" && (
                  <>
                    <p>Nothing to do. To make sure no model is ever used, even after a key is added, switch the other engines off in angel.config.ts:</p>
                    <Code text={`ai: {\n  engines: { rules: true, api: false, desktop: false, worker: false, agent: false },\n},`} />
                  </>
                )}
                {ai === "key" && (
                  <>
                    <p>
                      After signing in, paste it in <b>Settings → AI connections</b> (stored encrypted). Or put it in env, where it counts as that provider&apos;s first connection:{" "}
                      <Status ok={state.ai.anthropicKey || state.ai.openaiKey} yes={`${[state.ai.anthropicKey && "Anthropic", state.ai.openaiKey && "OpenAI"].filter(Boolean).join(" and ")} key in env`} no="no key in env" />
                    </p>
                    <Code text={"ANTHROPIC_API_KEY=   # or\nOPENAI_API_KEY="} />
                  </>
                )}
                {ai === "ollama" && <p>Start Ollama on this computer, then after signing in add it in <b>Settings → AI connections → Ollama</b> with its address (http://localhost:11434) and a model.</p>}
                {ai === "worker" && (
                  <p>
                    After signing in, open <b>Settings → AI connections → Workers</b> to make a worker token, then run <code>angel worker login</code> and <code>angel worker</code> on the computer that stays on. It connects out to this server; it needs no open port.
                  </p>
                )}
                <p>
                  <a className="btn" href="/?panel=ai">
                    Open AI connections
                  </a>{" "}
                  <span className="muted">(after you&apos;re signed in)</span>
                </p>
              </>
            )}

            {step === "storage" && (
              <>
                <h2>5. Storage and scheduled tasks</h2>
                <ul className="setup-checks">
                  <li>
                    Database: {state.storage.database === "postgres" ? "Postgres (DATABASE_URL)" : "the embedded Postgres (no DATABASE_URL), fine for one person on one machine"}.
                  </li>
                  <li>
                    Attachments wait in: <b>{state.storage.uploads === "none" ? "nowhere yet (attaching files is off)" : state.storage.uploads}</b>. Set in angel.config.ts <code>storage.uploads</code>.
                  </li>
                  <li>
                    Scheduled tasks (reminders, unsubscribe retries, auto triage): {state.storage.runner.on ? "the built-in runner is on" : "the built-in runner is off"} ({state.storage.runner.why}).
                  </li>
                </ul>
                <h3>The checklist</h3>
                <p className="muted">What the server prints at start-up. Re-check runs it again.</p>
                <ul className="setup-checks">
                  {state.checks.length === 0 && <li>✓ Nothing missing.</li>}
                  {state.checks.map((c) => (
                    <li key={`${c.key}:${c.message}`} className={c.level === "error" ? "setup-bad" : c.level === "warn" ? "setup-warn" : undefined}>
                      {c.level === "error" ? "✗" : c.level === "warn" ? "!" : "·"} {c.message}
                    </li>
                  ))}
                </ul>
              </>
            )}

            <div className="setup-nav">
              {at > 0 && (
                <button type="button" className="btn" onClick={() => setStep(STEPS[at - 1].id)}>
                  Back
                </button>
              )}
              <span className="spacer" />
              {at < STEPS.length - 1 && (
                <button type="button" className="btn primary" onClick={() => setStep(STEPS[at + 1].id)}>
                  Next: {STEPS[at + 1].title}
                </button>
              )}
            </div>
          </section>
        </div>

        <section className="setup-out">
          <h2>Your lines</h2>
          {cleaned.problems.map((p) => (
            <p key={p} className="setup-bad">
              {p}
            </p>
          ))}
          {state.platform === "vercel" ? (
            <>
              <p>
                Add these in the Vercel project (<b>Settings → Environment Variables</b>, Production), or from the project folder with the Vercel CLI. Each <code>vercel env add</code> of a secret asks for its value: paste the client secret and the values from step 2. Then redeploy.
              </p>
              <Code text={vercelLines(cleaned.values)} />
            </>
          ) : (
            <>
              <p>
                Put these in {fileName}
                {state.platform === "docker" ? ", then run docker compose up -d again." : state.platform === "server" ? ", then restart it." : ". The dev server picks the file up by itself; restart it if Re-check doesn't change."}
              </p>
              <Code text={envText} />
            </>
          )}
          {state.canWrite && (
            <div className="setup-write">
              <p>
                Or let this page write the lines without a secret (
                {Object.keys(cleaned.values).join(", ") || "fill in a field first"}) into .env.local for you. The secrets you paste yourself.
              </p>
              <label className="setup-field inline">
                <span>Setup code</span>
                <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="from the terminal: setup code xxxx-xxxx-xxxx" spellCheck={false} />
              </label>
              <button type="button" className="btn primary" onClick={write} disabled={!code || !Object.keys(cleaned.values).length || cleaned.problems.length > 0}>
                Write to .env.local
              </button>
              {wrote && <p className="setup-note">{wrote}</p>}
            </div>
          )}
          {missing.length > 0 && !state.configured && (
            <p className="muted">
              Still missing on this server: {missing.map((c) => c.key).join(", ")}. Press Re-check after changing env.
            </p>
          )}
          {state.configured && !state.demo && (
            <p>
              <a className="btn primary big" href="/api/auth/google">
                Sign in with Google
              </a>
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
