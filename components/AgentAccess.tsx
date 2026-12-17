"use client";
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { openDate } from "./format.ts";
import { agentRule, agentSetups } from "@/lib/agentdocs.ts";
import { OWNER_FALLBACK } from "@/lib/brand.ts";
import { PERMISSIONS, type Permission } from "@/lib/propose.ts";

type Token = {
  id: string;
  label: string;
  kind: "token" | "oauth";
  clientName: string;
  sendAllowed: boolean;
  canSend: boolean;
  mayAct: Permission[];
  createdAt: number;
  lastUsedAt: number | null;
};

// Connections that let Claude, Codex and other MCP clients use the app as you: apps that signed in
// once (OAuth) and pasted tokens (scripts, the angel command).
export function AgentAccess({ onClose }: { onClose: () => void }) {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [owner, setOwner] = useState(OWNER_FALLBACK);
  const [label, setLabel] = useState("Grok Bot");
  const [canSend, setCanSendNew] = useState(false);
  const [fresh, setFresh] = useState<{ label: string; token: string } | null>(null);
  const base = typeof location !== "undefined" ? location.origin : "http://localhost:3400";

  const load = () => api<{ tokens: Token[]; ownerName?: string }>("/api/tokens").then((r) => (setTokens(r.tokens), setOwner(r.ownerName || OWNER_FALLBACK)));
  const rule = agentRule(owner);
  useEffect(() => {
    load().catch(() => undefined);
  }, []);

  const create = async () => {
    const r = await api<{ id: string; token: string }>("/api/tokens", { method: "POST", json: { label, canSend } });
    setFresh({ label, token: r.token });
    load();
  };
  const toggleSend = async (t: Token) => {
    await api(`/api/tokens/${t.id}`, { method: "PATCH", json: { canSend: !t.canSend } });
    load();
  };
  // What the agent may do in the inbox without asking; everything else becomes a proposal.
  const toggleMay = async (t: Token, p: Permission) => {
    const mayAct = t.mayAct.includes(p) ? t.mayAct.filter((x) => x !== p) : [...t.mayAct, p];
    await api(`/api/tokens/${t.id}`, { method: "PATCH", json: { mayAct } });
    load();
  };
  const revoke = async (t: Token) => {
    const what = t.kind === "oauth" ? `Disconnect ${t.label}? It will have to sign in again.` : "Revoke this token? Agents using it lose access immediately.";
    if (!confirm(what)) return;
    const id = t.id;
    await api(`/api/tokens/${id}`, { method: "DELETE" });
    load();
  };

  const token = fresh?.token || "<token>";
  const setups = agentSetups(base, token);
  const [agent, setAgent] = useState(setups[0].id);
  const setup = setups.find((s) => s.id === agent) || setups[0];
  const [copied, setCopied] = useState("");
  const copy = (what: string, text: string) =>
    navigator.clipboard?.writeText(text).then(
      () => (setCopied(what), setTimeout(() => setCopied(""), 1500)),
      () => undefined,
    );

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="agent-panel" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>Agent access</h2>
          <span className="spacer" />
          <button className="icon-btn" onClick={onClose}>
            ×
          </button>
        </div>
        <p className="muted">
          Connect each app once: add the server URL in Codex, ChatGPT, Claude or Hermes and approve the sign-in page it opens. It stays
          connected in every new chat until you disconnect it here. Pasted tokens are for scripts and the angel command.
        </p>
        <p className="muted">
          Agents can read, search, triage and draft in all your linked inboxes. Everything an agent writes waits
          in Agent drafts (G then Q), where you edit, send, send back or discard it. Turn on "Can send after you review" to let it send an
          email you approved in the conversation; it sends exactly the preview you saw, within 2 hours.
        </p>
        <div className="agent-create">
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name, e.g. Claude Code on MacBook" />
          <button className="btn primary" onClick={create}>
            Create token
          </button>
        </div>
        <label className="agent-check">
          <input type="checkbox" checked={canSend} onChange={(e) => setCanSendNew(e.target.checked)} /> Can send after you review the email in the
          conversation
        </label>
        {fresh && (
          <div className="agent-fresh">
            <strong>Copy this token now. It won't be shown again.</strong>
            <code className="agent-code">{fresh.token}</code>
            <span className="muted">The setup below now includes it.</span>
          </div>
        )}
        <h3>Connect an agent</h3>
        <div className="agent-tabs" role="tablist">
          {setups.map((s) => (
            <button key={s.id} role="tab" aria-selected={s.id === setup.id} className={s.id === setup.id ? "chip on" : "chip"} onClick={() => setAgent(s.id)}>
              {s.name}
            </button>
          ))}
        </div>
        <p className="muted">{setup.steps}</p>
        {!setup.signIn && !fresh && <p className="muted">Create a token above first; it is filled in below.</p>}
        <div className="agent-code-head">
          <span className="muted">{setup.codeLabel}</span>
          <button className="link-btn" onClick={() => copy("code", setup.code)}>
            {copied === "code" ? "Copied" : "Copy"}
          </button>
        </div>
        <code className="agent-code pre">{setup.code}</code>
        <div className="agent-code-head">
          <span className="muted">Instruction for the agent (same text for every agent)</span>
          <button className="link-btn" onClick={() => copy("rule", rule)}>
            {copied === "rule" ? "Copied" : "Copy"}
          </button>
        </div>
        <code className="agent-code pre prose">{rule}</code>
        <h3>Connected agents</h3>
        {!tokens.length && <p className="muted">None yet.</p>}
        {tokens.map((t) => (
          <div key={t.id} className="agent-row">
            <span title={t.clientName ? `Signed in as the app "${t.clientName}"` : undefined}>
              {t.label}
              <span className="muted"> · {t.kind === "oauth" ? "signed in" : "token"}</span>
            </span>
            <label
              className="agent-check small"
              title={t.sendAllowed ? "Send emails you approved in the conversation" : "This app didn't ask to send; connect it again to allow sending"}
            >
              <input type="checkbox" checked={t.canSend && t.sendAllowed} disabled={!t.sendAllowed} onChange={() => toggleSend(t)} /> can send
            </label>
            <span className="muted">
              made {openDate(t.createdAt)}
              {t.lastUsedAt ? ` · last used ${openDate(t.lastUsedAt)}` : " · never used"}
            </span>
            <button className="link-btn danger" onClick={() => revoke(t)}>
              {t.kind === "oauth" ? "Disconnect" : "Revoke"}
            </button>
            <div className="agent-perms" title="Anything else (archive, trash, unsubscribe, reminders) waits for you in Agent proposals">
              May do without asking:
              {PERMISSIONS.map((p) => (
                <label key={p.id}>
                  <input type="checkbox" checked={t.mayAct.includes(p.id)} onChange={() => toggleMay(t, p.id)} /> {p.label}
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
