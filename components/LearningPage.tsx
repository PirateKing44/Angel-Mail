"use client";
import { useEffect, useRef, useState } from "react";
import type { HabitGroups, HabitPerson, Persona } from "@/lib/habits.ts";
import type { StoredIdentity } from "@/lib/identity.ts";
import { api } from "./api.ts";
import { VoiceEditor } from "./VoiceEditor.tsx";
import { listDate } from "./format.ts";
import { APP_NAME } from "@/lib/brand.ts";

type Study = {
  account: string;
  status: "none" | "running" | "done" | "failed";
  days: number;
  threadsSeen: number;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  syncedAt: number | null;
  identity: "pending" | "running" | "waiting_agent" | "done" | "failed";
  identityAt: number | null;
  identityError: string | null;
  identityCost: number;
};
type Actions = { days: number; total: number; bySource: Record<string, number>; byAction: Record<string, number> };
type Data = { account: string; persona: Persona; autoAbout: string; identity: StoredIdentity | null; hasKey: boolean; profileModel: string | null; study: Study; groups: HabitGroups | null; actions: Actions };

// Still working: the headers are being read, or the profile is being written (or can be, on the server).
const working = (s: Study, hasKey: boolean) => s.status === "none" || s.status === "running" || (s.status === "done" && (s.identity === "running" || (s.identity === "pending" && hasKey)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// "How you use email" (G then L): what the mailbox study found for the inbox you're in, the action log,
// and who the agents write as. Nothing to set up: the study starts by itself (lib/learning.ts
// keepStudying) and "about" falls back to the inbox's signature; both can be changed here.
export function LearningPage({ account, onToast }: { account: string; onToast: (s: string) => void }) {
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [persona, setPersona] = useState<Persona>({ name: "", about: "" });
  const [busy, setBusy] = useState(false);
  const [editingVoice, setEditingVoice] = useState(false);
  const [voice, setVoice] = useState<string | null>(null);
  const stepping = useRef(false);

  // The persona fields are only filled from the server on load and after saving them, so a study
  // step finishing while you type doesn't undo your typing.
  const took = (r: Data, withPersona = false) => {
    setD(r);
    if (withPersona) setPersona(r.persona);
    setError("");
  };
  useEffect(() => {
    setVoice(null);
    api<{ voice: { text: string } }>("/api/voice")
      .then((r) => setVoice(r.voice.text))
      .catch(() => setVoice(""));
  }, [account]);
  useEffect(() => {
    setD(null);
    api<Data>("/api/learning")
      .then((r) => took(r, true))
      .catch((e) => setError((e as Error).message));
  }, [account]);

  // A study that hasn't started or is running goes on while the page is open, and so does writing the
  // profile (the Inbox and the cron also carry both on). While someone else writes it, the page waits.
  const running = !!d && working(d.study, d.hasKey);
  useEffect(() => {
    if (!running || stepping.current) return;
    let live = true;
    stepping.current = true;
    (async () => {
      try {
        let cur = d!;
        while (live && working(cur.study, cur.hasKey)) {
          const elsewhere = cur.study.status === "done" && cur.study.identity === "running";
          const r = elsewhere ? (await sleep(4000), await api<Data>("/api/learning")) : await api<Data>("/api/learning", { method: "POST", json: { action: "continue" } });
          if (!live) break;
          took(r);
          cur = r;
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      } finally {
        stepping.current = false;
      }
    })();
    return () => {
      live = false;
    };
  }, [running]);

  const post = async (json: { action: string; [k: string]: unknown }) => {
    setBusy(true);
    try {
      took(await api<Data>("/api/learning", { method: "POST", json }), json.action === "persona");
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!d) return <div className="learning"><p className="muted">{error || "Loading…"}</p></div>;
  const s = d.study;
  const g = d.groups;
  const changed = persona.name !== d.persona.name || persona.about !== d.persona.about;

  return (
    <div className="learning">
      <div className="learning-head">
        <h2>How you use email</h2>
        <span className="muted">{d.account}</span>
      </div>

      <WhoYouAre d={d} busy={busy} onRewrite={() => post({ action: "rewrite" })} />

      <section className="learning-card">
        <h3>Your voice</h3>
        <p className="muted">
          Draft for me (<kbd>⌘</kbd>
          <kbd>J</kbd>, or the button in any draft) writes the email as you, from this file and real emails you sent from this inbox. {d.identity?.style ? `Learned from your mail so far: ${d.identity.style}` : ""}
        </p>
        {voice ? <p className="voice-preview">{voice.length > 400 ? `${voice.slice(0, 400)}…` : voice}</p> : voice === "" && <p className="muted">No voice file yet: drafts go by your sent emails alone.</p>}
        <div className="learning-row">
          <button className="btn" onClick={() => setEditingVoice(true)}>
            {voice ? "Edit your voice" : "Write your voice file"}
          </button>
        </div>
        {editingVoice && (
          <VoiceEditor
            account={account}
            onClose={(saved) => {
              setEditingVoice(false);
              if (saved) {
                setVoice(saved.text);
                onToast("Saved");
              }
            }}
          />
        )}
      </section>

      <section className="learning-card">
        <h3>Who the agents write as</h3>
        <p className="muted">Auto triage and agents use this name and line. Left empty, they use the line learned from your mail (or your signature until then); type here only to change it.</p>
        <div className="learning-persona">
          <label>
            <span>Name</span>
            <input value={persona.name} onChange={(e) => setPersona({ ...persona, name: e.target.value })} maxLength={80} />
          </label>
          <label>
            <span>About you</span>
            <input value={persona.about} onChange={(e) => setPersona({ ...persona, about: e.target.value })} maxLength={300} placeholder={d.autoAbout ? `${d.identity?.about ? "From your mail" : "From your signature"}: ${d.autoAbout.replace(/^their email signature reads /, "")}` : "runs a small design studio and answers clients fast"} />
          </label>
          <button className="btn primary" disabled={!changed || busy} onClick={async () => (await post({ action: "persona", ...persona })) && onToast("Saved")}>
            Save
          </button>
        </div>
      </section>

      <section className="learning-card">
        <h3>Learn from your mail</h3>
        <p className="muted">
          Starts by itself: reads who wrote, when, and what happened to it (opened, answered and how fast, archived, chased). Headers only, never the text of your mail. No AI is used and nothing in your mail changes. The numbers stay in your own database.
        </p>
        {s.status === "none" && <p className="learning-progress">Starting…</p>}
        {s.status === "running" && <p className="learning-progress">Reading the last {s.days} days… {s.threadsSeen.toLocaleString()} conversations so far. You can leave this page; it carries on.</p>}
        {s.status === "done" && (
          <div className="learning-row">
            <span>
              Read {s.threadsSeen.toLocaleString()} conversations from the last {s.days} days{s.finishedAt ? `, ${listDate(s.finishedAt)}` : ""}.
            </span>
            <span className="spacer" />
            <button className="btn" disabled={busy} onClick={() => post({ action: "start", days: s.days })}>
              Read again
            </button>
          </div>
        )}
        {s.status === "failed" && (
          <div className="learning-row">
            <span className="learning-warn">Paused after {s.threadsSeen.toLocaleString()} conversations ({s.error}). It tries again by itself.</span>
            <span className="spacer" />
            <button className="btn" disabled={busy} onClick={() => post({ action: "continue" })}>
              Try now
            </button>
          </div>
        )}
        {error && <p className="learning-warn">{error}</p>}
      </section>

      {g && (
        <>
          <p className="learning-totals">
            {g.totals.people.toLocaleString()} people and senders wrote {g.totals.received.toLocaleString()} emails
            {g.totals.openedShare !== null ? `; you opened ${Math.round(g.totals.openedShare * 100)}%` : ""}
            {g.totals.medianReplyMs !== null ? `; you usually answer ${within(g.totals.medianReplyMs)}` : ""}.
          </p>
          <div className="learning-groups">
            <Group title="You answer" empty="No one you answer most of the time yet." people={g.youAnswer} line={(p) => `answered ${p.replied} of ${p.threads}${p.medianReplyMs !== null ? `, usually ${within(p.medianReplyMs)}` : ""}`} />
            <Group title="You don't read" empty="Nothing you ignore." people={g.youDontRead} line={(p) => `${p.received} emails, ${p.opened ? `${p.opened} opened` : "none opened"}${p.unsubscribable ? " · can unsubscribe" : ""}`} />
            <Group title="You follow up with" empty="No one you've had to chase." people={g.youChase} line={(p) => `chased ${p.chased} ${p.chased === 1 ? "time" : "times"}`} />
            <Group title="You write to most" empty="No one yet." people={g.youWriteTo} line={(p) => `${p.sentTo} emails sent`} />
          </div>
        </>
      )}

      <section className="learning-card">
        <h3>What you did, last {d.actions.days} days</h3>
        {d.actions.total ? (
          <p>
            {d.actions.total.toLocaleString()} {d.actions.total === 1 ? "action" : "actions"}:{" "}
            {[
              ["app", `in ${APP_NAME}`],
              ["agent", "agents' suggestions you approved"],
              ["mailbox", "in Gmail or on your phone"],
            ]
              .filter(([k]) => d.actions.bySource[k])
              .map(([k, label]) => `${d.actions.bySource[k].toLocaleString()} ${label}`)
              .join(", ")}
            .
          </p>
        ) : (
          <p className="muted">Nothing logged yet. From now on, what you do with your mail here, in Gmail or on your phone is recorded so the agents learn from it.</p>
        )}
        <p className="muted">
          Gmail&apos;s history is read when you open the Inbox and three times a day{s.syncedAt ? `; last read ${listDate(s.syncedAt)}` : ""}.
        </p>
      </section>
    </div>
  );
}

const KIND_LABEL: Record<string, string> = {
  client: "Clients",
  prospect: "Prospects",
  team: "Team",
  partner: "Partners",
  vendor: "Vendors",
  investor: "Investors",
  advisor: "Advisors",
  family: "Family",
  friend: "Friends",
  community: "Community",
  service: "Services",
  other: "Others",
};

// The profile of who the owner is (lib/identity.ts), written from their mail after the study.
function WhoYouAre({ d, busy, onRewrite }: { d: Data; busy: boolean; onRewrite: () => void }) {
  const s = d.study;
  const id = d.identity;
  const status =
    s.status !== "done"
      ? "Comes next, once the study has read your mail."
      : s.identity === "pending" || s.identity === "running"
        ? "Writing who you are from your mail…"
        : s.identity === "waiting_agent"
          ? "Waiting for Claude Code on your Mac: it writes this on its next run (about 7 am, 1 pm or 7 pm), on your Max plan. To have the server write it instead, pick a model under Settings → AI connections → Your profile (about 10¢ an inbox with Claude Sonnet)."
          : s.identity === "failed"
            ? `Stopped: ${s.identityError}. It tries again by itself in a few hours.`
            : "";
  const byKind = new Map<string, StoredIdentity["people"]>();
  for (const p of id?.people || []) byKind.set(p.relationship, [...(byKind.get(p.relationship) || []), p]);
  return (
    <section className="learning-card learning-who">
      <h3>Who you are, from your mail</h3>
      {id ? (
        <>
          <p>{id.summary}</p>
          {(id.work.role || id.work.organization) && (
            <p>
              <strong>Work:</strong> {[id.work.role, id.work.organization].filter(Boolean).join(", ")}
              {id.work.business ? `. ${id.work.business}` : ""}
              {id.work.industry ? ` (${id.work.industry})` : ""}
            </p>
          )}
          {id.topics.length > 0 && (
            <p>
              <strong>Going on:</strong> {id.topics.join(" · ")}
            </p>
          )}
          {byKind.size > 0 && (
            <ul className="learning-people">
              {[...byKind].map(([k, ps]) => (
                <li key={k}>
                  <strong>{KIND_LABEL[k] || k}:</strong>{" "}
                  {ps.map((p, i) => (
                    <span key={p.email} title={`${p.email}${p.note ? `: ${p.note}` : ""}`}>
                      {i ? ", " : ""}
                      {p.name || p.email}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          )}
          {id.style && (
            <p>
              <strong>How you write:</strong> {id.style}
            </p>
          )}
          {id.facts.length > 0 && (
            <>
              <p>
                <strong>Facts Draft for me can reference</strong> <span className="muted">(used to verify promises and details when writing replies)</span>
              </p>
              <ul className="learning-facts">
                {id.facts.map((f) => (
                  <li key={f.fact}>{f.fact}</li>
                ))}
              </ul>
            </>
          )}
          <div className="learning-row">
            <span className="muted">
              Written by {id.model} from {id.emailsRead.toLocaleString()} emails, {listDate(id.at)}
              {s.identityCost ? ` · ${s.identityCost < 0.01 ? "under 1¢" : `${Math.round(s.identityCost * 100)}¢`}` : ""}
            </span>
            <span className="spacer" />
            <button className="btn" disabled={busy || s.identity === "running"} onClick={onRewrite}>
              {s.identity === "running" ? "Writing…" : "Write again"}
            </button>
          </div>
        </>
      ) : null}
      {status && <p className={s.identity === "failed" ? "learning-warn" : "learning-progress"}>{status}</p>}
      <p className="muted">To write this, the text of up to 200 emails you sent and 60 personal emails you received (no newsletters or promotions) goes to Claude once. Only the profile is kept; triage uses it to tell who matters.</p>
    </section>
  );
}

function Group({ title, empty, people, line }: { title: string; empty: string; people: HabitPerson[]; line: (p: HabitPerson) => string }) {
  return (
    <section className="learning-card learning-group">
      <h3>{title}</h3>
      {people.length ? (
        <ul>
          {people.map((p) => (
            <li key={p.email}>
              <strong title={p.email}>{p.name || p.email}</strong>
              <span className="muted">{line(p)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{empty}</p>
      )}
    </section>
  );
}

// "within the hour", "in about 3 hours", "in about 2 days"
export function within(ms: number): string {
  const h = ms / 3600_000;
  if (h < 1) return "within the hour";
  if (h < 36) return `in about ${Math.round(h)} ${Math.round(h) === 1 ? "hour" : "hours"}`;
  const days = Math.round(h / 24);
  return `in about ${days} days`;
}
