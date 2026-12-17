"use client";
import { useEffect, useState, type ReactNode } from "react";
import { AGENT_APPS, agentOf, agentRule, agentSetups, type AgentApp } from "@/lib/agentdocs.ts";
import { APP_NAME, OWNER_FALLBACK } from "@/lib/brand.ts";
import { DRAFT_DEFAULT, PROFILE_DEFAULT, VOICE_DEFAULT, VOICE_OFF, isOpenAi, kindOf, callCost, dollars, keyWarning, maskKey, pricePerM, type ModelInfo, type Provider, type ProviderState } from "@/lib/ai.ts";
import { usd } from "@/lib/autotriage.ts";
import type { PanelStat } from "@/lib/edition.ts";
import { api } from "./api.ts";
import { StatStrip } from "./EditionPanels.tsx";
import { openDate } from "./format.ts";
import { Icon } from "./icons.tsx";
import { Card, Row } from "./SettingsCard.tsx";

type Token = { id: string; label: string; kind: "token" | "oauth"; clientName: string; sendAllowed: boolean; canSend: boolean; paused: boolean; lastUsedAt: number | null; createdAt: number };
// The Mac app's one-click connect (desktop/preload.cjs → desktop/agents.mjs); absent in a browser.
type LocalAgent = { app: string; auth: "token" | "signin"; cli: boolean; installed: boolean };
type LocalStatus = { host: string; agents: Record<string, LocalAgent> };
type Desktop = { agents: { status(): Promise<LocalStatus>; install(id: string, token: string): Promise<{ note?: string }>; remove(id: string): Promise<unknown> } };
const desktop = () => (typeof window === "undefined" ? null : (window as unknown as { sterlingDesktop?: Desktop }).sterlingDesktop || null);
// Electron wraps errors from the app as "Error invoking remote method 'x': Error: message".
const plain = (e: unknown) => String((e as Error)?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
type Page = {
  providers: Provider[];
  states: ProviderState[];
  nextEndpoint: string | null;
  models: ModelInfo[];
  profile: { choice: string; runsOn: string | null; missing: string | null; tokens: { input: number; output: number } };
  draft: { choice: string; missing: string | null; tokens: { input: number; output: number } };
  voice?: { choice: string; missing: string | null; waiting?: boolean };
  house?: boolean;
  usage?: { month: string; stats: PanelStat[]; totalCalls: number; costUsd: number };
  triage: { account: string; enabled: boolean; model: string; label?: string; missing: string | null }[];
  checked?: { error: string | null; info: string } | null;
};
type View = { kind: "list" } | { kind: "agent"; id: string } | { kind: "provider"; id: string };

// Connect and remove on this Mac. Agents that take a token get one of their own, named for this Mac
// ("Claude Code on <this Mac's name>"); connecting again replaces it, removing revokes it.
function useLocal(tokens: Token[] | null, onChanged: () => void) {
  const [st, setSt] = useState<LocalStatus | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ id: string; ok: boolean; text: string } | null>(null);
  const refresh = () =>
    desktop()
      ?.agents.status()
      .then(setSt)
      .catch(() => undefined);
  useEffect(() => {
    void refresh();
  }, []);
  const thisMac = (id: string) => (tokens || []).filter((t) => t.kind === "token" && st && t.label === `${st.agents[id]?.app} on ${st.host}`);
  const run = async (id: string, fn: () => Promise<string>) => {
    setBusy(id);
    setMsg(null);
    try {
      setMsg({ id, ok: true, text: await fn() });
    } catch (e) {
      setMsg({ id, ok: false, text: plain(e) });
    } finally {
      setBusy("");
      void refresh();
      onChanged();
    }
  };
  const install = (id: string) =>
    run(id, async () => {
      const d = desktop()!;
      const a = st!.agents[id];
      let made = "";
      try {
        let token = "";
        if (a.auth === "token") {
          for (const t of thisMac(id)) await api(`/api/tokens/${t.id}`, { method: "DELETE" });
          const r = await api<{ id: string; token: string }>("/api/tokens", { method: "POST", json: { label: `${a.app} on ${st!.host}`, canSend: false } });
          made = r.id;
          token = r.token;
        }
        const r = await d.agents.install(id, token);
        return `Connected in ${a.app}. ${r.note || ""}`.trim();
      } catch (e) {
        if (made) await api(`/api/tokens/${made}`, { method: "DELETE" }).catch(() => undefined);
        throw e;
      }
    });
  const remove = (id: string) =>
    run(id, async () => {
      await desktop()!.agents.remove(id);
      for (const t of thisMac(id)) await api(`/api/tokens/${t.id}`, { method: "DELETE" });
      return `Removed from ${st!.agents[id].app} on this Mac`;
    });
  return { st, busy, msg, install, remove };
}
type Local = ReturnType<typeof useLocal>;

// Settings → AI connections. Two kinds, like the ChatGPT and Claude apps' connector lists: agents that
// use the app as the owner over MCP (everything they write waits in Agent drafts), and the model
// providers Sterling Mail calls itself for auto triage and the profile. A row opens its own page.
export function AiConnections({ onOtherApps, onTriage, workers }: { onOtherApps: () => void; onTriage: () => void; workers?: ReactNode }) {
  const [view, setView] = useState<View>({ kind: "list" });
  const [d, setD] = useState<Page | null>(null);
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [owner, setOwner] = useState(OWNER_FALLBACK);
  const [error, setError] = useState("");
  const loadTokens = () =>
    api<{ tokens: Token[]; ownerName?: string }>("/api/tokens")
      .then((r) => (setTokens(r.tokens), setOwner(r.ownerName || OWNER_FALLBACK)))
      .catch((e: Error) => setError(e.message));
  const local = useLocal(tokens, () => void loadTokens());
  useEffect(() => {
    api<Page>("/api/ai")
      .then(setD)
      .catch((e: Error) => setError(e.message));
    void loadTokens();
  }, []);
  // Opening a page starts at its top. (scrollTo returns a promise in newer browsers; an effect may
  // only return its clean-up.)
  useEffect(() => {
    document.querySelector(".settings-page")?.scrollTo(0, 0);
  }, [view]);

  if (view.kind === "agent") {
    const app = AGENT_APPS.find((a) => a.id === view.id)!;
    return <AgentPage app={app} owner={owner} tokens={(tokens || []).filter((t) => agentOf(t) === app.id)} local={local} onBack={() => setView({ kind: "list" })} onChanged={loadTokens} />;
  }
  if (view.kind === "provider" && d) {
    const p = d.providers.find((x) => x.id === kindOf(view.id))!;
    // A new endpoint has no state yet: an empty one, named by the provider.
    const s = d.states.find((x) => x.id === view.id) || { ...d.states.find((x) => x.id === p.id)!, id: view.id, set: false, source: null, last4: "", base: "", model: "", price: null, info: "", checkedAt: null, checkError: null, name: "" };
    return <ProviderPage key={view.id} p={p} s={s} models={d.models} onBack={() => setView({ kind: "list" })} onSaved={setD} />;
  }

  const others = (tokens || []).filter((t) => !agentOf(t));
  // The switch: off pauses every connection of that agent (it stays set up, so on again is instant).
  // With none yet, on connects it here in the Mac app, or opens its setup page.
  const toggle = async (a: AgentApp, mine: Token[], on: boolean) => {
    if (mine.length) {
      setError("");
      await Promise.all(mine.map((t) => api(`/api/tokens/${t.id}`, { method: "PATCH", json: { paused: on } }))).catch((e: Error) => setError(e.message));
      return loadTokens();
    }
    if (a.local && local.st?.agents[a.id]?.cli) return local.install(a.id);
    setView({ kind: "agent", id: a.id });
  };
  return (
    <>
      <h1>AI connections</h1>
      <p className="muted settings-lead">Connect the AI tools you use. Agents work in your mail as you, and everything they write waits in Agent drafts until you send it. Model providers are what {APP_NAME} itself calls for auto triage, your profile and Draft for me.</p>
      {d?.usage && !d.house && (
        <Card
          title={`AI activity · ${d.usage.month}`}
          aside={d.usage.totalCalls > 0 ? <span className="muted">{d.usage.totalCalls} calls · ~{usd(d.usage.costUsd)} est.</span> : undefined}
        >
          <StatStrip stats={d.usage.stats} />
        </Card>
      )}
      <Card
        title="Agents"
        aside={
          <button className="link-btn" onClick={onOtherApps}>
            Other apps and tokens…
          </button>
        }
      >
        {AGENT_APPS.map((a) => {
          const mine = (tokens || []).filter((t) => agentOf(t) === a.id);
          const last = Math.max(0, ...mine.map((t) => t.lastUsedAt || 0));
          const on = mine.some((t) => !t.paused);
          const busy = local.busy === a.id;
          const msg = local.msg?.id === a.id ? local.msg : null;
          const note = busy
            ? local.st?.agents[a.id]?.auth === "signin"
              ? `Connecting… approve ${APP_NAME} in the browser page that opened`
              : "Connecting…"
            : !tokens
              ? "…"
              : mine.length
                ? `${on ? "" : "Off · "}${mine.length > 1 ? `${mine.length} connections · ` : ""}${last ? `Last used ${openDate(last)}` : "Not used yet"}`
                : a.about;
          return (
            <Row key={a.id} title={<AppName name={a.name} />} note={msg ? <span className={msg.ok ? "" : "danger"}>{msg.text}</span> : note}>
              <button className="btn" onClick={() => setView({ kind: "agent", id: a.id })}>
                {mine.length ? "Manage" : "Set up"}
              </button>
              <input type="checkbox" className="switch" checked={on} disabled={busy || !tokens} onChange={() => void toggle(a, mine, on)} aria-label={`${a.name} ${on ? "on" : "off"}`} />
            </Row>
          );
        })}
        {others.length > 0 && (
          <Row title={<AppName name="Other apps" />} note={others.map((t) => t.label).join(", ")}>
            <button className="btn" onClick={onOtherApps}>
              Manage
            </button>
          </Row>
        )}
      </Card>
      <Card title={`Models ${APP_NAME} calls`} aside={<span className="muted">your API keys, your bill</span>}>
        {!d && <Row title={error || "Loading…"} />}
        {/* One row per provider; more OpenAI-compatible endpoints get rows of their own once saved. */}
        {d?.states
          .filter((s) => s.id === s.kind || s.set)
          .map((s) => {
            const p = d.providers.find((x) => x.id === s.kind)!;
            return (
              <Row key={s.id} title={<AppName name={s.id === s.kind && !s.set ? p.name : s.name} />} note={s.set ? providerNote(p, s) : p.about}>
                {s.set && <span className={s.checkError ? "settings-tag warn" : "settings-tag"}>{s.checkError ? "Check failed" : "Connected"}</span>}
                <button className="btn" onClick={() => setView({ kind: "provider", id: s.id })}>
                  {s.set ? "Manage" : "Connect"}
                </button>
              </Row>
            );
          })}
        {d?.nextEndpoint && d.nextEndpoint !== "openai" && (
          <Row title="Another OpenAI-compatible endpoint" note="Groq, Together, xAI, a second OpenAI account… up to five, each with its own key and model.">
            <button className="btn" onClick={() => setView({ kind: "provider", id: d.nextEndpoint! })}>
              Add
            </button>
          </Row>
        )}
      </Card>
      {workers}
      {d && <UsesCard d={d} onSaved={setD} onTriage={onTriage} />}
      {d && error && <p className="danger">{error}</p>}
    </>
  );
}

function AppName({ name }: { name: string }) {
  const initials = name === "Other apps" ? "+" : name.replace(/^Google /, "").trim().slice(0, 1).toUpperCase() || name[0];
  return (
    <span className="ai-name">
      <span className="ai-mark" aria-hidden>
        {initials}
      </span>
      {name}
    </span>
  );
}

function providerNote(p: Provider, s: ProviderState): string {
  const key = !p.needsKey ? (s.base || p.defaultBase).replace(/^https?:\/\//, "") : s.source === "env" ? `${maskKey(s.last4)} from ${p.envKey} in Vercel` : `Key ${maskKey(s.last4)}`;
  const model = p.anyModel ? (s.model ? ` · ${s.model}${s.price ? ` (${dollars(s.price.inPerM)} / ${dollars(s.price.outPerM)} per M)` : ""}` : isOpenAi(s) ? " · GPT-5.6 Sol and Luna are in the menus" : " · choose a model") : "";
  const extra = s.checkError ? ` · ${s.checkError.split(":")[0]}` : s.info ? ` · ${s.info}` : "";
  return `${key}${model}${extra}`;
}

// What runs on the providers: auto triage per inbox (chosen on its own page) and the profile.
function UsesCard({ d, onSaved, onTriage }: { d: Page; onSaved: (p: Page) => void; onTriage: () => void }) {
  const [error, setError] = useState("");
  const label = (id: string) => d.models.find((m) => m.id === id)?.label || id;
  const on = d.triage.filter((t) => t.enabled);
  const save = async (json: { profileModel: string } | { draftModel: string } | { voiceModel: string }) => {
    setError("");
    try {
      onSaved(await api<Page>("/api/ai", { method: "POST", json }));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const drafter = d.models.find((m) => m.id === d.draft.choice);
  const draftCost = drafter?.ai && drafter.priced !== false ? callCost(drafter, d.draft.tokens.input, d.draft.tokens.output) : null;
  const draftNote =
    d.draft.missing ||
    (d.draft.choice === DRAFT_DEFAULT
      ? d.house
        ? `Your worker when one is online, else your own key, else ${APP_NAME}'s models. The Mac app always uses Claude Code on your plan.`
        : "Your worker when one is online, else Claude Sonnet with an Anthropic key. The Mac app always uses Claude Code on your plan."
      : `Every draft from the iPhone and browsers${draftCost != null ? `, about ${usd(draftCost)} each` : ""}. The Mac app still uses Claude Code on your plan.`);
  const chosen = d.models.find((m) => m.id === d.profile.choice);
  const cost = chosen?.ai && chosen.priced !== false ? callCost(chosen, d.profile.tokens.input, d.profile.tokens.output) : null;
  const profileNote = d.profile.missing || (d.profile.runsOn ? `Runs on ${d.profile.runsOn}${cost != null ? `, about ${usd(cost)} an inbox, once` : ""}. Written once per inbox after the mailbox study.` : "");
  return (
    <Card title="What runs on them">
      <Row
        title="Auto triage"
        note={
          <>
            {on.length ? on.map((t) => `${t.account}: ${t.model === "agent" ? "Claude Code on your Mac" : t.label || label(t.model)}`).join(" · ") : "Off for every inbox"}
            {on
              .filter((t) => t.missing)
              .map((t) => (
                <span key={t.account} className="danger ai-missing">
                  {t.account}: {t.missing}
                </span>
              ))}
          </>
        }
      >
        <button className="btn" onClick={onTriage}>
          Choose…
        </button>
      </Row>
      <Row title="Your profile" note={<span className={d.profile.missing ? "danger" : ""}>{profileNote}</span>}>
        <select value={d.profile.choice} onChange={(e) => save({ profileModel: e.target.value })} aria-label="What writes your profile">
          <option value={PROFILE_DEFAULT}>Automatic</option>
          {d.models
            .filter((m) => m.ai || m.id === "agent" || m.id === "worker")
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
        </select>
      </Row>
      <Row title="Draft for me" note={<span className={d.draft.missing ? "danger" : ""}>{draftNote}</span>}>
        <select value={d.draft.choice} onChange={(e) => save({ draftModel: e.target.value })} aria-label="What writes Draft for me">
          <option value={DRAFT_DEFAULT}>Automatic</option>
          {d.models
            .filter((m) => m.ai)
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
        </select>
      </Row>
      {d.voice && (
        <Row
          title="Voice by kind of contact"
          note={
            <span className={d.voice.missing ? "danger" : ""}>
              {d.voice.missing ||
                (d.voice.choice === VOICE_OFF
                  ? "Off. When on, it learns from your sent mail how you write to clients, your team, vendors, for scheduling and to friends, and keeps learning from what you change in drafts."
                  : d.voice.waiting
                    ? "On, but there is no AI model to write it yet: add one above. Until then nothing is read."
                    : "Learns from your sent mail how you write to each kind of contact (the first within a day), then from what you change in drafts (looked at each week) and, now and then, your newer mail. Draft for me uses the kind each email is to.")}
            </span>
          }
        >
          <select value={d.voice.choice} onChange={(e) => save({ voiceModel: e.target.value })} aria-label="What learns your voice by kind of contact">
            <option value={VOICE_DEFAULT}>Automatic</option>
            <option value={VOICE_OFF}>Off</option>
            {d.models
              .filter((m) => m.ai)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
          </select>
        </Row>
      )}
      {error && <Row title={<span className="danger">{error}</span>} />}
    </Card>
  );
}

function Back({ onBack }: { onBack: () => void }) {
  return (
    <button className="link-btn ai-back" onClick={onBack}>
      <Icon name="back" size={14} /> AI connections
    </button>
  );
}

function useCopy() {
  const [copied, setCopied] = useState("");
  const copy = (what: string, text: string) =>
    navigator.clipboard?.writeText(text).then(
      () => (setCopied(what), setTimeout(() => setCopied(""), 1500)),
      () => undefined,
    );
  return { copied, copy };
}

// One agent: its setup steps (one tab per way in), the instruction, and its connections.
function AgentPage({ app, owner, tokens, local, onBack, onChanged }: { app: AgentApp; owner: string; tokens: Token[]; local: Local; onBack: () => void; onChanged: () => void }) {
  const rule = agentRule(owner);
  const [fresh, setFresh] = useState("");
  const [error, setError] = useState("");
  const base = typeof location !== "undefined" ? location.origin : "http://localhost:3400";
  const setups = agentSetups(base, fresh || "<token>").filter((s) => app.setups.includes(s.id));
  const [which, setWhich] = useState(setups[0].id);
  const setup = setups.find((s) => s.id === which) || setups[0];
  const { copied, copy } = useCopy();
  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
    onChanged();
  };
  const create = () =>
    act(async () => {
      const r = await api<{ token: string }>("/api/tokens", { method: "POST", json: { label: app.name, canSend: false } });
      setFresh(r.token);
    });
  const revoke = (t: Token) => {
    if (confirm(t.kind === "oauth" ? `Disconnect ${t.label}? It will have to sign in again.` : `Revoke ${t.label}'s token? It loses access immediately.`)) void act(() => api(`/api/tokens/${t.id}`, { method: "DELETE" }));
  };
  return (
    <>
      <Back onBack={onBack} />
      <h2 className="ai-title">
        <AppName name={app.name} />
      </h2>
      <p className="muted settings-lead">{app.about}. It reads, searches and drafts in your linked inboxes; everything it writes waits in Agent drafts until you send it.</p>
      {app.local && <ThisMac app={app} local={local} />}
      <Card title={app.local && local.st ? "Other ways to connect" : "Connect"}>
        {setups.length > 1 && (
          <div className="ai-tabs" role="tablist">
            {setups.map((s) => (
              <button key={s.id} role="tab" aria-selected={s.id === setup.id} className={s.id === setup.id ? "chip on" : "chip"} onClick={() => setWhich(s.id)}>
                {s.name}
              </button>
            ))}
          </div>
        )}
        <div className="ai-steps">
          <p>{setup.steps}</p>
          {!setup.signIn && (
            <div className="ai-token">
              {fresh ? (
                <>
                  <strong>Copy this token now; it isn't shown again.</strong> It is filled in below.
                </>
              ) : (
                <>
                  <span>This one uses a token instead of signing in.</span>
                  <button className="btn" onClick={create}>
                    Create a token
                  </button>
                </>
              )}
            </div>
          )}
          <div className="agent-code-head">
            <span className="muted">{setup.codeLabel}</span>
            <button className="link-btn" onClick={() => copy("code", setup.code)}>
              {copied === "code" ? "Copied" : "Copy"}
            </button>
          </div>
          <code className="agent-code pre">{setup.code}</code>
          <div className="agent-code-head">
            <span className="muted">Instruction for the agent</span>
            <button className="link-btn" onClick={() => copy("rule", rule)}>
              {copied === "rule" ? "Copied" : "Copy"}
            </button>
          </div>
          <code className="agent-code pre prose">{rule}</code>
        </div>
      </Card>
      <Card title="Connections">
        {!tokens.length && <Row title="Not connected yet" note={`Once it signs in (or uses its token) it shows here, with when it last used ${APP_NAME}.`} />}
        {tokens.map((t) => (
          <Row key={t.id} title={t.label} note={`${t.paused ? "Off · " : ""}${t.kind === "oauth" ? `Signed in${t.clientName ? ` as ${t.clientName}` : ""}` : "Token"} · connected ${openDate(t.createdAt)} · ${t.lastUsedAt ? `last used ${openDate(t.lastUsedAt)}` : "not used yet"}`}>
            <label className="settings-switch-label" title={t.sendAllowed ? "Send an email you approved in the conversation, exactly as previewed, within 2 hours" : "This app didn't ask to send; connect it again to allow sending"}>
              <span className="muted">Can send approved</span>
              <input
                type="checkbox"
                className="switch"
                checked={t.canSend && t.sendAllowed}
                disabled={!t.sendAllowed}
                onChange={() => act(() => api(`/api/tokens/${t.id}`, { method: "PATCH", json: { canSend: !t.canSend } }))}
                aria-label={`${t.label} can send approved emails`}
              />
            </label>
            <label className="settings-switch-label" title={`Off: it stays set up but can't use ${APP_NAME} until you turn it back on`}>
              <span className="muted">On</span>
              <input type="checkbox" className="switch" checked={!t.paused} onChange={() => act(() => api(`/api/tokens/${t.id}`, { method: "PATCH", json: { paused: !t.paused } }))} aria-label={`${t.label} on`} />
            </label>
            <button className="btn danger" onClick={() => revoke(t)}>
              {t.kind === "oauth" ? "Disconnect" : "Revoke"}
            </button>
          </Row>
        ))}
        {error && <Row title={<span className="danger">{error}</span>} />}
      </Card>
    </>
  );
}

// One click in the Mac app: set it up in the agent on this Mac, or take it out again. In a browser,
// a pointer to the Mac app.
function ThisMac({ app, local }: { app: AgentApp; local: Local }) {
  if (!desktop()) {
    return (
      <Card title="On your Mac">
        <Row title={`One click in ${APP_NAME} for Mac`} note={`Open Settings → AI connections in the Mac app and turn ${app.name} on; it sets it up in the agent for you. Or use the steps below.`} />
      </Card>
    );
  }
  const a = local.st?.agents[app.id];
  const busy = local.busy === app.id;
  const msg = local.msg?.id === app.id ? local.msg : null;
  return (
    <Card title="On this Mac">
      <Row
        title={!a ? "Checking…" : !a.cli ? `${a.app} isn't on this Mac` : a.installed ? `Set up in ${a.app}` : `Not set up in ${a.app} yet`}
        note={
          msg ? (
            <span className={msg.ok ? "" : "danger"}>{msg.text}</span>
          ) : busy ? (
            a?.auth === "signin" ? `Approve ${APP_NAME} in the browser page that opened…` : "Connecting…"
          ) : a?.auth === "signin" ? (
            `${a.app} signs in: one Approve in your browser, then it stays connected.`
          ) : (
            `Adds ${APP_NAME} to ${a?.app || app.name} with a token of its own for this Mac. No sign-in step.`
          )
        }
      >
        {a?.installed && (
          <button className="btn danger" disabled={busy} onClick={() => void local.remove(app.id)}>
            Remove
          </button>
        )}
        {a?.cli && (
          <button className={a.installed ? "btn" : "btn primary"} disabled={busy} onClick={() => void local.install(app.id)}>
            {busy ? "Connecting…" : a.installed ? "Reconnect" : "Connect"}
          </button>
        )}
      </Row>
    </Card>
  );
}

// One provider: the key (only its last 4 ever shown), the endpoint and model where it needs them,
// Check, Remove, and its models with prices.
function ProviderPage({ p, s, models, onBack, onSaved }: { p: Provider; s: ProviderState; models: ModelInfo[]; onBack: () => void; onSaved: (d: Page) => void }) {
  const [key, setKey] = useState("");
  const [base, setBase] = useState(s.base || p.defaultBase);
  const [model, setModel] = useState(s.model);
  const [name, setName] = useState(s.id === s.kind && !s.set ? "" : s.name === p.name ? "" : s.name);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const saved = s.source === "saved";
  const dirty = !!key.trim() || (p.needsBase && base !== s.base) || (p.anyModel && model !== s.model) || (p.id === "openai" && name !== (s.name === p.name ? "" : s.name)) || (!p.needsKey && !s.set);
  const run = async (what: string, fn: () => Promise<Page>) => {
    setBusy(what);
    setMsg(null);
    try {
      const r = await fn();
      onSaved(r);
      const err = what === "check" ? r.checked?.error : what === "save" ? r.states.find((x) => x.id === s.id)?.checkError : null;
      setMsg(
        what === "remove"
          ? { ok: true, text: "Removed" }
          : err
            ? { ok: false, text: what === "check" ? err : `Saved, but the check failed: ${err}` }
            : { ok: true, text: what === "check" ? (p.needsKey ? "The key works" : "It answers") : "Saved and checked" },
      );
      setKey("");
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy("");
    }
  };
  const save = () =>
    run("save", () =>
      api<Page>("/api/ai", { method: "POST", json: { provider: s.id, key: key || undefined, base: p.needsBase ? base : undefined, model: p.anyModel ? model : undefined, name: p.id === "openai" ? name : undefined } }),
    );
  const check = () => run("check", () => api<Page>("/api/ai", { method: "POST", json: { provider: s.id, check: true } }));
  const remove = () =>
    confirm(`Remove ${s.set ? s.name : p.name}? Anything set to use it stops until you add it again.`) &&
    run("remove", async () => {
      const r = await api<Page>(`/api/ai?provider=${s.id}`, { method: "DELETE" });
      if (s.id !== s.kind) onBack();
      return r;
    });
  const warn = key.trim() ? keyWarning(p.id, key.trim()) : "";
  const mine = models.filter((m) => m.conn === s.id);
  return (
    <>
      <Back onBack={onBack} />
      <h2 className="ai-title">
        <AppName name={s.set && p.id === "openai" ? s.name : p.name} />
      </h2>
      <p className="muted settings-lead">{p.about} {APP_NAME} calls it for auto triage, your profile and Draft for me when you choose one of its models; it never sends mail.</p>
      <Card
        title={p.needsKey ? "API key" : "Connection"}
        aside={
          <a className="link-btn" href={p.keyUrl} target="_blank" rel="noreferrer">
            Get a key <Icon name="external" size={12} />
          </a>
        }
      >
        <Row
          title={!p.needsKey ? (s.set ? "Connected" : "Not connected yet") : s.set ? maskKey(s.last4) : "No key yet"}
          note={
            s.checkError && !msg ? (
              <span className="danger">Last check: {s.checkError}</span>
            ) : !p.needsKey
              ? `No key: ${APP_NAME} calls Ollama on this computer only.`
              : s.source === "env"
              ? `From ${p.envKey} in Vercel. A key saved here takes its place.`
              : saved
                ? `Saved, encrypted${s.checkedAt ? ` · checked ${openDate(s.checkedAt)}` : ""}${s.info ? ` · ${s.info}` : ""}`
                : "Stored encrypted. After saving, only its last 4 characters are ever shown."
          }
        >
          {s.set && (
            <button className="btn" disabled={!!busy} onClick={check}>
              {busy === "check" ? "Checking…" : "Check"}
            </button>
          )}
          {(saved || (s.source === "env" && (s.model || s.id !== s.kind))) && (
            <button className="btn danger" disabled={!!busy} onClick={remove}>
              Remove
            </button>
          )}
        </Row>
        <div className="ai-form">
          {p.id === "openai" && (
            <label>
              <span>Name</span>
              <input spellCheck={false} placeholder="OpenAI, Groq, Together…" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          {p.needsKey && (
            <label>
              <span>{s.set ? "Replace the key" : "API key"}</span>
              <input type="password" autoComplete="off" spellCheck={false} placeholder={p.keyHint} value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === "Enter" && dirty && save()} />
            </label>
          )}
          {warn && <span className="ai-warn">{warn}</span>}
          {p.needsBase && (
            <label>
              <span>Endpoint</span>
              <input type="url" spellCheck={false} placeholder={p.defaultBase} value={base} onChange={(e) => setBase(e.target.value)} />
            </label>
          )}
          {p.anyModel && (
            <label>
              <span>Model</span>
              <input
                spellCheck={false}
                placeholder={p.id === "openrouter" ? "author/model, from openrouter.ai/models" : p.id === "ollama" ? "a model you pulled, like llama3.3" : "the endpoint's model id, like gpt-5.6-sol"}
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
            </label>
          )}
          <div className="ai-form-foot">
            {msg && <span className={msg.ok ? "muted" : "danger"}>{msg.text}</span>}
            <span className="spacer" />
            <button className="btn primary" disabled={!dirty || !!busy} onClick={save}>
              {busy === "save" ? "Saving…" : s.set ? "Save" : "Connect"}
            </button>
          </div>
        </div>
      </Card>
      <Card title="Models" aside={<span className="muted">list prices</span>}>
        {p.presets.map((m) => (
          <Row key={m.id} title={m.label} note={`${m.note} · ${pricePerM(m)}`}>
            <code className="ai-id">{m.id}</code>
          </Row>
        ))}
        {p.anyModel && (
          <Row
            title={s.model || "No model chosen"}
            note={
              s.model
                ? p.id === "openrouter"
                  ? `${pricePerM(s.price)}; OpenRouter reports each call's actual cost`
                  : p.id === "ollama"
                    ? "Free: it runs on this computer"
                    : `${pricePerM(s.price)}; runs with it show $0`
                : "Type the model id above; it then appears in the auto triage, profile and Draft for me menus."
            }
          />
        )}
        {!s.set && !p.anyModel && <Row title="Connect to use these" note="They then appear in the auto triage and profile menus." />}
        {s.set && mine.length > 0 && <Row title="Where to choose them" note="Auto triage (per inbox), Your profile and Draft for me, on the AI connections page." />}
      </Card>
    </>
  );
}
