"use client";
import { CalendarPage } from "./CalendarSettings.tsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ModelInfo, TriageSettings } from "@/lib/autotriage.ts";
import type { Worker } from "@/lib/jobs.ts";
import type { AutoRemind, FollowUpsTo, RemindCondition, ReminderSettings } from "@/lib/remind.ts";
import { DEFAULT_MAIL_SETTINGS, type MailSettings } from "@/lib/inboxrules.ts";
import { UNDO_SEND_CHOICES, undoSendLabel } from "@/lib/undosend.ts";
import { cleanSignature, type InboxSignature } from "@/lib/signature.ts";
import { safeHtml } from "@/lib/safehtml.ts";
import { api } from "./api.ts";
import { COMMANDS } from "./commands.ts";
import { openDate } from "./format.ts";
import { Icon, isIcon, type IconName } from "./icons.tsx";
import { EditionCards } from "./EditionPanels.tsx";
import type { SettingsSection } from "@/lib/edition.ts";
import { AiConnections } from "./AiConnections.tsx";
import { Card, Row } from "./SettingsCard.tsx";
import { DefaultMailCard } from "./DefaultMailApp.tsx";
import { CleanupPage } from "./CleanupPage.tsx";
import { APP_NAME } from "@/lib/brand.ts";
import { ACTION_WORDS, AUDIT_GROUPS, AUDIT_KEEP_DAYS, GROUP_WORDS, type AuditEvent, type AuditGroup } from "@/lib/audit.ts";

// `ed:<id>`: a section the edition adds (lib/edition.ts, /api/edition/settings), drawn from data.
export type SettingsTab = "account" | "inbox" | "calendar" | "cleanup" | "signature" | "reminders" | "ai" | "triage" | "agents" | "learning" | "shortcuts" | `ed:${string}`;

type Account = { email: string; name: string; primary?: boolean };
type Token = { id: string; label: string; kind: "token" | "oauth"; canSend: boolean; lastUsedAt: number | null };
type Triage = { inboxes: TriageSettings[]; models: ModelInfo[]; frequencies: { hours: number; label: string }[]; waiting?: Record<string, string> };

// Left list of sections, the chosen one on the right as cards of rows (what it is on the left, the
// control on the right), laid out like the ChatGPT and Claude apps' settings. Every switch and menu
// saves as you change it; the bigger editors (signature, agent setup, auto triage runs) open on top.
const TABS: { id: SettingsTab; label: string; icon: IconName; group: string; words: string }[] = [
  { id: "account", label: "Account", icon: "person", group: "General", words: "inbox inboxes sign out add google export download data delete account privacy activity audit log history" },
  { id: "inbox", label: "Inbox", icon: "inbox", group: "General", words: "send mark done archive reply inbox zero clean up sent" },
  { id: "calendar", label: "Calendar & video", icon: "video", group: "General", words: "zoom google meet calendar meeting video call connect invite schedule event" },
  { id: "cleanup", label: "Free up space", icon: "broom", group: "General", words: "storage space delete forever shred empty trash spam retention rules old mail big emails files codes privacy sensitive" },
  { id: "signature", label: "Signature", icon: "signature", group: "General", words: "sign-off footer" },
  { id: "reminders", label: "Reminders", icon: "clock", group: "General", words: "remind follow up folder auto weekdays default no reply" },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: "keyboard", group: "General", words: "keys hotkeys" },
  { id: "ai", label: "AI connections", icon: "spark", group: "Agents", words: "codex claude grok hermes gemini google openrouter openai api key model provider connect worker mac mini always on draft for me iphone" },
  { id: "triage", label: "Auto triage", icon: "bolt", group: "Agents", words: "schedule model claude rules" },
  { id: "agents", label: "Agent access", icon: "key", group: "Agents", words: "mcp token codex claude chatgpt connect" },
  { id: "learning", label: "How you use email", icon: "chart", group: "Agents", words: "learning habits profile" },
];

const AUTO: { id: AutoRemind; label: string }[] = [
  { id: "follow_up", label: "Messages that need a follow-up" },
  { id: "external", label: "Messages with an external recipient" },
  { id: "none", label: "No messages" },
];

export function SettingsModal({
  initialTab,
  me,
  account,
  accounts,
  demo,
  remind,
  sigRev,
  onRemindSaved,
  onSwitchAccount,
  onAddAccount,
  onSignOut,
  onEditSignature,
  onAgentSetup,
  onTriageDetails,
  onLearning,
  onToast,
  onClose,
}: {
  initialTab: SettingsTab;
  me: string;
  account: string;
  accounts: Account[];
  demo: boolean;
  remind: ReminderSettings;
  sigRev: number;
  onRemindSaved: (s: ReminderSettings) => void;
  onSwitchAccount: (email: string) => void;
  onAddAccount: () => void;
  onSignOut: () => void;
  onEditSignature: () => void;
  onAgentSetup: () => void;
  onTriageDetails: () => void;
  onLearning: () => void;
  onToast?: (text: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [query, setQuery] = useState("");
  // The edition's own sections (the cloud's plan and usage); a self-hosted copy answers 404 and has none.
  const [extra, setExtra] = useState<SettingsSection[]>([]);
  const loadExtra = useMemo(
    () => () =>
      fetch("/api/edition/settings")
        .then((r) => (r.ok ? r.json() : { sections: [] }))
        .then((j: { sections?: SettingsSection[] }) => setExtra(j.sections || []))
        .catch(() => undefined),
    [],
  );
  useEffect(() => {
    loadExtra();
  }, [loadExtra]);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => dialog.current?.focus(), []);
  // Esc closes, unless an editor opened from here is on top (it closes first).
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".overlay:not(.settings-overlay), .sheet")) onClose();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const ql = query.trim().toLowerCase();
  const tabs = [...TABS, ...extra.map((x) => ({ id: `ed:${x.id}` as SettingsTab, label: x.label, icon: (isIcon(x.icon) ? x.icon : "gear") as IconName, group: x.group, words: x.words }))];
  const shown = tabs.filter((t) => !ql || t.label.toLowerCase().includes(ql) || t.words.includes(ql));
  const groups = [...new Set(shown.map((t) => t.group))];
  const current = tabs.find((t) => t.id === tab) || TABS[0];
  const section = tab.startsWith("ed:") ? extra.find((x) => `ed:${x.id}` === tab) : undefined;

  return createPortal(
    <div className="overlay settings-overlay" onMouseDown={onClose}>
      <div className="settings" role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1} ref={dialog} onMouseDown={(e) => e.stopPropagation()}>
        <aside className="settings-nav">
          <div className="settings-nav-head">
            <h2>Settings</h2>
            <button className="icon-btn settings-close" onClick={onClose} aria-label="Close settings">
              <Icon name="close" />
            </button>
          </div>
          <label className="settings-search">
            <Icon name="search" size={14} />
            <input placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && shown[0] && setTab(shown[0].id)} />
          </label>
          <div className="settings-tabs">
            {groups.map((g) => (
              <div key={g} className="settings-group">
                <div className="settings-group-label">{g}</div>
                {shown
                  .filter((t) => t.group === g)
                  .map((t) => (
                    <button key={t.id} className={t.id === tab ? "settings-tab active" : "settings-tab"} onClick={() => setTab(t.id)}>
                      <Icon name={t.icon} />
                      <span>{t.label}</span>
                    </button>
                  ))}
              </div>
            ))}
            {!shown.length && <p className="muted settings-none">No settings match</p>}
          </div>
        </aside>
        <section className="settings-page">
          <div className="settings-page-inner">
            {tab !== "ai" && <h1>{tab.startsWith("ed:") && !section ? "" : current.label}</h1>}
            {section && <EditionCards cards={section.cards} onChanged={loadExtra} />}
            {tab === "account" && <AccountPage me={me} account={account} accounts={accounts} demo={demo} onSwitch={onSwitchAccount} onAdd={onAddAccount} onSignOut={onSignOut} />}
            {tab === "inbox" && <InboxPage account={account || me} />}
            {tab === "calendar" && <CalendarPage />}
            {tab === "cleanup" && <CleanupPage account={account || me} say={onToast || (() => undefined)} />}
            {tab === "signature" && <SignaturePage account={account || me} rev={sigRev} onEdit={onEditSignature} />}
            {tab === "reminders" && (
              <>
                <RemindersPage initial={remind} onSaved={onRemindSaved} />
                <FollowUpMove account={account || me} />
              </>
            )}
            {tab === "shortcuts" && <ShortcutsPage />}
            {tab === "ai" && <AiConnections onOtherApps={onAgentSetup} onTriage={() => setTab("triage")} workers={<WorkersCard />} />}
            {tab === "triage" && <TriagePage onDetails={onTriageDetails} />}
            {tab === "agents" && <AgentsPage onSetup={onAgentSetup} />}
            {tab === "learning" && (
              <Card title="Learning">
                <Row title="How you use email" note="Who you answer, how fast, what you archive unread and who you are, read from your mail. Auto triage and agents use it.">
                  <button className="btn" onClick={onLearning}>
                    Open <kbd>G</kbd>
                    <kbd>L</kbd>
                  </button>
                </Row>
              </Card>
            )}
          </div>
        </section>
      </div>
    </div>,
    document.body,
  );
}

function AccountPage({ me, account, accounts, demo, onSwitch, onAdd, onSignOut }: { me: string; account: string; accounts: Account[]; demo: boolean; onSwitch: (e: string) => void; onAdd: () => void; onSignOut: () => void }) {
  if (demo)
    return (
      <>
        <Card>
          <Row title="Demo mailbox" note={`A pretend inbox for trying ${APP_NAME}. Nothing here is sent.`} />
        </Card>
        <ActivityCard />
        <DataCard me={me} demo />
      </>
    );
  return (
    <>
      <Card title="Inboxes">
        {accounts.map((a, i) => (
          <Row
            key={a.email}
            title={
              <span className="settings-acct">
                <span className={a.email === account ? "acct-dot on" : "acct-dot"}>{(a.email[0] || "?").toUpperCase()}</span>
                {a.email}
              </span>
            }
            note={[a.primary ? "Signed in with this one" : "", i < 9 ? `Ctrl ${i + 1} switches to it` : ""].filter(Boolean).join(" · ")}
          >
            {a.email === account ? (
              <span className="settings-tag">Open</span>
            ) : (
              <button className="btn" onClick={() => onSwitch(a.email)}>
                Switch
              </button>
            )}
          </Row>
        ))}
        <Row title="Add an inbox" note={`Sign in to another Google account; every inbox shares one ${APP_NAME}.`}>
          <button className="btn" onClick={onAdd}>
            Add
          </button>
        </Row>
      </Card>
      <Card title="Session">
        <Row title={`Signed in as ${me}`} note={`Signs out of ${APP_NAME} on this device.`}>
          <button className="btn danger" onClick={onSignOut}>
            Sign out
          </button>
        </Row>
      </Card>
      <ActivityCard />
      <DataCard me={me} demo={false} />
    </>
  );
}

// Who did what (lib/audit.ts): the owner, an agent by its name, a worker, or a scheduled task.
function actorWords(a: AuditEvent["actor"]): string {
  if (a.kind === "owner") return "You";
  if (a.kind === "agent") return a.label || "An agent";
  if (a.kind === "worker") return a.label || "A worker";
  return a.label || (a.id ? `Scheduled: ${a.id}` : APP_NAME);
}

// The counts an event carries, in words ("3 recipients, 1 failed · via chat").
function detailWords(e: AuditEvent): string {
  const d = e.details;
  const n = (k: string, one: string, many = `${one}s`) => (typeof d[k] === "number" ? `${d[k]} ${d[k] === 1 ? one : many}` : "");
  const parts = [
    n("recipients", "recipient"),
    typeof d.failed === "number" && d.failed > 0 ? `${d.failed} failed` : "",
    n("items", "item"),
    n("undone", "item undone", "items undone"),
    typeof d.files === "number" && d.files > 0 ? n("files", "file") : "",
    n("rows", "row"),
    typeof d.provider === "string" ? d.provider : "",
    typeof d.area === "string" ? d.area : "",
    d.ok === false ? "it failed" : "",
    typeof d.via === "string" && d.via !== "composer" ? `via ${d.via}` : "",
  ];
  return parts.filter(Boolean).join(", ");
}

// Settings → Account → Activity: the latest events of the audit log, a filter by kind, more on
// request, and the whole log as a JSON file. Read-only: nothing here changes or removes an event.
function ActivityCard() {
  const [group, setGroup] = useState<AuditGroup | "">("");
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const load = async (g: AuditGroup | "", before?: string) => {
    setError("");
    try {
      const qs = new URLSearchParams();
      if (g) qs.set("group", g);
      if (before) qs.set("before", before);
      const r = await api<{ events: AuditEvent[]; more: boolean }>(`/api/audit?${qs}`);
      setEvents((cur) => (before && cur ? [...cur, ...r.events] : r.events));
      setMore(r.more);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    void load(group);
  }, [group]);
  return (
    <Card
      title="Activity"
      aside={
        <select className="activity-filter" value={group} onChange={(e) => setGroup(e.target.value as AuditGroup | "")} aria-label="Show">
          <option value="">Everything</option>
          {AUDIT_GROUPS.map((g) => (
            <option key={g} value={g}>
              {GROUP_WORDS[g]}
            </option>
          ))}
        </select>
      }
    >
      {error && <Row title="Couldn't load the activity" note={<span className="danger">{error}</span>} />}
      {events && !events.length && !error && <Row title="Nothing yet" note={`Sends, decisions on agents' drafts and proposals, agents' actions, tokens, keys, settings and sign-ins show here. Kept ${AUDIT_KEEP_DAYS} days.`} />}
      {events?.map((e) => (
        <Row
          key={e.id}
          title={
            <>
              {ACTION_WORDS[e.action] || e.action}
              <span className="activity-who"> · {actorWords(e.actor)}</span>
            </>
          }
          note={[openDate(new Date(e.at).getTime()), e.inbox || "", detailWords(e)].filter(Boolean).join(" · ")}
        />
      ))}
      {more && events && (
        <Row title="Older activity">
          <button className="btn" onClick={() => void load(group, events.at(-1)?.id)}>
            Show more
          </button>
        </Row>
      )}
      <Row title="Download the activity log" note={`A JSON file of every event kept (${AUDIT_KEEP_DAYS} days). Ids and counts only: no email text, subjects or recipients' addresses.`}>
        <a className="btn" href="/api/audit/export" download>
          Download
        </a>
      </Row>
    </Card>
  );
}

// Export my data and Delete my account (app/api/account/*). Neither touches the mail in Gmail.
function DataCard({ me, demo }: { me: string; demo: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const matches = typed.trim().toLowerCase() === me.toLowerCase();
  const remove = async () => {
    if (!matches || busy) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/account/delete", { method: "POST", json: { confirm: typed.trim() } });
      location.href = "/";
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <Card title="Your data">
      <Row title="Export my data" note={`A JSON file of everything ${APP_NAME} stores for you: settings, drafts and proposals, reminders, what it learned. Your mail stays in Gmail; keys and tokens are left out.`}>
        <a className="btn" href="/api/account/export" download>
          Download
        </a>
      </Row>
      {!confirming ? (
        <Row
          title={demo ? "Reset the demo" : "Delete my account"}
          note={
            demo
              ? "Starts the demo mailbox over and clears everything saved for it."
              : `Removes everything ${APP_NAME} stores for you and every inbox only you use, takes back its access to those Google accounts, and signs you out. Your mail in Gmail isn't touched.`
          }
        >
          <button className="btn danger" onClick={() => setConfirming(true)}>
            {demo ? "Reset…" : "Delete…"}
          </button>
        </Row>
      ) : (
        <Row title={`Type ${me} to confirm`} note={error ? <span className="danger">{error}</span> : demo ? "The demo starts over." : "This can't be undone. Export your data first if you want a copy."}>
          <span className="settings-inline">
            <input autoFocus value={typed} placeholder={me} aria-label="Your address" onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === "Enter" && remove()} />
          </span>
          <button className="btn danger" disabled={!matches || busy} onClick={remove}>
            {busy ? "Working…" : demo ? "Reset" : "Delete"}
          </button>
          <button
            className="btn"
            onClick={() => {
              setConfirming(false);
              setTyped("");
              setError("");
            }}
          >
            Cancel
          </button>
        </Row>
      )}
    </Card>
  );
}

const SOURCE: Record<InboxSignature["source"], string> = {
  saved: `Written in ${APP_NAME}`,
  sent: "Found in your latest sent email",
  gmail: "Taken from Gmail's signature setting",
  none: "No signature yet",
};

function SignaturePage({ account, rev, onEdit }: { account: string; rev: number; onEdit: () => void }) {
  const [sig, setSig] = useState<InboxSignature | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<InboxSignature>("/api/signature")
      .then(setSig)
      .catch((e: Error) => setError(e.message));
  }, [rev, account]);
  return (
    <Card title={account} aside={<span className="muted">each inbox has its own</span>}>
      <Row title="Signature" note={error || (sig ? `${SOURCE[sig.source]}. Send adds it below your email.` : "Loading…")}>
        <button className="btn" onClick={onEdit}>
          {sig?.source === "none" ? "Write one" : "Edit"}
        </button>
      </Row>
      {sig && sig.html && <div className="settings-sig" dangerouslySetInnerHTML={{ __html: safeHtml(cleanSignature(sig.html)) }} />}
    </Card>
  );
}

function RemindersPage({ initial, onSaved }: { initial: ReminderSettings; onSaved: (s: ReminderSettings) => void }) {
  const [s, setS] = useState(initial);
  const [state, setState] = useState<"" | "saving" | "saved" | string>("");
  const saved = useRef(JSON.stringify(initial));
  const time = `${String(s.hour).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}`;
  // Saves a moment after the last change, so typing a number of days is one save.
  useEffect(() => {
    if (JSON.stringify(s) === saved.current) return;
    setState("saving");
    const t = setTimeout(async () => {
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || s.tz;
        const r = await api<ReminderSettings>("/api/reminders/settings", { method: "PUT", json: { ...s, tz } });
        saved.current = JSON.stringify(s);
        onSaved(r);
        setState("saved");
      } catch (e) {
        setState((e as Error).message);
      }
    }, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s]);
  const status = state === "saving" ? "Saving…" : state === "saved" ? "Saved" : state;
  return (
    <Card title="All your inboxes" aside={status && <span className={state === "saving" || state === "saved" ? "muted" : "danger"}>{status}</span>}>
      <Row title="Default reminder" note="Used by Auto Reminders and when you don't give a date or time.">
        <span className="settings-inline">
          in
          <input type="number" min={1} max={60} value={s.days} aria-label="Days" onChange={(e) => setS({ ...s, days: Math.max(1, Math.min(60, Number(e.target.value) || 1)) })} />
          days at
          <input
            type="time"
            value={time}
            aria-label="Time"
            onChange={(e) => {
              const [h, m] = e.target.value.split(":").map(Number);
              if (Number.isFinite(h) && Number.isFinite(m)) setS({ ...s, hour: h, minute: m });
            }}
          />
        </span>
      </Row>
      <Row title="When no one replies" note="Where your sent emails come back when they get no answer. Reminders you set with “regardless” always come back to the Inbox.">
        <select value={s.followUps} onChange={(e) => setS({ ...s, followUps: e.target.value as FollowUpsTo })} aria-label="When no one replies">
          <option value="folder">Follow up folder</option>
          <option value="inbox">Inbox</option>
        </select>
      </Row>
      <Row title="Remind me" note="Whether the reminder still comes back once they've answered.">
        <select value={s.condition} onChange={(e) => setS({ ...s, condition: e.target.value as RemindCondition })}>
          <option value="no_reply">If no reply</option>
          <option value="always">Regardless</option>
        </select>
      </Row>
      <Row title="Auto Reminders" note="Add your default reminder to these emails by themselves when you send them.">
        <select value={s.auto} onChange={(e) => setS({ ...s, auto: e.target.value as AutoRemind })}>
          {AUTO.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </Row>
      <Row title="Weekdays only" note="Count days Monday to Friday: 2 days on Friday returns on Tuesday.">
        <input type="checkbox" className="switch" checked={s.weekdaysOnly} onChange={(e) => setS({ ...s, weekdaysOnly: e.target.checked })} aria-label="Weekdays only" />
      </Row>
    </Card>
  );
}

// The one-time move: follow-ups that came back to this Inbox before the Follow up folder existed go
// into it. Counted first (read-only), moved only on the owner's click, with Undo.
function FollowUpMove({ account }: { account: string }) {
  type Found = { count: number; complete?: boolean; ids: string[]; sample: { id: string; subject: string; date: number }[] };
  const [found, setFound] = useState<Found | null>(null);
  const [step, setStep] = useState<"idle" | "counting" | "confirm" | "running" | "done">("idle");
  const [moved, setMoved] = useState<string[]>([]);
  const [error, setError] = useState("");
  useEffect(() => (setFound(null), setStep("idle"), setMoved([]), setError("")), [account]);
  const count = async () => {
    setStep("counting");
    setError("");
    try {
      setFound(await api<Found>("/api/reminders/move"));
    } catch (e) {
      setError((e as Error).message);
    }
    setStep("idle");
  };
  const run = async (undo = false) => {
    setStep("running");
    setError("");
    let left = undo ? moved : found?.ids || [];
    const handled: string[] = [];
    try {
      while (left.length) {
        const r = await api<{ ids: string[]; remaining: string[] }>("/api/reminders/move", { method: "POST", json: { ids: left, undo } });
        handled.push(...r.ids);
        left = r.remaining || [];
      }
      setMoved(undo ? [] : handled);
      setFound(undo ? null : { count: 0, ids: [], sample: [] });
      setStep(undo ? "idle" : "done");
    } catch (e) {
      if (!undo) setMoved(handled);
      setError((e as Error).message);
      setStep(handled.length && !undo ? "done" : "idle");
    }
  };
  const n = found?.count || 0;
  return (
    <Card title={account}>
      <Row
        title="Move follow-ups out of the Inbox"
        note={
          error ? (
            <span className="danger">{error}</span>
          ) : step === "done" ? (
            `${moved.length} moved to Follow up.`
          ) : found ? (
            n ? (
              <>
                {found.complete === false ? "At least " : ""}
                {n} conversation{n === 1 ? " is" : "s are"} in this Inbox only because a reminder brought {n === 1 ? "it" : "them"} back with no reply
                {found.sample.length ? `, like “${found.sample.map((x) => x.subject).slice(0, 3).join("”, “")}”` : ""}.
              </>
            ) : (
              "Nothing to move: no reminder-returned emails are waiting in this Inbox."
            )
          ) : (
            "Finds emails you sent that a reminder brought back to this Inbox before the Follow up folder, and moves them there. Nothing changes until you confirm."
          )
        }
      >
        {step === "counting" || step === "running" ? (
          <span className="muted">{step === "counting" ? "Counting…" : "Moving…"}</span>
        ) : step === "done" ? (
          <span className="settings-inline">
            {moved.length ? (
              <button className="btn" onClick={() => run(true)}>
                Undo
              </button>
            ) : null}
            <button className="btn" onClick={count}>
              Count again
            </button>
          </span>
        ) : step === "confirm" && found ? (
          <span className="settings-inline">
            <button className="btn" onClick={() => setStep("idle")}>
              Cancel
            </button>
            <button className="btn primary" onClick={() => run()}>
              Move {n} to Follow up
            </button>
          </span>
        ) : n ? (
          <button className="btn" onClick={() => setStep("confirm")}>
            Move {n}…
          </button>
        ) : (
          <button className="btn" onClick={count}>
            {found ? "Count again" : "Count"}
          </button>
        )}
      </Row>
    </Card>
  );
}

// Send and mark done (all inboxes), and the one-time cleanup of conversations that sit in this
// inbox only because the owner's own email is the newest in them (counted first, run on their yes).
function InboxPage({ account }: { account: string }) {
  const [s, setS] = useState<MailSettings | null>(null);
  const [state, setState] = useState("");
  useEffect(() => {
    api<MailSettings>("/api/settings/mail")
      .then(setS)
      .catch((e) => (setS(DEFAULT_MAIL_SETTINGS), setState((e as Error).message)));
  }, []);
  const change = async (next: MailSettings) => {
    setS(next);
    setState("saving");
    try {
      setS(await api<MailSettings>("/api/settings/mail", { method: "PUT", json: next }));
      setState("saved");
    } catch (e) {
      setState((e as Error).message);
    }
  };
  const status = state === "saving" ? "Saving…" : state === "saved" ? "Saved" : state;

  type Found = { count: number; ids: string[]; sample: { id: string; subject: string; date: number }[] };
  type Slice = Found & { next: number | null; total: number };
  const [found, setFound] = useState<Found | null>(null);
  const [step, setStep] = useState<"idle" | "counting" | "confirm" | "running" | "done">("idle");
  const [cleaned, setCleaned] = useState<string[]>([]);
  const [error, setError] = useState("");
  useEffect(() => (setFound(null), setStep("idle"), setCleaned([]), setError("")), [account]);
  // Gmail lets the server read a big Inbox only slowly, so the count comes in slices: each one says
  // where the next starts, and a refused slice is tried again after a pause.
  const [read, setRead] = useState<{ done: number; total: number } | null>(null);
  const count = async () => {
    setStep("counting");
    setError("");
    setRead(null);
    const all: Found = { count: 0, ids: [], sample: [] };
    let from: number | null = 0;
    let refused = 0;
    try {
      while (from !== null) {
        let r: Slice;
        try {
          r = await api<Slice>(`/api/inbox-cleanup?from=${from}`);
        } catch (e) {
          if (++refused > 3) throw e;
          await new Promise((res) => setTimeout(res, 30_000));
          continue;
        }
        if (r.next === from) {
          // Gmail refused at once: wait, and give up after a few tries in a row.
          if (++refused > 5) throw new Error("Gmail keeps refusing to read this inbox right now. Try again in a few minutes.");
          await new Promise((res) => setTimeout(res, 30_000));
        } else refused = 0;
        all.ids.push(...r.ids);
        all.count += r.count;
        all.sample = [...all.sample, ...r.sample].sort((a, b) => b.date - a.date).slice(0, 5);
        from = r.next;
        setRead({ done: from ?? r.total, total: r.total });
      }
      setFound(all);
      setStep("idle");
    } catch (e) {
      setError((e as Error).message);
      setStep("idle");
    }
  };
  // The server works in batches inside its time budget and hands back what is left.
  const [progress, setProgress] = useState(0);
  const run = async (undo = false) => {
    setStep("running");
    setError("");
    setProgress(0);
    let left = undo ? cleaned : found?.ids || [];
    const handled: string[] = [];
    let stalled = 0;
    try {
      while (left.length) {
        const r = await api<{ ids: string[]; remaining: string[] }>("/api/inbox-cleanup", { method: "POST", json: { ids: left, undo } });
        handled.push(...r.ids);
        setProgress(handled.length);
        // Nothing moved: Gmail refused straight away, so give it a moment.
        if ((r.remaining || []).length === left.length) {
          if (++stalled > 5) throw new Error("Gmail keeps refusing changes to this inbox right now. Count again in a few minutes to finish.");
          await new Promise((res) => setTimeout(res, 30_000));
        } else stalled = 0;
        left = r.remaining || [];
      }
      setCleaned(undo ? [] : handled);
      setFound(undo ? null : { count: 0, ids: [], sample: [] });
      setStep(undo ? "idle" : "done");
    } catch (e) {
      if (!undo) setCleaned(handled);
      setError((e as Error).message);
      setStep(handled.length && !undo ? "done" : "idle");
    }
  };

  return (
    <>
      <Card title="Sending" aside={status && <span className={state === "saving" || state === "saved" ? "muted" : "danger"}>{status}</span>}>
        <Row title="Undo send" note="After Send, the email waits this long before it goes. Press Z or ⌘Z, or Undo on the “Sending…” note, to bring it back and edit it.">
          <select
            value={s?.undoSendSeconds ?? DEFAULT_MAIL_SETTINGS.undoSendSeconds}
            disabled={!s}
            onChange={(e) => s && change({ ...s, undoSendSeconds: Number(e.target.value) })}
            aria-label="Undo send"
          >
            {UNDO_SEND_CHOICES.map((n) => (
              <option key={n} value={n}>
                {undoSendLabel(n)}
              </option>
            ))}
          </select>
        </Row>
        <Row title="Mark done when you send a reply" note="The conversation leaves the Inbox once you answer and comes back when they reply. ⌘⇧↵ always sends and marks done.">
          <input
            type="checkbox"
            className="switch"
            checked={s?.sendMarksDone ?? DEFAULT_MAIL_SETTINGS.sendMarksDone}
            disabled={!s}
            onChange={(e) => s && change({ ...s, sendMarksDone: e.target.checked })}
            aria-label="Mark done when you send a reply"
          />
        </Row>
        <Row title={`Add “Sent with ${APP_NAME}”`} note={`A small line under your signature with a link to ${APP_NAME}’s website, on every email you send. Turn it off and nothing is added.`}>
          <input
            type="checkbox"
            className="switch"
            checked={s?.sentWith ?? DEFAULT_MAIL_SETTINGS.sentWith}
            disabled={!s}
            onChange={(e) => s && change({ ...s, sentWith: e.target.checked })}
            aria-label={`Add “Sent with ${APP_NAME}” to emails I send`}
          />
        </Row>
      </Card>
      <DefaultMailCard />
      <Card title={account}>
        <Row
          title="Clean up sent conversations"
          note={
            error ? (
              <span className="danger">{error}</span>
            ) : step === "done" ? (
              `${cleaned.length} marked done. They come back when someone answers. Count again to check for more.`
            ) : found ? (
              found.count ? (
                <>
                  {found.count} conversation{found.count === 1 ? "" : "s"} sit in this Inbox only because your own email is the newest in {found.count === 1 ? "it" : "them"}
                  {found.sample.length ? `, like “${found.sample.map((x) => x.subject).slice(0, 3).join("”, “")}”` : ""}. Ones a reminder brought back stay.
                </>
              ) : (
                "Nothing to clean up: every conversation in this Inbox is waiting on you."
              )
            ) : (
              "Finds conversations in this Inbox where your own email is the newest, and marks them done. Nothing changes until you confirm."
            )
          }
        >
          {step === "counting" || step === "running" ? (
            <span className="muted">{step === "counting" ? (read ? `Read ${read.done} of ${read.total}…` : "Counting…") : progress ? `${progress} so far…` : "Working…"}</span>
          ) : step === "done" ? (
            <span className="settings-inline">
              {cleaned.length ? (
                <button className="btn" onClick={() => run(true)}>
                  Undo
                </button>
              ) : null}
              <button className="btn" onClick={count}>
                Count again
              </button>
            </span>
          ) : step === "confirm" && found ? (
            <span className="settings-inline">
              <button className="btn" onClick={() => setStep("idle")}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => run()}>
                Mark {found.count} done
              </button>
            </span>
          ) : found?.count ? (
            <button className="btn" onClick={() => setStep("confirm")}>
              Clean up {found.count}…
            </button>
          ) : (
            <button className="btn" onClick={count}>
              {found ? "Count again" : "Count"}
            </button>
          )}
        </Row>
      </Card>
    </>
  );
}

function ShortcutsPage() {
  const [query, setQuery] = useState("");
  const sections = useMemo(() => {
    const ql = query.toLowerCase();
    const out = new Map<string, typeof COMMANDS>();
    for (const c of COMMANDS) {
      if (!c.keys.length || (ql && !c.label.toLowerCase().includes(ql))) continue;
      out.set(c.section, [...(out.get(c.section) || []), c]);
    }
    return [...out.entries()];
  }, [query]);
  return (
    <>
      <input className="settings-filter" placeholder="Search shortcuts" value={query} onChange={(e) => setQuery(e.target.value)} />
      {sections.map(([section, cmds]) => (
        <Card key={section} title={section}>
          {cmds.map((c) => (
            <Row key={c.id} title={c.label}>
              <span className="keys">{c.keys.map((k, j) => (k === "then" ? <span key={j} className="then">then</span> : <kbd key={j}>{k}</kbd>))}</span>
            </Row>
          ))}
        </Card>
      ))}
    </>
  );
}

function TriagePage({ onDetails }: { onDetails: () => void }) {
  const [d, setD] = useState<Triage | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<Triage>("/api/autotriage")
      .then(setD)
      .catch((e: Error) => setError(e.message));
  }, []);
  const save = async (account: string, patch: Partial<Pick<TriageSettings, "enabled" | "everyHours" | "model">>) => {
    setD((x) => (x ? { ...x, inboxes: x.inboxes.map((s) => (s.account === account ? { ...s, ...patch } : s)) } : x));
    try {
      const r = await api<Pick<Triage, "inboxes" | "waiting">>("/api/autotriage", { method: "POST", json: { account, ...patch } });
      setD((x) => (x ? { ...x, inboxes: r.inboxes, waiting: r.waiting } : x));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <>
      <p className="muted settings-lead">A scheduled pass over each inbox that suggests Done, Unsubscribe, Reply, Remind me, Star or Label. Suggestions wait in Agent proposals until you approve.</p>
      <Card
        title="Inboxes"
        aside={
          <button className="link-btn" onClick={onDetails}>
            Costs, last runs, Run now…
          </button>
        }
      >
        {!d && <Row title={error || "Loading…"} />}
        {d?.inboxes.map((s) => (
          <div key={s.account}>
            <Row title={s.account} note={!s.enabled ? "Off" : d.waiting?.[s.account] ? <span className="danger">{d.waiting[s.account]}</span> : d.models.find((m) => m.id === s.model)?.note}>
              <input type="checkbox" className="switch" checked={s.enabled} onChange={() => save(s.account, { enabled: !s.enabled })} aria-label={`Auto triage for ${s.account}`} />
            </Row>
            {s.enabled && (
              <Row title="How often and with what" note="">
                <span className="settings-inline">
                  <select value={s.everyHours} onChange={(e) => save(s.account, { everyHours: Number(e.target.value) })} aria-label="How often">
                    {d.frequencies.map((f) => (
                      <option key={f.hours} value={f.hours}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                  <select value={s.model} onChange={(e) => save(s.account, { model: e.target.value as TriageSettings["model"] })} aria-label="Which model">
                    {d.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </span>
              </Row>
            )}
          </div>
        ))}
        {d && error && <Row title={<span className="danger">{error}</span>} />}
      </Card>
    </>
  );
}

function AgentsPage({ onSetup }: { onSetup: () => void }) {
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [error, setError] = useState("");
  const load = () =>
    api<{ tokens: Token[] }>("/api/tokens")
      .then((r) => setTokens(r.tokens))
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);
  const toggleSend = async (t: Token) => {
    setTokens((x) => x && x.map((y) => (y.id === t.id ? { ...y, canSend: !t.canSend } : y)));
    try {
      await api(`/api/tokens/${t.id}`, { method: "PATCH", json: { canSend: !t.canSend } });
    } catch (e) {
      setError((e as Error).message);
    }
    void load();
  };
  return (
    <>
      <p className="muted settings-lead">Apps that use {APP_NAME} as you over MCP (Claude, Codex, ChatGPT, Hermes) and pasted tokens. Everything they write waits in Agent drafts for you.</p>
      <Card
        title="Connections"
        aside={
          <button className="btn" onClick={onSetup}>
            Connect an agent…
          </button>
        }
      >
        {!tokens && <Row title={error || "Loading…"} />}
        {tokens && !tokens.length && <Row title="Nothing connected yet" note="Connect an agent to give it the server URL and sign it in once." />}
        {tokens?.map((t) => (
          <Row key={t.id} title={t.label} note={`${t.kind === "oauth" ? "Signed in" : "Token"} · ${t.lastUsedAt ? `last used ${openDate(t.lastUsedAt)}` : "never used"}`}>
            <label className="settings-switch-label">
              <span className="muted">Can send approved</span>
              <input type="checkbox" className="switch" checked={t.canSend} onChange={() => toggleSend(t)} aria-label={`${t.label} can send approved emails`} />
            </label>
          </Row>
        ))}
        {tokens && error && <Row title={<span className="danger">{error}</span>} />}
      </Card>
      <p className="muted settings-foot-note">Permissions, setup steps and Disconnect are under Connect an agent.</p>
    </>
  );
}

// Workers (lib/jobs.ts), under the providers on AI connections: the owner's always-on computers running
// `angel worker`, which write Draft for me for the iPhone and browsers (and the profile and auto
// triage) with Claude Code on the owner's plan.
function WorkersCard() {
  const [workers, setWorkers] = useState<Worker[] | null>(null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [fresh, setFresh] = useState<{ label: string; token: string } | null>(null);
  const [copied, setCopied] = useState("");
  const load = () =>
    api<{ workers: Worker[] }>("/api/workers")
      .then((r) => setWorkers(r.workers))
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
    // Online is about the last 2 minutes; keep it current while this page is open.
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, []);
  const copy = (what: string, text: string) =>
    navigator.clipboard?.writeText(text).then(
      () => (setCopied(what), setTimeout(() => setCopied(""), 1500)),
      () => undefined,
    );
  const add = async () => {
    const name = label.trim() || "Mac mini";
    try {
      const r = await api<{ id: string; token: string }>("/api/workers", { method: "POST", json: { label: name } });
      setFresh({ label: name, token: r.token });
      setAdding(false);
      setLabel("");
      void load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const toggle = async (w: Worker) => {
    setWorkers((x) => x && x.map((y) => (y.id === w.id ? { ...y, enabled: !w.enabled } : y)));
    await api(`/api/workers/${w.id}`, { method: "PATCH", json: { enabled: !w.enabled } }).catch((e: Error) => setError(e.message));
    void load();
  };
  const revoke = async (w: Worker) => {
    setConfirmRevoke(null);
    await api(`/api/workers/${w.id}`, { method: "DELETE" }).catch((e: Error) => setError(e.message));
    void load();
  };
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const engine = (w: Worker) => {
    const c = w.info?.engine === "codex" ? w.info.codex : w.info?.claude;
    const name = w.info?.engine === "codex" ? "Codex" : "Claude Code";
    if (!c) return "";
    if (!c.installed) return `${name} not installed`;
    if (c.signedIn === false) return `${name} not signed in`;
    return c.signedIn ? `${name} signed in${c.plan ? ` (${c.plan})` : ""}` : name;
  };
  return (
    <>
      <p className="muted" style={{ margin: "0 2px 10px", fontSize: 12.5, lineHeight: 1.5 }}>
        A worker is one of your own computers, always on (a Mac mini), that writes for you with Claude Code on your own plan: Draft for me from the iPhone and in a browser, the profile in How you use email, and auto triage set to “Claude Code on your
        worker”. It connects out to {APP_NAME}, so it needs no open port. It can take jobs and answer them, nothing else: it can't read other mail or send. On a laptop you don't need one: the Mac app drafts when you press Draft for me.
      </p>
      <Card
        title="Workers"
        aside={
          !adding && (
            <button className="btn" onClick={() => (setAdding(true), setFresh(null))}>
              Add a worker…
            </button>
          )
        }
      >
        {!workers && <Row title={error || "Loading…"} />}
        {workers && !workers.length && !adding && <Row title="No worker yet" note="Add one, then run the install script on the computer that stays on." />}
        {workers?.map((w) => (
          <Row
            key={w.id}
            title={
              <span className="settings-acct">
                <span className={w.online ? "acct-dot on" : "acct-dot"} aria-hidden>
                  {(w.label[0] || "W").toUpperCase()}
                </span>
                {w.label}
                {w.online && <span className="settings-tag">Online</span>}
              </span>
            }
            note={[
              w.online ? "" : w.lastSeenAt ? `last checked in ${openDate(w.lastSeenAt)}` : "hasn't checked in yet",
              w.info?.host ? `on ${w.info.host}` : "",
              engine(w),
              w.lastJobAt ? `last job ${openDate(w.lastJobAt)}` : "",
              w.info?.lastError ? `last error: ${w.info.lastError}` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            <input type="checkbox" className="switch" checked={w.enabled} onChange={() => toggle(w)} aria-label={`${w.label} takes jobs`} />
            {confirmRevoke === w.id ? (
              <>
                <button className="btn danger" onClick={() => revoke(w)}>
                  Confirm revoke
                </button>
                <button className="btn" onClick={() => setConfirmRevoke(null)}>
                  Cancel
                </button>
              </>
            ) : (
              <button className="btn danger" onClick={() => setConfirmRevoke(w.id)}>
                Revoke
              </button>
            )}
          </Row>
        ))}
        {adding && (
          <Row title="Name it after the computer" note="The phone shows it while it writes (“Mac mini is writing…”).">
            <span className="settings-inline">
              <input autoFocus value={label} placeholder="Mac mini" maxLength={60} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
            </span>
            <button className="btn primary" onClick={add}>
              Add
            </button>
            <button className="btn" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </Row>
        )}
        {workers && error && <Row title={<span className="danger">{error}</span>} />}
      </Card>
      {fresh && (
        <Card title={`Set up “${fresh.label}”`}>
          <div className="settings-sig">
            <p style={{ marginTop: 0 }}>On that computer, with Claude Code installed and signed in, in a clone of this repository:</p>
            <div className="agent-code-head">
              <strong>1. Install the worker</strong>
              <button className="link-btn" onClick={() => copy("cmd", `ANGEL_MAIL_URL=${origin} cli/install-worker.sh`)}>
                {copied === "cmd" ? "Copied" : "Copy"}
              </button>
            </div>
            <code className="agent-code">ANGEL_MAIL_URL={origin} cli/install-worker.sh</code>
            <div className="agent-code-head">
              <strong>2. Paste this token when it asks</strong>
              <button className="link-btn" onClick={() => copy("token", fresh.token)}>
                {copied === "token" ? "Copied" : "Copy"}
              </button>
            </div>
            <code className="agent-code">{fresh.token}</code>
            <p className="muted" style={{ marginBottom: 0 }}>
              Shown once. It keeps the worker running at login and after a restart, and logs to _local/logs/worker.log in that clone. This page shows it online within a minute.
            </p>
          </div>
        </Card>
      )}
    </>
  );
}
