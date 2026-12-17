"use client";
import { useEffect } from "react";
import type { Attachment } from "@/lib/types.ts";
import { fileKind, formatSize } from "@/lib/attachments.ts";
import { allFiles, dayLabel, zipName, type FileDay, type ThreadFile } from "@/lib/threadfiles.ts";
import { MAX_ZIP_FILES } from "@/lib/zip.ts";
import { ext } from "./Attachments.tsx";
import { Icon } from "./icons.tsx";
import { name } from "./format.ts";

// Every file in the open conversation, by the day it was sent, newest first (UI.11): a section of
// the right-hand panel (FilesSection) and the "All files" window (FilesSheet, the paperclip in the
// conversation's header or ⌘⇧O). Clicking a file previews it (← → go through all of them),
// the arrow downloads it, "Download all" saves that day's files as one .zip.

type Actions = {
  onOpen: (items: Attachment[], index: number) => void;
  onDownload: (a: Attachment) => void;
  onZip: (files: Attachment[], name: string) => void;
};

const PANEL_DAYS = 4; // the panel shows the newest days; the rest are one click away in the window

function FileRow({ f, all, from, actions }: { f: ThreadFile; all: Attachment[]; from?: boolean; actions: Actions }) {
  const a = f.attachment;
  const kind = fileKind(a.filename, a.mimeType);
  const who = f.fromMe ? "Me" : name(f.from);
  const meta = [formatSize(a.size), from ? who : null].filter(Boolean).join(" · ");
  return (
    <li className="tf-file" title={`${a.filename}\n${who}`}>
      <button className="tf-open" onClick={() => actions.onOpen(all, all.indexOf(a))}>
        <span className={`file-icon small k-${kind}`}>{kind === "image" ? <img src={a.url} alt="" loading="lazy" /> : ext(a)}</span>
        <span className="tf-text">
          <span className="tf-name">{a.filename}</span>
          {meta && <span className="tf-meta">{meta}</span>}
        </span>
      </button>
      <button className="tf-dl" title="Download" aria-label={`Download ${a.filename}`} onClick={() => actions.onDownload(a)}>
        <Icon name="download" size={14} />
      </button>
    </li>
  );
}

function DayHead({ d, subject, now, actions }: { d: FileDay; subject: string; now: number; actions: Actions }) {
  const label = dayLabel(d.date, now);
  const files = d.files.map((f) => f.attachment);
  return (
    <div className="tf-day-head">
      <span className="tf-day">{label}</span>
      <span className="tf-day-count">
        {files.length} {files.length === 1 ? "file" : "files"}
      </span>
      <span className="spacer" />
      {files.length > 1 && files.length <= MAX_ZIP_FILES && (
        <button className="link-btn tf-zip" title={`Download the ${files.length} files from ${label} as one .zip`} onClick={() => actions.onZip(files, zipName(subject, label))}>
          <Icon name="download" size={13} /> Download all
        </button>
      )}
    </div>
  );
}

// In the right-hand panel, while a conversation with files is open.
export function FilesSection({ days, subject, onViewAll, ...actions }: { days: FileDay[]; subject: string; onViewAll: () => void } & Actions) {
  if (!days.length) return null;
  const all = allFiles(days).map((f) => f.attachment);
  const now = Date.now();
  const shown = days.slice(0, PANEL_DAYS);
  const multi = days.some((d) => new Set(d.files.map((f) => f.from.email.toLowerCase())).size > 1);
  return (
    <section className="tf-panel">
      <div className="tf-panel-head">
        <button className="contact-section" onClick={onViewAll} title="All files in this conversation (⌘⇧O)">
          <Icon name="paperclip" size={14} /> Files <span className="tf-count">{all.length}</span>
        </button>
        <span className="spacer" />
        <button className="link-btn tf-all" onClick={onViewAll}>
          View all
        </button>
      </div>
      {shown.map((d) => (
        <div key={d.day} className="tf-group">
          <DayHead d={d} subject={subject} now={now} actions={actions} />
          <ul className="tf-list">
            {d.files.map((f) => (
              <FileRow key={f.attachment.messageId + f.attachment.partId} f={f} all={all} from={multi} actions={actions} />
            ))}
          </ul>
        </div>
      ))}
      {days.length > shown.length && (
        <button className="link-btn tf-more" onClick={onViewAll}>
          {days.length - shown.length} earlier {days.length - shown.length === 1 ? "day" : "days"} · View all
        </button>
      )}
    </section>
  );
}

// The window with every file, also where a phone or a narrow window (no right-hand panel) finds them.
export function FilesSheet({ days, subject, paused, onClose, ...actions }: { days: FileDay[]; subject: string; paused: boolean; onClose: () => void } & Actions) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (paused || e.key !== "Escape") return; // the preview on top closes first
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [paused, onClose]);

  const all = allFiles(days).map((f) => f.attachment);
  const now = Date.now();
  return (
    <div className="tf-backdrop" onClick={onClose}>
      <div className="tf-sheet" role="dialog" aria-label="All files in this conversation" onClick={(e) => e.stopPropagation()}>
        <div className="tf-sheet-head">
          <div className="tf-sheet-title">
            <h2>All files</h2>
            <span className="muted small">
              {all.length} {all.length === 1 ? "file" : "files"} in “{subject}”
            </span>
          </div>
          {days.length > 1 && all.length <= MAX_ZIP_FILES && (
            <button className="btn" onClick={() => actions.onZip(all, zipName(subject))} title="Every file in this conversation as one .zip" aria-label="Download everything">
              <Icon name="download" size={14} /> Download everything
            </button>
          )}
          <button className="icon-btn" title="Close (Esc)" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="tf-sheet-body">
          {days.length === 0 && <p className="muted">No files in this conversation.</p>}
          {days.map((d) => (
            <div key={d.day} className="tf-group">
              <DayHead d={d} subject={subject} now={now} actions={actions} />
              <ul className="tf-list wide">
                {d.files.map((f) => (
                  <FileRow key={f.attachment.messageId + f.attachment.partId} f={f} all={all} from actions={actions} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
