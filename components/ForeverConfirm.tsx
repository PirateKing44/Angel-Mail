"use client";
import { useState } from "react";
import { createPortal } from "react-dom";
import { api } from "./api.ts";
import { Icon } from "./icons.tsx";
import { CONFIRM_WORD, deletedText, plural, type CleanupGroupId } from "@/lib/forever.ts";

// The confirmation every delete-forever passes (roadmap CL.1, lib/forever.ts). One conversation:
// a button. A bulk delete (Empty Trash, a whole group, a rule's Run now): type "delete" first.
export function ForeverConfirm({ title, body, button, typed, onDone }: { title: string; body: string; button: string; typed?: boolean; onDone: (ok: boolean) => void }) {
  const [word, setWord] = useState("");
  const ready = !typed || word.trim().toLowerCase() === CONFIRM_WORD;
  return createPortal(
    <div className="overlay forever-overlay" onMouseDown={() => onDone(false)}>
      <div
        className="sendback forever-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onDone(false);
          if (e.key === "Enter" && ready) (e.preventDefault(), onDone(true));
        }}
      >
        <h2>
          <Icon name="shred" size={17} /> {title}
        </h2>
        <p className="muted">{body}</p>
        {typed && (
          <label className="forever-type">
            <span>
              Type <b>{CONFIRM_WORD}</b> to confirm
            </span>
            <input autoFocus value={word} onChange={(e) => setWord(e.target.value)} aria-label={`Type ${CONFIRM_WORD} to confirm`} />
          </label>
        )}
        <div className="sendback-actions">
          <button className="btn danger-fill" autoFocus={!typed} disabled={!ready} onClick={() => onDone(true)}>
            {button}
          </button>
          <button className="btn ghost" onClick={() => onDone(false)}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// Everything in a group, deleted forever a slice at a time (the server works within a time budget and
// says when there is more). `onProgress` gets the running total.
export async function deleteGroup(group: CleanupGroupId, onProgress?: (n: number) => void): Promise<number> {
  let total = 0;
  for (let i = 0; i < 200; i++) {
    const r = await api<{ deleted: number; more: boolean }>("/api/cleanup", { method: "POST", json: { group, confirm: CONFIRM_WORD } });
    total += r.deleted;
    onProgress?.(total);
    if (!r.more) break;
    if (!r.deleted) await new Promise((res) => setTimeout(res, 5000));
  }
  return total;
}

// The bar over Trash and Spam: what Gmail does with them, and Empty now.
export function EmptyFolderBar({ folder, count, onEmptied, say }: { folder: "trash" | "spam"; count: number; onEmptied: () => void; say: (text: string) => void }) {
  const [asking, setAsking] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const name = folder === "trash" ? "Trash" : "Spam";
  const run = async () => {
    setAsking(false);
    setProgress(0);
    try {
      const n = await deleteGroup(folder, setProgress);
      say(n ? deletedText("empty", n) : `${name} was already empty.`);
      onEmptied();
    } catch (e) {
      say((e as Error).message);
      onEmptied();
    } finally {
      setProgress(null);
    }
  };
  return (
    <div className="forever-bar">
      <span>
        {folder === "trash" ? "Gmail deletes mail in Trash for good after 30 days. Until then, anyone in your account can read it, and it uses your storage." : "Gmail deletes spam for good after 30 days."}
      </span>
      <button className="btn danger" disabled={progress !== null || !count} onClick={() => setAsking(true)}>
        {progress !== null ? `Deleting… ${progress ? plural(progress, "email") : ""}` : `Empty ${name} now`}
      </button>
      {asking && (
        <ForeverConfirm
          title={`Empty ${name} now?`}
          body={`Every email in ${name} is deleted from Gmail for good, right away. Nobody can bring them back.`}
          button={`Empty ${name}`}
          typed
          onDone={(ok) => (ok ? void run() : setAsking(false))}
        />
      )}
    </div>
  );
}
