"use client";
import { useEffect, useRef, useState } from "react";
import type { Snippet } from "@/lib/types.ts";
import { api } from "./api.ts";

type Props = {
  snippets: Snippet[];
  reload: () => Promise<void>;
  newSignal: number; // bumps when "C" is pressed on this page
  onToast: (text: string) => void;
};

type Draft = { id?: string; name: string; subject: string; bodyHtml: string };

export function SnippetsPage({ snippets, reload, newSignal, onToast }: Props) {
  const [selected, setSelected] = useState<Draft | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (newSignal) setSelected({ name: "", subject: "", bodyHtml: "" });
  }, [newSignal]);

  useEffect(() => {
    if (body.current && selected) body.current.innerHTML = selected.bodyHtml;
  }, [selected?.id, selected === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!selected) return;
    const payload = { name: selected.name, subject: selected.subject, bodyHtml: body.current?.innerHTML || "" };
    try {
      const r = selected.id
        ? await api<{ snippet: Snippet }>(`/api/snippets/${selected.id}`, { method: "PUT", json: payload })
        : await api<{ snippet: Snippet }>("/api/snippets", { method: "POST", json: payload });
      await reload();
      setSelected({ id: r.snippet.id, name: r.snippet.name, subject: r.snippet.subject, bodyHtml: r.snippet.bodyHtml });
      (document.activeElement as HTMLElement | null)?.blur();
      onToast("Snippet saved");
    } catch (e) {
      onToast((e as Error).message);
    }
  };

  const remove = async () => {
    if (!selected?.id || !confirm(`Delete snippet "${selected.name}"?`)) return;
    await api(`/api/snippets/${selected.id}`, { method: "DELETE" });
    setSelected(null);
    await reload();
    onToast("Snippet deleted");
  };

  const importFile = async (f: File) => {
    try {
      const parsed = JSON.parse(await f.text());
      const items = Array.isArray(parsed) ? parsed : parsed.snippets;
      const r = await api<{ created: number; updated: number }>("/api/snippets/import", { method: "POST", json: { snippets: items } });
      await reload();
      onToast(`Imported: ${r.created} new, ${r.updated} updated`);
    } catch (e) {
      onToast(`Import failed: ${(e as Error).message}`);
    }
  };

  return (
    <div className="snippets">
      <div className="snippets-main">
        <div className="snippets-head">
          <h2>Snippets</h2>
          <button className="btn primary" onClick={() => setSelected({ name: "", subject: "", bodyHtml: "" })}>
            New Snippet <kbd>C</kbd>
          </button>
          <button className="btn" onClick={() => file.current?.click()}>
            Import JSON
          </button>
          <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} />
        </div>
        <table className="snippet-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Preview</th>
              <th className="num">Sends</th>
              <th className="num">Opened</th>
            </tr>
          </thead>
          <tbody>
            {snippets.map((s) => (
              <tr
                key={s.id}
                className={selected?.id === s.id ? "active" : ""}
                onClick={() => setSelected({ id: s.id, name: s.name, subject: s.subject, bodyHtml: s.bodyHtml })}
              >
                <td className="name">{s.name}</td>
                <td className="preview">
                  {s.subject && <strong>{s.subject} </strong>}
                  {s.bodyHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 110)}
                </td>
                <td className="num">{s.sends}</td>
                <td className="num">{s.sends ? `${Math.round((s.opened / s.sends) * 100)}%` : "0%"}</td>
              </tr>
            ))}
            {!snippets.length && (
              <tr>
                <td colSpan={4} className="muted">
                  No snippets yet. Press C to create one, or Import JSON to bring over snippets from another app.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <p className="hint">
          In any email, type <kbd>;</kbd> then a snippet name, or press <kbd>⌘</kbd>
          <kbd>;</kbd>. Variables: {"{first_name}"}, {"{last_name}"}, {"{name}"}, {"{email}"} fill from the first recipient.
        </p>
      </div>
      {selected && (
        <div
          className="snippet-edit"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              (document.activeElement as HTMLElement | null)?.blur();
              setSelected(null);
            } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              save();
            }
          }}
        >
          <h3>{selected.id ? "Edit Snippet" : "New Snippet"}</h3>
          <label className="field">
            <span>Name</span>
            <input autoFocus={!selected.id} value={selected.name} onChange={(e) => setSelected({ ...selected, name: e.target.value })} />
          </label>
          <label className="field">
            <span>Subject</span>
            <input value={selected.subject} placeholder="Optional" onChange={(e) => setSelected({ ...selected, subject: e.target.value })} />
          </label>
          <div ref={body} className="composer-body snippet-body" contentEditable suppressContentEditableWarning data-placeholder="Hi {first_name}, …" />
          <div className="composer-foot">
            <button className="btn primary" onClick={save}>
              Save
            </button>
            <button className="btn" onClick={() => setSelected(null)}>
              Cancel
            </button>
            <span className="spacer" />
            {selected.id && (
              <button className="btn ghost danger" onClick={remove}>
                Delete
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
