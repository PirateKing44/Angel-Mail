"use client";
import type { ReactNode } from "react";
import type { Person, ThreadSummary } from "@/lib/types.ts";
import { Icon } from "./icons.tsx";
import { name } from "./format.ts";
import { copyText } from "./clipboard.ts";

// The right-hand panel kept open beside the list and the conversation: who the
// highlighted conversation is with and what else they have sent. Built only from the mailbox.

// Webmail domains say nothing about the person, so no domain link for them.
const PERSONAL = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx|hey|fastmail|zoho)\./i;

type Props = {
  person: Person | null;
  threads: ThreadSummary[]; // the list on screen, to find their other conversations
  currentId?: string;
  onOpenThread: (id: string) => void;
  onSearch: (q: string) => void;
  onNotice: (msg: string) => void; // the toast after copying their address
  foot?: ReactNode; // pinned to the bottom of the panel (the Star on GitHub box)
  files?: ReactNode; // the open conversation's files by day (ThreadFiles.tsx FilesSection)
};

export function ContactPanel({ person, threads, currentId, onOpenThread, onSearch, onNotice, foot, files }: Props) {
  const pinned = foot ? <div className="panel-foot">{foot}</div> : null;
  if (!person)
    return (
      <aside className="contact-panel">
        {files}
        {pinned}
      </aside>
    );
  const email = person.email.toLowerCase();
  const domain = email.split("@")[1] || "";
  const theirs = threads.filter((t) => t.id !== currentId && !t.draftId && t.participants.some((p) => p.email.toLowerCase() === email)).slice(0, 5);
  const display = name(person);
  return (
    <aside className="contact-panel">
      <h2 className="contact-name">{display}</h2>
      <div className="contact-id">
        <span className="contact-avatar" aria-hidden>
          {(display[0] || "?").toUpperCase()}
        </span>
        {/* Click the address to copy it. */}
        <button
          className="contact-email"
          title={`Copy ${person.email}`}
          onClick={async () => onNotice((await copyText(person.email)) ? `Copied ${person.email}` : "Couldn't copy the address")}
        >
          {person.email}
        </button>
      </div>
      {files}
      <button className="contact-section" onClick={() => onSearch(`from:${person.email}`)} title={`Search mail from ${person.email}`}>
        <Icon name="mail" size={14} /> Mail
      </button>
      {theirs.length ? (
        <ul className="contact-mail">
          {theirs.map((t) => (
            <li key={t.id}>
              <button onClick={() => onOpenThread(t.id)} title={t.subject}>
                {t.subject}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="contact-none">Nothing else from them in this list.</p>
      )}
      {domain && !PERSONAL.test(domain) && (
        <a className="contact-section contact-domain" href={`https://${domain}`} target="_blank" rel="noreferrer">
          <Icon name="link" size={14} /> {domain}
        </a>
      )}
      {pinned}
    </aside>
  );
}

const TIPS: [string, string][] = [
  ["from:nicole", "from Nicole"],
  ["to:roman", "to Roman"],
  ['"be brilliant"', 'contains "be brilliant"'],
  ["has:attachment", "with attachments"],
  ["subject:lunch", 'subject contains "lunch"'],
  ["in:sent", "in Sent"],
  ["in:inbox", "in the Inbox"],
  ["-in:inbox", "not in the Inbox"],
  ["is:unread", "unread conversations"],
  ["is:starred", "starred conversations"],
  ["before:2026/06/01", "before June 2026"],
  ["after:2026/06/01", "June 2026 or later"],
];

// Shown in the same panel while searching. Clicking a tip adds it to the search box.
export function SearchTips({ onPick, foot }: { onPick: (op: string) => void; foot?: ReactNode }) {
  return (
    <aside className="contact-panel">
      <h2 className="contact-name">Tips</h2>
      <ul className="search-tips">
        {TIPS.map(([op, what]) => (
          <li key={op}>
            <button onMouseDown={(e) => (e.preventDefault(), onPick(op))}>
              <strong>{op}</strong>
              <span>{what}</span>
            </button>
          </li>
        ))}
      </ul>
      {foot && <div className="panel-foot">{foot}</div>}
    </aside>
  );
}
