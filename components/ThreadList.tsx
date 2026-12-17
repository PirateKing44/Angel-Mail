"use client";
import { Fragment, useEffect, useRef, useState } from "react";
import type { ThreadSummary } from "@/lib/types.ts";
import { Checks } from "./ReadBadge.tsx";
import { dayHeading, listDate, participantsLine } from "./format.ts";
import { Icon } from "./icons.tsx";
import { returnedNote, sentAgo, waitingOnText, whenText } from "@/lib/remind.ts";
import { canUnsubscribe } from "@/lib/unsubparse.ts";
import { sendTimeText } from "@/lib/sendlater.ts";

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York";

// "Reminder WED, 8:00 AM if no reply" for a row's clock.
export function reminderTitle(r: NonNullable<ThreadSummary["reminder"]>): string {
  if (r.status === "returned") return `${r.auto ? "Auto reminder" : "Reminder"} returned`;
  return `${r.auto ? "Auto reminder" : "Reminder"} ${r.at === null ? "someday" : whenText(r.at, Date.now(), localZone())}${r.condition === "no_reply" ? " if no reply" : ""}`;
}

type Props = {
  threads: ThreadSummary[];
  status: Record<string, { opens: number; lastOpenAt: number | null; clicks?: number }>;
  cursor: number;
  loading: boolean;
  emptyText: string;
  onOpen: (i: number) => void;
  onHover: (i: number) => void;
  onDone: (i: number) => void;
  onUnsubscribe: (i: number) => void;
  onCommand: (i: number) => void;
  onRemind: (i: number) => void;
  onRefresh: () => void;
  remindersFolder?: boolean; // the Reminders folder shows when each one comes back instead of the date
  followUpFolder?: boolean; // Follow up: who hasn't answered, when it went out, Follow up / Remind / Done
  scheduledFolder?: boolean; // Scheduled (Send later): who it goes to and when, soonest first
  onFollowUp?: (i: number) => void;
  me?: Set<string>; // every address that is the owner (left out of "who hasn't answered")
};

// How far a finger has to pull down (list at the top) or across (a row) before letting go acts.
const PULL_TRIGGER = 64;
const SWIPE_TRIGGER = 96;

export function ThreadList({ threads, status, cursor, loading, emptyText, onOpen, onHover, onDone, onUnsubscribe, onCommand, onRemind, onRefresh, remindersFolder, followUpFolder, scheduledFolder, onFollowUp, me }: Props) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${cursor}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  // Pull to refresh (touch only): starts when the list is scrolled to the top.
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const pullFrom = useRef<number | null>(null);
  useEffect(() => {
    if (!loading) setRefreshing(false);
  }, [loading]);
  const pullHandlers = {
    onTouchStart: (e: React.TouchEvent) => {
      pullFrom.current = (list.current?.scrollTop ?? 0) <= 0 ? e.touches[0].clientY : null;
    },
    onTouchMove: (e: React.TouchEvent) => {
      if (pullFrom.current === null) return;
      const dy = e.touches[0].clientY - pullFrom.current;
      setPull(dy > 0 ? Math.min(110, dy * 0.55) : 0);
    },
    onTouchEnd: () => {
      if (pull >= PULL_TRIGGER) {
        setRefreshing(true);
        onRefresh();
      }
      pullFrom.current = null;
      setPull(0);
    },
  };
  const indicator = (
    <div className={`ptr${refreshing ? " on" : ""}`} style={{ height: refreshing ? 44 : pull }} aria-hidden={!refreshing && !pull}>
      <span className={`ptr-spin${refreshing || pull >= PULL_TRIGGER ? " ready" : ""}`} style={refreshing ? undefined : { transform: `rotate(${pull * 4}deg)` }} />
    </div>
  );

  if (!threads.length)
    return (
      <div className="list-empty" {...pullHandlers}>
        {indicator}
        {loading ? "Loading…" : emptyText}
      </div>
    );

  const now = new Date();
  return (
    <div className="list" ref={list} {...pullHandlers}>
      {indicator}
      {threads.map((t, i) => {
        const st = status[t.id];
        const heading = remindersFolder || scheduledFolder ? "" : dayHeading(t.date, now);
        const newDay = i === 0 ? heading : heading !== dayHeading(threads[i - 1].date, now) ? heading : "";
        const waiting = t.reminder?.status === "pending" ? t.reminder : null;
        const back = remindersFolder || followUpFolder ? null : returnedNote(t.reminder, t.lastFromMe, now.getTime(), localZone());
        // Follow up rows: the people it went to, and "Sent Oct 20 · 3 days ago" (when the email went out).
        const waitingOn = followUpFolder ? waitingOnText(t.reminder?.waitingOn?.length ? t.reminder.waitingOn : t.participants, me || new Set()) : "";
        const sentLine = followUpFolder ? sentAgo(t.reminder?.sentAt ?? t.reminder?.since ?? t.date, now.getTime(), localZone()) : "";
        return (
          <Fragment key={t.id + (t.draftId || "")}>
          {newDay && <div className="day-heading">{newDay}</div>}
          <SwipeRow canDone={t.inInbox} canUnsubscribe={canUnsubscribe(t)} onDone={() => onDone(i)} onUnsubscribe={() => onUnsubscribe(i)}>
          {(swipe) => (
          <div
            data-i={i}
            className={["row", i === cursor ? "active" : "", t.unread ? "unread" : ""].join(" ")}
            style={swipe}
            onClick={() => onOpen(i)}
            onMouseMove={() => i !== cursor && onHover(i)}
          >
            <span className="dot" aria-hidden />
            <span className="who">
              {/* Starred mark sits between the unread dot and the name; the slot keeps names aligned. */}
              <span className="row-star" aria-label={t.starred ? "Starred" : undefined}>
                {t.starred ? "★" : ""}
              </span>
              {t.agent && (
                <span className="agent-chip" title={`Written by ${t.agent.name}: in Agent drafts`}>
                  {t.agent.name}
                </span>
              )}
              {scheduledFolder ? <span>To {participantsLine(t.participants)}</span> : t.draftId ? <em className="draft-tag">Draft</em> : followUpFolder && waitingOn ? <span title="No reply yet">{waitingOn}</span> : participantsLine(t.participants)}
              {t.messageCount > 1 && <span className="count">{t.messageCount}</span>}
            </span>
            <span className="what">
              {t.label && <span className={`label-chip l-${t.label}`}>{t.label}</span>}
              {sentLine && (
                <span className="row-returned row-followup" title={t.reminder ? reminderTitle(t.reminder) : "No reply yet"}>
                  <Icon name="clock" size={12} />
                  {sentLine}
                </span>
              )}
              {t.scheduled && (
                <span className={t.scheduled.status === "failed" ? "row-scheduled failed" : "row-scheduled"} title={t.scheduled.status === "failed" ? `Didn't send${t.scheduled.error ? `: ${t.scheduled.error}` : ""}. Open it to send it or pick a new time.` : "Scheduled to send. Open it to change it."}>
                  <Icon name="clock" size={12} />
                  {t.scheduled.status === "failed" ? "Didn't send" : t.scheduled.status === "sending" ? "Sending now" : `Sends ${sendTimeText(t.scheduled.at, now.getTime(), localZone())}`}
                </span>
              )}
              {back && (
                <span className="row-returned" title={t.reminder ? reminderTitle(t.reminder) : undefined}>
                  <Icon name="clock" size={12} />
                  {back}
                </span>
              )}
              <span className="subj">{t.subject}</span>
              <span className="snip">{t.snippet}</span>
            </span>
            <span className="meta">
              {t.lastFromMe && st && (
                <span
                  className="row-read"
                  title={
                    st.opens || st.clicks
                      ? [st.opens ? `Opened ${st.opens} ${st.opens === 1 ? "time" : "times"}` : "", st.clicks ? `${st.clicks} link ${st.clicks === 1 ? "click" : "clicks"}` : ""].filter(Boolean).join(" · ")
                      : "Not opened yet"
                  }
                >
                  <Checks opened={st.opens > 0 || (st.clicks || 0) > 0} />
                </span>
              )}
              {waiting && !remindersFolder && (
                <span className="row-remind" title={reminderTitle(waiting)}>
                  <Icon name="clock" size={13} />
                </span>
              )}
              <span className="date" title={t.reminder ? reminderTitle(t.reminder) : undefined}>
                {remindersFolder && waiting ? whenText(waiting.at, Date.now(), localZone()) : scheduledFolder ? whenText(t.date, Date.now(), localZone()) : listDate(t.date)}
              </span>
              {/* On the highlighted row the date gives way to actions. */}
              <span className={followUpFolder ? "row-actions row-actions-followup" : "row-actions"}>
                {followUpFolder && (
                  <button
                    className="followup-btn"
                    title="Follow up: reply to everyone on it"
                    onClick={(e) => {
                      e.stopPropagation();
                      onFollowUp?.(i);
                    }}
                  >
                    <Icon name="reply" size={14} />
                    Follow up
                  </button>
                )}
                {(t.inInbox || followUpFolder) && (
                  <button
                    title={followUpFolder ? "Done: no follow-up needed (E)" : "Mark Done (E)"}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDone(i);
                    }}
                  >
                    <Icon name="check" />
                  </button>
                )}
                <button
                  title={followUpFolder ? "Remind me again (H)" : "Remind Me (H)"}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemind(i);
                  }}
                >
                  <Icon name="clock" />
                </button>
                <button
                  title="Command (⌘K)"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCommand(i);
                  }}
                >
                  <Icon name="bolt" />
                </button>
              </span>
            </span>
          </div>
          )}
          </SwipeRow>
          </Fragment>
        );
      })}
    </div>
  );
}

// A tap from the iPhone app's haptics (no-op in a browser).
function haptic() {
  (window as unknown as { webkit?: { messageHandlers?: { haptic?: { postMessage: (k: string) => void } } } }).webkit?.messageHandlers?.haptic?.postMessage("light");
}

// iPhone rows (chosen 2026-10-16; locked 2026-10-27): swipe right to unsubscribe from any
// sender's mail (canUnsubscribe), left to mark Done. Touch only; a mouse never starts a swipe.
// test/unsub.test.ts fails if either swipe goes.
function SwipeRow({
  canDone,
  canUnsubscribe,
  onDone,
  onUnsubscribe,
  children,
}: {
  canDone: boolean;
  canUnsubscribe: boolean;
  onDone: () => void;
  onUnsubscribe: () => void;
  children: (style: React.CSSProperties | undefined) => React.ReactNode;
}) {
  const [dx, setDx] = useState(0);
  const [leaving, setLeaving] = useState<0 | 1 | -1>(0);
  const start = useRef<{ x: number; y: number; horizontal: boolean | null } | null>(null);
  // A side with no action does not move.
  const clamp = (v: number) => (v > 0 ? (canUnsubscribe ? v : 0) : canDone ? v : 0);

  const onTouchStart = (e: React.TouchEvent) => {
    start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, horizontal: null };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const s = start.current;
    if (!s) return;
    const mx = e.touches[0].clientX - s.x;
    const my = e.touches[0].clientY - s.y;
    if (s.horizontal === null && Math.abs(mx) + Math.abs(my) > 8) s.horizontal = Math.abs(mx) > Math.abs(my) * 1.2;
    if (s.horizontal) {
      e.stopPropagation(); // not a pull to refresh
      const next = clamp(mx);
      if ((Math.abs(next) >= SWIPE_TRIGGER) !== (Math.abs(dx) >= SWIPE_TRIGGER)) haptic();
      setDx(next);
    }
  };
  const onTouchEnd = () => {
    const horizontal = start.current?.horizontal;
    start.current = null;
    if (!horizontal) return;
    if (Math.abs(dx) >= SWIPE_TRIGGER) {
      const dir = dx > 0 ? 1 : -1;
      setLeaving(dir);
      setTimeout(() => {
        (dir > 0 ? onUnsubscribe : onDone)();
        setLeaving(0);
        setDx(0);
      }, 170);
    } else setDx(0);
  };

  const offset = leaving ? `${leaving * 100}%` : `${dx}px`;
  const moving = dx !== 0 || leaving !== 0;
  const armed = Math.abs(dx) >= SWIPE_TRIGGER || leaving !== 0;
  const unsub = (leaving || Math.sign(dx)) > 0;
  return (
    <div className="swipe" onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={() => ((start.current = null), setDx(0))}>
      {moving && (
        <div className={`swipe-bg ${unsub ? "unsub" : "done"}${armed ? " armed" : ""}`} aria-hidden>
          <Icon name={unsub ? "unsubscribe" : "check"} size={20} />
          <span>{unsub ? "Unsubscribe" : "Done"}</span>
        </div>
      )}
      {children(moving ? { transform: `translateX(${offset})`, transition: start.current ? "none" : "transform 0.17s ease-out" } : undefined)}
    </div>
  );
}
