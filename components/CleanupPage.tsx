"use client";
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { Card, Row } from "./SettingsCard.tsx";
import { openDate } from "./format.ts";
import { deleteGroup, ForeverConfirm } from "./ForeverConfirm.tsx";
import { APP_NAME } from "@/lib/brand.ts";
import {
  CATEGORIES,
  CLEANUP_GROUPS,
  CONFIRM_WORD,
  RULE_DAYS,
  categoryWord,
  daysText,
  deletedText,
  formatBytes,
  plural,
  ruleText,
  shredWarning,
  type CleanupGroup,
  type CleanupGroupId,
  type CleanupScan,
  type RetentionRule,
  type RuleKind,
} from "@/lib/forever.ts";

// Settings → Free up space (roadmap CL.1, CL.2): what takes up room or shouldn't be kept, by group, each
// deleted forever after a confirmation; the retention rules that do it every day; and how Shred works.
// Everything here is the owner's: no agent can reach it.
export function CleanupPage({ account, say }: { account: string; say: (text: string) => void }) {
  return (
    <>
      <FreeUpSpace account={account} say={say} />
      <RetentionRules account={account} say={say} />
      <Card title="Shred">
        <Row
          title="Shred one conversation"
          note={`Open it and press ⌘⌫, or Shred under it. It skips Trash and is deleted from Gmail at once, with every email and file in it, after a few seconds in which Z takes it back. ${APP_NAME} forgets it too: its reminders, read receipts and anything an agent was shown of it.`}
        />
        <Row title="Who can delete forever" note={`Only you, signed in, after you confirm. Agents, workers and anything connected over MCP can't delete forever, and can't make a rule that does. Starred mail is never touched by a group or a rule.`} />
      </Card>
    </>
  );
}

type GroupState = { scan?: CleanupScan; loading?: boolean; error?: string; open?: boolean; picked: Set<string>; working?: number | null };

function FreeUpSpace({ account, say }: { account: string; say: (text: string) => void }) {
  const [groups, setGroups] = useState<Record<string, GroupState>>({});
  const [ask, setAsk] = useState<{ group: CleanupGroup; ids?: string[] } | null>(null);
  const set = (id: string, patch: Partial<GroupState>) => setGroups((g) => ({ ...g, [id]: { ...(g[id] || { picked: new Set<string>() }), ...patch } }));

  const load = async (id: CleanupGroupId, max = 20) => {
    set(id, { loading: true, error: "" });
    try {
      const scan = await api<CleanupScan>(`/api/cleanup?group=${id}&max=${max}`);
      set(id, { scan, loading: false, picked: new Set() });
    } catch (e) {
      set(id, { loading: false, error: (e as Error).message });
    }
  };
  // One group after another: each look costs Gmail requests, so they don't all go at once.
  useEffect(() => {
    setGroups({});
    let stop = false;
    (async () => {
      for (const g of CLEANUP_GROUPS) {
        if (stop) return;
        await load(g.id);
      }
    })();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

  const run = async (group: CleanupGroup, ids?: string[]) => {
    setAsk(null);
    set(group.id, { working: 0 });
    try {
      if (ids) {
        const r = await api<{ deleted: string[] }>("/api/forever", { method: "POST", json: { ids, how: "delete", confirm: true } });
        say(deletedText("delete", r.deleted.length));
      } else {
        const n = await deleteGroup(group.id, (n) => set(group.id, { working: n }));
        say(n ? deletedText(group.empty ? "empty" : "cleanup", n) : "Nothing was left to delete.");
      }
    } catch (e) {
      say((e as Error).message);
    }
    set(group.id, { working: null });
    await load(group.id);
  };

  return (
    <Card title="Free up space">
      <p className="settings-card-intro muted">
        Mail in Trash still counts against your Google storage for 30 days. These are deleted from Gmail for good, at once. Sizes are Gmail&apos;s estimates.
      </p>
      {CLEANUP_GROUPS.map((g) => {
        const st = groups[g.id] || { picked: new Set<string>() };
        const scan = st.scan;
        const all = scan && scan.rows.length === scan.count && !scan.more;
        const found = scan ? (scan.count ? `${scan.more ? "About " : ""}${plural(scan.count, "conversation")}${scan.rows.length ? ` · ${formatBytes(scan.bytes)}${all ? "" : ` in the ${scan.rows.length} shown`}` : ""}` : "Nothing here") : "";
        const status = st.working !== undefined && st.working !== null ? `Deleting… ${st.working ? plural(st.working, "email") : ""}` : st.loading ? "Looking…" : st.error ? st.error : found;
        return (
          <div key={g.id} className="cleanup-group">
            <Row
              title={g.title}
              note={
                <>
                  {g.note}
                  <br />
                  <span className={st.error ? "danger" : "cleanup-found"}>{status}</span>
                </>
              }
            >
              {!!scan?.rows.length && (
                <button className="btn" onClick={() => set(g.id, { open: !st.open })}>
                  {st.open ? "Hide" : "Review"}
                </button>
              )}
              <button className="btn danger" disabled={!scan?.count || st.working != null} onClick={() => setAsk({ group: g })}>
                {g.empty ? `Empty ${g.title}…` : "Delete all…"}
              </button>
            </Row>
            {st.open && scan && (
              <div className="cleanup-rows">
                {scan.rows.map((r) => (
                  <label key={r.id} className="cleanup-row">
                    <input
                      type="checkbox"
                      checked={st.picked.has(r.id)}
                      onChange={() => {
                        const picked = new Set(st.picked);
                        if (picked.has(r.id)) picked.delete(r.id);
                        else picked.add(r.id);
                        set(g.id, { picked });
                      }}
                    />
                    <span className="cleanup-from">{r.from.replace(/<.*>/, "").trim() || r.from}</span>
                    <span className="cleanup-subject">
                      {r.subject}
                      {r.messages > 1 && <span className="muted"> · {r.messages}</span>}
                    </span>
                    <span className="muted cleanup-date">{new Date(r.date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span>
                    <span className="cleanup-size">{formatBytes(r.bytes)}</span>
                  </label>
                ))}
                <div className="cleanup-actions">
                  <button className="btn" onClick={() => set(g.id, { picked: st.picked.size === scan.rows.length ? new Set() : new Set(scan.rows.map((r) => r.id)) })}>
                    {st.picked.size === scan.rows.length ? "Pick none" : "Pick all shown"}
                  </button>
                  {scan.more && scan.rows.length < 50 && (
                    <button className="btn" onClick={() => load(g.id, 50)}>
                      Show more
                    </button>
                  )}
                  <span className="spacer" />
                  <button className="btn danger" disabled={!st.picked.size || st.working != null} onClick={() => setAsk({ group: g, ids: [...st.picked] })}>
                    Delete {st.picked.size || ""} forever
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      {ask &&
        (ask.ids ? (
          <ForeverConfirm {...shredWarning(ask.ids.length, true)} onDone={(ok) => (ok ? void run(ask.group, ask.ids) : setAsk(null))} />
        ) : (
          <ForeverConfirm
            title={ask.group.empty ? `Empty ${ask.group.title} now?` : `Delete all ${ask.group.title.toLowerCase()} forever?`}
            body={`Everything this finds${ask.group.empty ? "" : " (not only the ones shown)"} is deleted from Gmail for good, right away. Nobody can bring it back.`}
            button={ask.group.empty ? `Empty ${ask.group.title}` : "Delete all forever"}
            typed
            onDone={(ok) => (ok ? void run(ask.group) : setAsk(null))}
          />
        ))}
    </Card>
  );
}

const KIND_WORDS: Record<RuleKind, string> = { sender: "Mail from a sender", label: "Mail with one of your labels", category: "A Gmail category", codes: "Sign-in and verification codes" };

function RetentionRules({ account, say }: { account: string; say: (text: string) => void }) {
  const [rules, setRules] = useState<RetentionRule[] | null>(null);
  const [labels, setLabels] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [kind, setKind] = useState<RuleKind>("sender");
  const [value, setValue] = useState("");
  const [days, setDays] = useState<number>(90);
  const [preview, setPreview] = useState<{ key: string; scan: CleanupScan } | null>(null);
  const [busy, setBusy] = useState("");
  const [ask, setAsk] = useState<{ rule: RetentionRule; what: "run" | "remove" } | null>(null);

  const load = () =>
    api<{ rules: RetentionRule[]; labels?: string[] }>("/api/retention")
      .then((r) => (setRules(r.rules), setLabels(r.labels || [])))
      .catch((e) => setError((e as Error).message));
  useEffect(() => {
    setRules(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

  const draft = { kind, value: kind === "codes" ? "" : value, days };
  const key = JSON.stringify(draft);
  const post = <T,>(json: object) => api<T>("/api/retention", { method: "POST", json });

  const look = async () => {
    setBusy("preview");
    setError("");
    try {
      setPreview({ key, scan: await post<CleanupScan>({ action: "preview", rule: draft }) });
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };
  const save = async () => {
    setBusy("save");
    setError("");
    try {
      await post({ action: "save", rule: draft });
      setValue("");
      setPreview(null);
      say("Rule saved. It first runs in about 20 hours.");
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };
  const act = async (rule: RetentionRule, what: "switch" | "run" | "remove") => {
    setAsk(null);
    setBusy(rule.id);
    setError("");
    try {
      if (what === "switch") await post({ action: "switch", id: rule.id, on: !rule.enabled });
      if (what === "remove") (await post({ action: "remove", id: rule.id }), say("Rule removed"));
      if (what === "run") {
        const r = await post<{ deleted: number; more: boolean }>({ action: "run", id: rule.id, confirm: CONFIRM_WORD });
        say(r.deleted ? `${deletedText("rule", r.deleted)}${r.more ? " The rest goes over the next days." : ""}` : "Nothing old enough yet.");
      }
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };

  return (
    <Card title="Retention rules" aside={error && <span className="danger">{error}</span>}>
      <p className="settings-card-intro muted">
        Delete mail forever once it&apos;s old: newsletters after a few months, codes after a day. Rules run every day, up to 2,000 emails each, and never touch starred mail or mail you sent. A
        new or changed rule first runs about 20 hours after you save it.
      </p>
      {rules === null && !error && <Row title="Loading…" />}
      {rules?.map((r) => (
        <Row
          key={r.id}
          title={ruleText(r)}
          note={
            <>
              {!r.enabled
                ? "Off"
                : r.lastRunAt
                  ? `Last ran ${openDate(r.lastRunAt)}: deleted ${plural(r.lastDeleted, "email")}${r.totalDeleted > r.lastDeleted ? ` (${r.totalDeleted.toLocaleString("en-US")} in all)` : ""}`
                  : `First runs after ${openDate(r.nextRunAt)}`}
              {r.lastError && (
                <>
                  <br />
                  <span className="danger">{r.lastError}</span>
                </>
              )}
            </>
          }
        >
          <input type="checkbox" className="switch" checked={r.enabled} disabled={busy === r.id} onChange={() => act(r, "switch")} aria-label={`${ruleText(r)}: on`} />
          <button className="btn" disabled={!r.enabled || busy === r.id} onClick={() => setAsk({ rule: r, what: "run" })}>
            Run now…
          </button>
          <button className="btn ghost" disabled={busy === r.id} onClick={() => setAsk({ rule: r, what: "remove" })}>
            Remove
          </button>
        </Row>
      ))}
      <div className="cleanup-rule-new">
        <div className="settings-row-title">New rule</div>
        <div className="settings-row-note">{preview && preview.key === key ? previewText(preview.scan) : "Look first: Preview shows what it would delete today."}</div>
        <div className="cleanup-rule-form">
          <select value={kind} onChange={(e) => (setKind(e.target.value as RuleKind), setValue(""))} aria-label="What the rule looks for">
            {(Object.keys(KIND_WORDS) as RuleKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_WORDS[k]}
              </option>
            ))}
          </select>
          {kind === "sender" && <input value={value} placeholder="news@shop.example or shop.example" onChange={(e) => setValue(e.target.value)} aria-label="Sender" />}
          {kind === "label" &&
            (labels.length ? (
              <select value={value} onChange={(e) => setValue(e.target.value)} aria-label="Label">
                <option value="">Pick a label</option>
                {labels.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            ) : (
              <input value={value} placeholder="Label name" onChange={(e) => setValue(e.target.value)} aria-label="Label" />
            ))}
          {kind === "category" && (
            <select value={value} onChange={(e) => setValue(e.target.value)} aria-label="Category">
              <option value="">Pick a category</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {categoryWord(c)}
                </option>
              ))}
            </select>
          )}
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="How old">
            {RULE_DAYS.map((d) => (
              <option key={d} value={d}>
                after {daysText(d)}
              </option>
            ))}
          </select>
          <button className="btn" disabled={!!busy || (kind !== "codes" && !value.trim())} onClick={look}>
            {busy === "preview" ? "Looking…" : "Preview"}
          </button>
          <button className="btn primary" disabled={!!busy || preview?.key !== key} onClick={save}>
            Save rule
          </button>
        </div>
      </div>
      {ask?.what === "run" && (
        <ForeverConfirm
          title="Run this rule now?"
          body={`${ruleText(ask.rule)}: everything it finds is deleted from Gmail for good, right away (up to 2,000 emails; the rest over the next days).`}
          button="Run now"
          typed
          onDone={(ok) => (ok ? void act(ask.rule, "run") : setAsk(null))}
        />
      )}
      {ask?.what === "remove" && (
        <ForeverConfirm title="Remove this rule?" body={`${ruleText(ask.rule)}. Mail it already deleted stays deleted; nothing else is touched.`} button="Remove rule" onDone={(ok) => (ok ? void act(ask.rule, "remove") : setAsk(null))} />
      )}
    </Card>
  );
}

function previewText(scan: CleanupScan): string {
  if (!scan.count) return "It finds nothing today. It will delete matching mail once it is old enough.";
  const some = scan.rows
    .slice(0, 3)
    .map((r) => `“${r.subject}”`)
    .join(", ");
  return `Today it would delete ${scan.more ? "about " : ""}${plural(scan.count, "conversation")}${some ? `, such as ${some}` : ""}.`;
}
