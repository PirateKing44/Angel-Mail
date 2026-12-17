"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cleanSignature, type InboxSignature } from "@/lib/signature.ts";
import { safeHtml } from "@/lib/safehtml.ts";
import { api } from "./api.ts";
import { keyName } from "./commands.ts";
import { APP_NAME } from "@/lib/brand.ts";

const SOURCE: Record<InboxSignature["source"], string> = {
  saved: `Written in ${APP_NAME}.`,
  sent: "Found in your latest email sent from this inbox.",
  gmail: "Taken from this inbox's Gmail signature setting.",
  none: "No signature yet. Write one below.",
};

// Write or change the signature Send adds for one inbox. Opened from the composer's ••• and from
// the folder panel. It sits over everything, so it owns the keyboard while open.
export function SignatureEditor({ account, onClose }: { account: string; onClose: (saved?: InboxSignature) => void }) {
  const [sig, setSig] = useState<InboxSignature | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [linking, setLinking] = useState(false);
  const [url, setUrl] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const range = useRef<Range | null>(null);

  useEffect(() => {
    api<InboxSignature>("/api/signature")
      .then(setSig)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    if (!sig || !box.current) return;
    // DOMPurify after the regex clean: the regex alone can be got round (SEC.2).
    box.current.innerHTML = safeHtml(cleanSignature(sig.html));
    box.current.focus();
  }, [sig]);

  const save = async (html: string | null) => {
    setSaving(true);
    setError("");
    try {
      onClose(await api<InboxSignature>("/api/signature", { method: "PUT", json: { html } }));
    } catch (e) {
      setSaving(false);
      setError((e as Error).message);
    }
  };
  const current = () => {
    const html = box.current?.innerHTML || "";
    return (box.current?.innerText || "").trim() || /<img/i.test(html) ? html : "";
  };

  const startLink = () => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed || !box.current?.contains(sel.anchorNode)) return setError("Select the words to link first");
    range.current = sel.getRangeAt(0).cloneRange();
    setError("");
    setUrl("");
    setLinking(true);
  };
  const applyLink = () => {
    setLinking(false);
    box.current?.focus();
    const sel = window.getSelection();
    if (!sel || !range.current) return;
    sel.removeAllRanges();
    sel.addRange(range.current);
    const u = url.trim();
    if (u) document.execCommand("createLink", false, /^(https?:|mailto:|tel:)/i.test(u) ? u : `https://${u}`);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    const k = keyName(e);
    if (k === "escape") {
      e.preventDefault();
      if (linking) setLinking(false);
      else onClose();
    } else if (k === "mod+enter") {
      e.preventDefault();
      save(current());
    } else if (k === "mod+k") {
      e.preventDefault();
      startLink();
    }
  };

  return createPortal(
    <div className="overlay sig-overlay" onMouseDown={() => onClose()} onKeyDown={onKeyDown}>
      <div className="sig-editor" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sig-editor-head">
          <h2>Signature</h2>
          <span className="muted">{account}</span>
        </div>
        {sig ? <p className="sig-source">{SOURCE[sig.source]}</p> : !error && <p className="sig-source">Loading…</p>}
        <div ref={box} className="sig-box" contentEditable={!!sig} suppressContentEditableWarning spellCheck data-placeholder="Your name, title, phone, links…" />
        {linking && (
          <div className="sig-link">
            <input
              autoFocus
              placeholder="Paste a link, then press Enter"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.preventDefault(), e.stopPropagation(), applyLink());
              }}
            />
          </div>
        )}
        <p className="hint">
          <kbd>⌘</kbd>
          <kbd>B</kbd> bold · <kbd>⌘</kbd>
          <kbd>I</kbd> italic · select words, then <kbd>⌘</kbd>
          <kbd>K</kbd> to link. Added under your text on every email from this inbox; ••• in a draft shows it.
        </p>
        {error && <p className="danger">{error}</p>}
        <div className="sig-editor-foot">
          <button className="btn primary" disabled={!sig || saving} onClick={() => save(current())}>
            {saving ? "Saving…" : "Save"} <kbd>⌘</kbd>
            <kbd>↵</kbd>
          </button>
          <button className="btn" onClick={() => onClose()}>
            Cancel
          </button>
          <span className="spacer" />
          {sig?.source === "saved" && (
            <button className="btn ghost" disabled={saving} onClick={() => save(null)} title="Forget this one and use the signature on your latest sent email">
              Use my sent-mail signature
            </button>
          )}
          <button className="btn ghost" disabled={!sig || saving} onClick={() => save("")}>
            No signature
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
