"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { VOICE_MAX, type VoiceFile } from "@/lib/voice.ts";
import { api } from "./api.ts";
import { keyName } from "./commands.ts";
import { OWNER_FALLBACK } from "@/lib/brand.ts";

type Data = { account: string; name?: string; voice: VoiceFile; hasKey: boolean };

// The example signs off with the inbox's own first name, when it has one.
const placeholder = (name: string | null) => `How you write email, in your own words. For example:

Short. Two to four sentences unless it needs more.
"Hey Sam," for people I know, "Hi Sam," for new ones. Sign off ${name ? `"${name}"` : "with my first name"}, never "Best regards".
Straight to the point, no "I hope this finds you well".
Warm with clients, blunt with vendors. I say yes or no clearly and propose a time instead of asking for one.`;

const STARTERS: { label: string; text: string }[] = [
  {
    label: "Crisp & direct",
    text: `Short and direct — two to four sentences unless details truly require more.
Open with "Hi [Name]," (or "Hey [Name]," for people I know well).
Skip filler like "I hope this email finds you well" and "just circling back".
State the answer or next step in the first sentence; propose specific times instead of asking "when works?".
Sign off with my first name only.`,
  },
  {
    label: "Warm & personal",
    text: `Warm, natural, and conversational — write like a thoughtful colleague, not a corporate template.
Acknowledge what the person said before answering.
Keep paragraphs short and easy to scan.
Sign off with "Best," or "Thanks," and my first name.`,
  },
  {
    label: "Executive brief",
    text: `Brief and structured. Lead with the decision, recommendation, or bottom line.
Use short bullet points only when listing 3+ items or action owners.
Keep tone calm, clear, and decisive. Avoid hedging ("maybe", "just", "kind of").
Sign off with my first name.`,
  },
];

// The voice file Draft for me (⌘J) writes from, for one inbox. Opened from "How you use email" and
// from the note under a draft. It sits over everything, so it owns the keyboard while open.
export function VoiceEditor({ account, onClose }: { account: string; onClose: (saved?: VoiceFile) => void }) {
  const call = <T,>(path: string, init: RequestInit & { json?: unknown } = {}) => api<T>(path, { ...init, headers: account ? { "x-sm-account": account } : undefined });
  const [d, setD] = useState<Data | null>(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    call<Data>("/api/voice")
      .then((r) => {
        setD(r);
        setText(r.voice.text);
        setTimeout(() => box.current?.focus(), 0);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      onClose((await call<Data>("/api/voice", { method: "PUT", json: { text } })).voice);
    } catch (e) {
      setSaving(false);
      setError((e as Error).message);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    const k = keyName(e);
    if (k === "escape") {
      e.preventDefault();
      onClose();
    } else if (k === "mod+enter") {
      e.preventDefault();
      save();
    }
  };

  const applyStarter = (sample: string) => {
    setText((prev) => (prev.trim() ? `${prev.trim()}\n\n${sample}` : sample));
    box.current?.focus();
  };

  return createPortal(
    <div className="overlay sig-overlay" onMouseDown={() => onClose()} onKeyDown={onKeyDown}>
      <div className="sig-editor voice-editor" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sig-editor-head">
          <h2>Your voice</h2>
          <span className="muted">{d?.account || account}</span>
        </div>
        <p className="sig-source">
          Draft for me (<kbd>⌘</kbd>
          <kbd>J</kbd> in a draft) writes from this, plus real emails you sent from this inbox (to the same person first). Paste your voice notes or pick a starter below; it follows this file over the examples.
        </p>
        <div className="voice-starters">
          <span className="muted">Starters:</span>
          {STARTERS.map((s) => (
            <button key={s.label} type="button" className="pill" disabled={!d} onClick={() => applyStarter(s.text)}>
              {s.label}
            </button>
          ))}
        </div>
        <textarea ref={box} className="voice-box" value={text} maxLength={VOICE_MAX} disabled={!d} placeholder={d ? placeholder(d.name && d.name !== OWNER_FALLBACK ? d.name : null) : "Loading…"} onChange={(e) => setText(e.target.value)} />
        <p className="hint">
          {text.length.toLocaleString()} / {VOICE_MAX.toLocaleString()} · left empty, drafts go by your sent emails alone.
        </p>
        {error && <p className="danger">{error}</p>}
        <div className="sig-editor-foot">
          <button className="btn primary" disabled={!d || saving} onClick={save}>
            {saving ? "Saving…" : "Save"} <kbd>⌘</kbd>
            <kbd>↵</kbd>
          </button>
          <button className="btn" onClick={() => onClose()}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
