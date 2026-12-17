"use client";
import { useEffect, useState } from "react";
import type { Attachment } from "@/lib/types.ts";
import { canPreview, effectiveMime, fileKind, formatSize } from "@/lib/attachments.ts";
import { Icon } from "./icons.tsx";
import { APP_NAME } from "@/lib/brand.ts";
import { zipUrl } from "@/lib/threadfiles.ts";

// Attachment cards under a message and the in-app preview: click a PDF
// or picture to preview it in the app, anything else downloads; each card has its own download
// button; ⌘O opens the newest one.
//
// Where the file goes depends on the app around the page:
// - Chrome and the Mac app: preview overlay here; downloads are ordinary downloads (the Mac app saves
//   them to ~/Downloads and says so, desktop/main.mjs).
// - iPhone app: the file is handed to the app (`attachment` message handler), which downloads it with
//   the web view's own cookies and opens it in Quick Look, with Share for Save to Files or another app.
// - A phone browser: the file opens in a new tab, where Safari shows its own viewer and Share.

export type PreviewState = { items: Attachment[]; index: number };

type Handler = { postMessage: (m: unknown) => void };
function iosHandler(): Handler | null {
  const w = window as unknown as { webkit?: { messageHandlers?: { attachment?: Handler } } };
  return w.webkit?.messageHandlers?.attachment || null;
}
// The iPhone app sends SterlingMailApp today; AngelMailApp is matched too, before any build sends it (N.1c).
const iosApp = () => /SterlingMailApp|AngelMailApp/.test(navigator.userAgent);
const phone = () => window.matchMedia("(max-width: 760px)").matches;

export function downloadUrl(a: Attachment): string {
  return a.url + (a.url.includes("?") ? "&" : "?") + "download=1";
}

function sendToPhoneApp(h: Handler, a: Attachment) {
  h.postMessage({ url: new URL(downloadUrl(a), location.href).href, filename: a.filename, mimeType: a.mimeType });
}

export function download(a: Attachment, say?: (t: string) => void) {
  const h = iosApp() ? iosHandler() : null;
  if (h) return sendToPhoneApp(h, a);
  if (iosApp()) {
    // An iPhone app built before attachments: it can only show what WebKit shows by itself.
    if (canPreview(effectiveMime(a.mimeType, a.filename))) location.href = a.url;
    else say?.(`Update the ${APP_NAME} iPhone app to save this file`);
    return;
  }
  const link = document.createElement("a");
  link.href = downloadUrl(a);
  link.download = a.filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

// "Download all": one .zip of these files (app/api/attachments/zip), saved like any download.
export function downloadZip(files: Attachment[], name: string, say?: (t: string) => void) {
  if (!files.length) return;
  const url = zipUrl(files, name);
  if (iosApp()) {
    const h = iosHandler();
    if (h) return h.postMessage({ url: new URL(url, location.href).href, filename: name, mimeType: "application/zip" });
    return say?.(`Update the ${APP_NAME} iPhone app to save these files`);
  }
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  say?.(`Downloading ${files.length} files as ${name}`);
}

// Click on a card (or ⌘O): preview what can be previewed, download the rest.
export function openAttachment(items: Attachment[], index: number, setPreview: (p: PreviewState) => void, say?: (t: string) => void) {
  const a = items[index];
  if (!a) return;
  if (iosApp()) return download(a, say); // Quick Look previews PDFs, pictures and Office files alike
  const previewable = canPreview(effectiveMime(a.mimeType, a.filename));
  if (!previewable) return download(a, say);
  if (phone()) return void window.open(a.url, "_blank");
  setPreview({ items, index });
}

const KIND_LABEL: Record<string, string> = { pdf: "PDF", doc: "DOC", sheet: "XLS", slides: "PPT", zip: "ZIP", audio: "AUD", video: "VID", text: "TXT", file: "FILE", image: "IMG" };

export function ext(a: Attachment): string {
  const e = (a.filename.split(".").pop() || "").toUpperCase();
  return e && e.length <= 4 && e !== a.filename.toUpperCase() ? e : KIND_LABEL[fileKind(a.filename, a.mimeType)];
}

export function AttachmentCards({ items, top, onOpen, onDownload }: { items: Attachment[]; top?: boolean; onOpen: (index: number) => void; onDownload: (a: Attachment) => void }) {
  return (
    <div className={top ? "attachments top" : "attachments"}>
      {items.map((a, i) => {
        const kind = fileKind(a.filename, a.mimeType);
        return (
          <div key={a.partId + a.filename} className="attachment" title={a.filename}>
            <button className="attachment-main" onClick={() => onOpen(i)}>
              <span className={`file-icon k-${kind}`}>{kind === "image" ? <img src={a.url} alt="" loading="lazy" /> : ext(a)}</span>
              <span className="attachment-text">
                <span className="attachment-name">{a.filename}</span>
                <span className="attachment-size">{[ext(a), formatSize(a.size)].filter(Boolean).join(" · ")}</span>
              </span>
            </button>
            <button className="attachment-dl" title="Download" aria-label={`Download ${a.filename}`} onClick={() => onDownload(a)}>
              <Icon name="download" size={15} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

// Full-window preview: Esc closes, ← → move between this message's files.
export function AttachmentPreview({ state, onClose, onDownload }: { state: PreviewState; onClose: () => void; onDownload: (a: Attachment) => void }) {
  const [index, setIndex] = useState(state.index);
  useEffect(() => setIndex(state.index), [state]);
  const items = state.items;
  const a = items[index];
  const step = (d: number) => setIndex((i) => (i + d + items.length) % items.length);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight" && items.length > 1) step(1);
      else if (e.key === "ArrowLeft" && items.length > 1) step(-1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  if (!a) return null;
  const type = effectiveMime(a.mimeType, a.filename);
  const showable = canPreview(type);
  return (
    <div className="preview-backdrop" onClick={onClose}>
      <div className="preview-bar" onClick={(e) => e.stopPropagation()}>
        <span className={`file-icon small k-${fileKind(a.filename, a.mimeType)}`}>{ext(a)}</span>
        <span className="preview-name">{a.filename}</span>
        <span className="preview-meta">
          {formatSize(a.size)}
          {items.length > 1 && ` · ${index + 1} of ${items.length}`}
        </span>
        <span className="spacer" />
        <a className="icon-btn" href={a.url} target="_blank" rel="noopener" title="Open in a new window">
          <Icon name="external" />
        </a>
        <button className="icon-btn" title="Download" onClick={() => onDownload(a)}>
          <Icon name="download" />
        </button>
        <button className="icon-btn" title="Close (Esc)" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="preview-stage" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {items.length > 1 && (
          <button className="preview-nav prev" title="Previous (←)" onClick={(e) => (e.stopPropagation(), step(-1))}>
            <Icon name="left" size={20} />
          </button>
        )}
        {!showable ? (
          <div className="preview-none" onClick={(e) => e.stopPropagation()}>
            <p>No preview for this file.</p>
            <button className="btn primary" onClick={() => onDownload(a)}>
              Download
            </button>
          </div>
        ) : type.startsWith("image/") ? (
          <img key={a.url} className="preview-image" src={a.url} alt={a.filename} onClick={(e) => e.stopPropagation()} />
        ) : (
          <iframe key={a.url} className={`preview-frame${type === "text/plain" ? " text" : ""}`} src={a.url} title={a.filename} onClick={(e) => e.stopPropagation()} />
        )}
        {items.length > 1 && (
          <button className="preview-nav next" title="Next (→)" onClick={(e) => (e.stopPropagation(), step(1))}>
            <Icon name="right" size={20} />
          </button>
        )}
      </div>
    </div>
  );
}
