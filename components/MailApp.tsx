"use client";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { FOLDERS, type Attachment, type Folder, type OutgoingFile, type Person, type ReadStatus, type ReminderInfo, type Snippet, type Thread, type ThreadAction, type ThreadSummary } from "@/lib/types.ts";
import { isLinkCode } from "@/lib/linkcode.ts";
import { DEFAULT_REMINDER_SETTINGS, whenText, type RemindCondition, type ReminderSettings as RemindSettings } from "@/lib/remind.ts";
import type { ThreadData } from "@/lib/thread-data.ts";
import { api, getThreadData, setAccount } from "./api.ts";
import { GO_KEYS, KEYMAP, keyName, onSpam, type CommandId } from "./commands.ts";
import { Composer, type ComposeState, type ReviewTag, type ScheduledInfo, type SentInfo } from "./Composer.tsx";
import { sendTimeText } from "@/lib/sendlater.ts";
import Busy, { track } from "./Busy.tsx";
import { AgentDrafts, AgentPreview, SendBackBox } from "./AgentDrafts.tsx";
import { AgentProposals, focusOrder, ProposalPreview } from "./AgentProposals.tsx";
import { AutoTriageSettings } from "./AutoTriageSettings.tsx";
import type { RunResult, TriageSettings } from "@/lib/autotriage.ts";
import type { ItemEdit, Proposal } from "@/lib/propose.ts";
import type { QueueItem } from "@/lib/queue.ts";
import { ThreadList } from "./ThreadList.tsx";
import { ThreadView } from "./ThreadView.tsx";
import { CommandPalette } from "./CommandPalette.tsx";
import { ShortcutSheet } from "./ShortcutSheet.tsx";
import { SnippetsPage } from "./SnippetsPage.tsx";
import { LearningPage } from "./LearningPage.tsx";
import { AgentAccess } from "./AgentAccess.tsx";
import { SchedulePanel } from "./SchedulePanel.tsx";
import { SignatureEditor } from "./SignatureEditor.tsx";
import { UnsubscribePanel } from "./UnsubscribePanel.tsx";
import { ContactPanel, SearchTips } from "./ContactPanel.tsx";
import { Icon } from "./icons.tsx";
import { RemindPanel } from "./RemindPanel.tsx";
import { ReminderSettings } from "./ReminderSettings.tsx";
import { SettingsModal, type SettingsTab } from "./SettingsModal.tsx";
import { SidebarFoot } from "./SidebarFoot.tsx";
import { StarBox, StarPrompt } from "./StarPrompt.tsx";
import { answered, counted, dueToAsk, NEW_STAR_STATE, readStarState, starGiven, starsText, type StarState } from "@/lib/starprompt.ts";
import { name } from "./format.ts";
import { AttachmentPreview, download, downloadZip, openAttachment, type PreviewState } from "./Attachments.tsx";
import { FilesSection, FilesSheet } from "./ThreadFiles.tsx";
import { filesByDay } from "@/lib/threadfiles.ts";
import { APP_NAME } from "@/lib/brand.ts";
import { DemoBanner, type PublicDemoInfo } from "./DemoBanner.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import type { Notice } from "@/lib/edition.ts";
import { SIGN_UP_PAGE, signUpHref } from "@/lib/signuplink.ts";
import { PanelResizer } from "./PanelResizer.tsx";
import { PANEL_DEFAULT, savedPanel } from "@/lib/panelwidth.ts";
import { MAILTO_PARAM, bodyHtml, mailtoFromParam, parseMailto } from "@/lib/mailto.ts";
import { DEFAULT_UNDO_SEND, holdSend, type HeldSend } from "@/lib/undosend.ts";
import type { MailSettings } from "@/lib/inboxrules.ts";
import { SHRED_HOLD_MS, deletedText, shredWarning } from "@/lib/forever.ts";
import { EmptyFolderBar, ForeverConfirm } from "./ForeverConfirm.tsx";
import { SearchScopeBar } from "./SearchScopeBar.tsx";
import { scopeChoices, scopeOf, searchHint, searchParams, searchTitle, type SearchScope } from "@/lib/searchscope.ts";
import { rememberSearch } from "@/lib/searchhistory.ts";

type Account = { email: string; name: string; primary: boolean };
type Session = { signedIn: boolean; demo: boolean; setup?: boolean; access?: { ok: boolean; message?: string; next?: string }; signUp?: { inviteOnly: boolean; guide?: boolean }; me?: Person; accounts?: Account[]; publicDemo?: PublicDemoInfo; notice?: Notice };
type View = "list" | "thread" | "snippets" | "agent" | "proposals" | "learning";
type DraftData = { to: Person[]; cc: Person[]; bcc?: Person[]; subject: string; html: string; threadId: string; inReplyTo: string; references: string; attachments?: OutgoingFile[] };
type ListStatus = Record<string, { opens: number; lastOpenAt: number | null; clicks?: number }>;

const GO_FOLDER: Partial<Record<CommandId, Folder>> = {
  drafts: "drafts",
  goInbox: "inbox",
  goImportant: "important",
  goStarred: "starred",
  goDrafts: "drafts",
  goSent: "sent",
  goDone: "done",
  goReminders: "reminders",
  goScheduled: "scheduled",
  goFollowUp: "followup",
  goUnsubscribed: "unsubscribed",
  goSpam: "spam",
  goTrash: "trash",
  goAll: "all",
};

function isTyping(el: EventTarget | null): boolean {
  const t = el as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
}

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function MailApp() {
  const [session, setSession] = useState<Session | null>(null);
  const [account, setAccountState] = useState("");
  const [view, setView] = useState<View>("proposals");
  const [folder, setFolder] = useState<Folder>("inbox");
  const [search, setSearch] = useState("");
  const [searchDraft, setSearchDraft] = useState<string | null>(null);
  // Where a search looks (UI.18, lib/searchscope.ts): it starts in the open folder (`searchStart`);
  // `draftScope` is the chip picked while typing, `searchIn` the one the results on screen came from.
  const [searchStart, setSearchStart] = useState<SearchScope>("inbox");
  const [draftScope, setDraftScope] = useState<SearchScope>("inbox");
  const [searchIn, setSearchIn] = useState<SearchScope>("all");
  const searchInRef = useRef<SearchScope>("all");
  searchInRef.current = searchIn;
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  // Follow up folder: how many are waiting (comes with the Inbox), and the conversation whose
  // reply opens as soon as it loads (the row's Follow up button).
  const [followUps, setFollowUps] = useState(0);
  // Send later (UI.14): how many emails wait in Scheduled (sent with the Inbox list, no extra request).
  const [scheduledCount, setScheduledCount] = useState(0);
  const replyOnOpen = useRef<string | null>(null);
  const [replyNow, setReplyNow] = useState(0);
  const [listStatus, setListStatus] = useState<ListStatus>({});
  const [cursor, setCursor] = useState(0);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [messageContact, setMessageContact] = useState<Person | null>(null);
  const [threadStatus, setThreadStatus] = useState<Record<string, ReadStatus>>({});
  const [compose, setCompose] = useState<ComposeState | null>(null);
  // Bumped when one composer is replaced by another (a bubble's "New email"), so it starts fresh.
  const [composeKey, setComposeKey] = useState(0);
  const [palette, setPalette] = useState(false);
  const [sheet, setSheet] = useState(false);
  // The folder panel: docked beside the list on a computer and left open (remembered); on a phone it
  // slides over the list and closes after each pick.
  const [menu, setMenu] = useState(false);
  const phone = () => typeof window !== "undefined" && window.matchMedia("(max-width: 760px)").matches;
  useEffect(() => {
    let saved = "1";
    try {
      saved = localStorage.getItem("sm_folders") ?? "1";
    } catch {}
    setMenu(!phone() && saved === "1");
  }, []);
  const toggleMenu = () =>
    setMenu((open) => {
      if (!phone())
        try {
          localStorage.setItem("sm_folders", open ? "0" : "1");
        } catch {}
      return !open;
    });
  const closeOverlay = () => {
    if (phone()) setMenu(false);
  };
  // The Inbox and More dropdowns in the folder panel, closed until opened (remembered on this device).
  const [navGroups, setNavGroups] = useState({ inbox: false, more: false });
  useEffect(() => {
    try {
      const g = JSON.parse(localStorage.getItem("sm_nav_groups") || "{}");
      setNavGroups({ inbox: g.inbox === true, more: g.more === true });
    } catch {}
  }, []);
  const toggleNavGroup = (g: "inbox" | "more") =>
    setNavGroups((cur) => {
      const next = { ...cur, [g]: !cur[g] };
      try {
        localStorage.setItem("sm_nav_groups", JSON.stringify(next));
      } catch {}
      return next;
    });
  // The right panel's width: dragged from its left edge, remembered on this device.
  const [panelWidth, setPanelWidth] = useState(PANEL_DEFAULT);
  useEffect(() => {
    try {
      setPanelWidth(savedPanel(localStorage.getItem("sm_panel_width")));
    } catch {}
  }, []);
  const savePanelWidth = (w: number) => {
    try {
      localStorage.setItem("sm_panel_width", String(w));
    } catch {}
  };
  const [agentPanel, setAgentPanel] = useState(false);
  const [signaturePanel, setSignaturePanel] = useState(false);
  // Settings (⌘,): the section it opens on, or null when closed; sigRev reloads its signature after an edit.
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [sigRev, setSigRev] = useState(0);
  const closeSettings = useCallback(() => setSettingsTab(null), []);
  const [scheduling, setScheduling] = useState(false);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [filesOpen, setFilesOpen] = useState(false); // the "All files" window (ThreadFiles.tsx)
  // Reminders: settings (one set per owner), the open conversation's reminder, and the H panel.
  const [remindSettings, setRemindSettings] = useState<RemindSettings>(DEFAULT_REMINDER_SETTINGS);
  const [threadReminder, setThreadReminder] = useState<ReminderInfo | null>(null);
  const [remindFor, setRemindFor] = useState<ThreadSummary | null>(null);
  const [remindSettingsPanel, setRemindSettingsPanel] = useState(false);
  // The agent review queue (Agent drafts, G then Q): items, the highlighted one, and Send back's box.
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [queueCursor, setQueueCursor] = useState(0);
  const [queueLoading, setQueueLoading] = useState(true);
  const [sendBackFor, setSendBackFor] = useState<QueueItem | null>(null);
  const [openReview, setOpenReview] = useState<string | null>(null);
  // Agent proposals (G then P): batches of inbox work; one badge counts them with the drafts.
  const [proposals, setProposals] = useState<Proposal[]>([]);
  // Kept in a ref too, so keys pressed faster than a render (J then X) act on the latest highlight.
  const [propFocus, setPropFocusState] = useState<string | null>(null);
  const propFocusRef = useRef<string | null>(null);
  const setPropFocus = (id: string | null) => {
    propFocusRef.current = id;
    setPropFocusState(id);
  };
  // Waiting | History (decided batches, last 30 days), the reply box R points at, Auto triage settings.
  const [propTab, setPropTab] = useState<"waiting" | "history">("waiting");
  const [propHistory, setPropHistory] = useState<Proposal[] | null>(null);
  const [replyFocus, setReplyFocus] = useState<string | null>(null);
  const [triagePanel, setTriagePanel] = useState(false);
  const [historyCounts, setHistoryCounts] = useState<Record<string, number>>({});
  // Agent proposals shows the inbox the owner is in: its batches, its badge, its History.
  const inboxProposals = proposals.filter((p) => !account || p.account === account);
  // The badge counts from the small counts request (`/api/pending?counts=1`), or from the lists
  // themselves once Agent drafts or Agent proposals has loaded them (`fullQueue`).
  const [counts, setCounts] = useState<{ drafts: number; proposals: Record<string, number> }>({ drafts: 0, proposals: {} });
  const [fullQueue, setFullQueue] = useState(false);
  const openProposals = fullQueue
    ? inboxProposals.filter((p) => p.status === "open").length
    : account
      ? counts.proposals[account] || 0
      : Object.values(counts.proposals).reduce((a, b) => a + b, 0);
  const waiting = (fullQueue ? queue.filter((i) => i.status === "waiting").length : counts.drafts) + openProposals;
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  const [newSnippet, setNewSnippet] = useState(0);
  // `hold`: the undo-send wait in ms, drawn as a bar running down under the toast.
  const [toast, setToast] = useState<{ text: string; undo?: boolean; hold?: number; key?: number; action?: { label: string; run: () => void } } | null>(null);
  const undo = useRef<null | (() => Promise<void>)>(null);
  const goAt = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Shred / Delete forever (lib/forever.ts): the conversation waiting for its confirmation, and the one
  // waiting out its few seconds of Undo before it goes to Gmail.
  const [shredAsk, setShredAsk] = useState<ThreadSummary | null>(null);
  const heldShred = useRef<HeldSend | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  // Search text can reveal personal information. Old versions saved it in a browser-wide key, so
  // discard that legacy data and keep new suggestions in this mounted app only.
  useEffect(() => {
    try {
      localStorage.removeItem("sm_searches");
    } catch {}
  }, []);
  useEffect(() => {
    const clearQueries = () => {
      setRecentSearches([]);
      setSearchDraft(null);
      setSearch("");
    };
    const onSignOut = (event: StorageEvent) => {
      if (event.key === "sm_signed_out") clearQueries();
    };
    const onRestore = (event: PageTransitionEvent) => {
      if (event.persisted) clearQueries();
    };
    window.addEventListener("storage", onSignOut);
    window.addEventListener("pageshow", onRestore);
    return () => {
      window.removeEventListener("storage", onSignOut);
      window.removeEventListener("pageshow", onRestore);
    };
  }, []);
  // In the Mac app with Claude Code: draft what was tapped on the iPhone or in a browser (Draft for me).
  // A file dropped on the window while nothing is being written must not replace the app with the
  // file (browsers and the Mac app would open it); the composer attaches drops while it's open.
  useEffect(() => {
    const stop = (e: DragEvent) => {
      if (Array.from(e.dataTransfer?.types || []).includes("Files")) e.preventDefault();
    };
    window.addEventListener("dragover", stop);
    window.addEventListener("drop", stop);
    return () => {
      window.removeEventListener("dragover", stop);
      window.removeEventListener("drop", stop);
    };
  }, []);
  // The Mac app (Electron) and the iPhone app (SterlingMailApp in its user agent) both sign in through
  // the system browser and get the result back through sterlingmail://.
  const [desktopApp, setDesktopApp] = useState(false);
  const [macApp, setMacApp] = useState(false);
  const [authError, setAuthError] = useState("");
  useEffect(() => {
    setMacApp(navigator.userAgent.includes("Electron"));
    setDesktopApp(/Electron|SterlingMailApp|AngelMailApp/.test(navigator.userAgent));
    const params = new URLSearchParams(location.search);
    const err = params.get("auth_error");
    if (err) {
      setAuthError(err);
      params.delete("auth_error");
      const qs = params.toString();
      history.replaceState(null, "", qs ? `/?${qs}` : "/");
    }
  }, []);
  // Sync waiting Agent drafts + proposals count to the macOS Dock icon badge.
  useEffect(() => {
    const bridge = (window as unknown as { sterlingDesktop?: { setBadge?: (n: number) => void } }).sterlingDesktop;
    bridge?.setBadge?.(session?.signedIn ? waiting : 0);
  }, [session?.signedIn, waiting]);
  // macOS menu bar: Angel Mail → Settings…
  useEffect(() => {
    const onSettings = () => session?.signedIn && setSettingsTab("account");
    window.addEventListener("sm-open-settings", onSettings);
    return () => window.removeEventListener("sm-open-settings", onSettings);
  }, [session?.signedIn]);

  // On a phone the keyboard covers the bottom of the screen; the full-screen composer sizes itself to
  // what is left (--vvh) so its header and Send stay in view.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const set = () => {
      document.documentElement.style.setProperty("--vvh", `${vv.height}px`);
      document.documentElement.style.setProperty("--vvtop", `${vv.offsetTop}px`);
      // iOS nudges the page up to show a field over the keyboard; put it back once the keyboard is gone.
      if (vv.height >= window.innerHeight - 1 && window.scrollY) window.scrollTo(0, 0);
    };
    set();
    vv.addEventListener("resize", set);
    vv.addEventListener("scroll", set);
    return () => (vv.removeEventListener("resize", set), vv.removeEventListener("scroll", set));
  }, []);

  const say = useCallback((text: string, withUndo = false, hold?: number) => {
    setToast({ text, undo: withUndo, hold, key: Date.now() });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), hold ? hold + 400 : withUndo ? 6000 : 3500);
  }, []);

  // Asking for a GitHub star (lib/starprompt.ts): the repository while it is public, and whether the card
  // is up. What you get done is counted in this browser.
  const [starRepo, setStarRepo] = useState<{ url: string; stars: number } | null>(null);
  const [starAsk, setStarAsk] = useState(false);
  const [starred, setStarred] = useState(true); // until this browser's state is read: no box flashing up
  useEffect(() => {
    if (!session?.signedIn) return;
    api<{ repo: string | null; url?: string; stars?: number }>("/api/star")
      .then((r) => setStarRepo(r.repo && r.url ? { url: r.url, stars: r.stars || 0 } : null))
      .catch(() => undefined);
  }, [session?.signedIn]);
  const starState = (): StarState => {
    try {
      return readStarState(localStorage.getItem("sm_star"));
    } catch {
      return NEW_STAR_STATE;
    }
  };
  const saveStar = (st: StarState) => {
    try {
      localStorage.setItem("sm_star", JSON.stringify(st));
    } catch {}
  };
  // One more thing done (sent, marked done, moved): the fifth brings up the card.
  const countDone = () => {
    const st = counted(starState());
    saveStar(st);
    if (starRepo && dueToAsk(st)) setStarAsk(true);
  };
  useEffect(() => setStarred(starState().starred), []);
  const answerStar = (answer: "star" | "later") => {
    saveStar(answered(starState(), answer));
    setStarAsk(false);
    if (answer === "star") (setStarred(true), say("Thank you!"));
  };
  // A star from the panel box or the menu: the box goes and the card never asks.
  const starNow = () => {
    saveStar(starGiven(starState()));
    setStarAsk(false);
    setStarred(true);
    say("Thank you!");
  };
  const starBox = (className?: string) =>
    starRepo && !starred ? <StarBox url={starRepo.url} stars={starRepo.stars} onStar={starNow} className={className} /> : null;

  // The Mac app reports its downloads (desktop/main.mjs, will-download) so they get a toast here.
  useEffect(() => {
    const onDl = (e: Event) => {
      const d = (e as CustomEvent<{ state: string; name: string }>).detail;
      if (d?.state === "started") say(`Downloading ${d.name}…`);
      else if (d?.state === "completed") say(`Saved ${d.name} to Downloads`);
      else if (d?.state) say(`Couldn't download ${d.name}`);
    };
    window.addEventListener("sm-download", onDl);
    return () => window.removeEventListener("sm-download", onDl);
  }, [say]);
  useEffect(() => (setPreview(null), setFilesOpen(false)), [thread?.id]);

  // An email link (UI.12): /?mailto=<link> from a browser that hands email links here, or the Mac
  // app's sm-mailto when it is the default email app. It only fills a new composer.
  const startMailto = useRef<string | null>(null);
  const openMailto = useCallback((link: string) => {
    const d = parseMailto(link);
    if (!d) return;
    setComposeKey((k) => k + 1);
    setCompose({ mode: "new", to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, html: bodyHtml(d.body) });
  }, []);
  useEffect(() => {
    const onMailto = (e: Event) => {
      const link = (e as CustomEvent<string>).detail;
      if (typeof link !== "string") return;
      if (session?.signedIn) openMailto(link);
      else startMailto.current = link;
    };
    window.addEventListener("sm-mailto", onMailto);
    return () => window.removeEventListener("sm-mailto", onMailto);
  }, [session?.signedIn, openMailto]);
  useEffect(() => {
    if (!session?.signedIn || !startMailto.current) return;
    const link = startMailto.current;
    startMailto.current = null;
    openMailto(link);
  }, [session?.signedIn, openMailto]);

  // ---------- loading ----------

  // The iPhone app opens its settings screens here as /?panel=snippets|signature|reminders|agent|ai|settings|unsubscribed;
  // Zoom's page comes back to /?panel=calendar.
  const startPanel = useRef<string | null>(null);
  useEffect(() => {
    if (!session?.signedIn || !startPanel.current) return;
    const panel = startPanel.current;
    startPanel.current = null;
    if (panel === "snippets") run("goSnippets");
    else if (panel === "signature") setSignaturePanel(true);
    else if (panel === "reminders") setRemindSettingsPanel(true);
    else if (panel === "agent") setAgentPanel(true);
    else if (panel === "ai") setSettingsTab("ai");
    else if (panel === "settings") setSettingsTab("account");
    else if (panel === "unsubscribed") goFolder("unsubscribed");
    else if (panel === "cleanup") setSettingsTab("cleanup");
    else if (panel === "calendar") setSettingsTab("calendar");
    else if (panel === "triage") setSettingsTab("triage");
    // An edition's own Settings section (lib/edition.ts), e.g. ?panel=ed:plan.
    else if (panel?.startsWith("ed:")) setSettingsTab(panel as SettingsTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.signedIn]);

  useEffect(() => {
    // Back from adding an inbox in the system browser (the Mac app loads /?account=<code>): this
    // session links it (lib/linkconfirm.ts, SEC.2), then the inbox list includes it.
    const code = new URLSearchParams(location.search).get("account");
    const added: Promise<string> = isLinkCode(code)
      ? api<{ account: string }>("/api/auth/link-confirm", { method: "POST", json: { code } })
          .then((r) => r.account)
          .catch((e) => (say(e instanceof Error ? e.message : "Couldn't add the inbox. Add it again."), ""))
      : Promise.resolve("");
    added
      .then((linked) => api<Session>("/api/me").then((s) => ({ s, linked })))
      .then(({ s, linked }) => {
        // A server nobody can sign in to yet: finish setting it up first (app/setup).
        if (s.setup) return void location.replace("/setup");
        const params = new URLSearchParams(location.search);
        const checkout = params.get("checkout");
        const card = params.get("card");
        // Signed in, but not allowed to use the app yet (the cloud: subscribe first, on /welcome).
        // Preserve ?checkout=done so /welcome knows to wait for the Stripe webhook to settle.
        if (s.access && !s.access.ok) {
          const next = s.access.next || "/welcome";
          const target = checkout === "done" && !next.includes("checkout=") ? `${next}${next.includes("?") ? "&" : "?"}checkout=done` : next;
          return void location.replace(target);
        }
        // Pick the inbox: one just added (?account=), else the last one used, else the primary.
        const emails = (s.accounts || []).map((a) => a.email);
        const fromUrl = linked || (isLinkCode(params.get("account")) ? "" : params.get("account") || "");
        startPanel.current = params.get("panel");
        const mailto = mailtoFromParam(params.get(MAILTO_PARAM));
        if (mailto) startMailto.current = mailto;
        let saved = "";
        try {
          saved = localStorage.getItem("sm_account") || "";
        } catch {}
        const pick = [fromUrl, saved].find((e) => e && emails.includes(e)) || emails[0] || s.me?.email || "";
        // Links agents hand out: /?review=<id> opens that draft, /?view=agent the queue.
        const review = params.get("review");
        if (review || params.get("view") === "agent") {
          setView("agent");
          if (review) setOpenReview(review);
        }
        if (params.get("proposal") || params.get("view") === "proposals") setView("proposals");
        if (params.has("account") || review || params.get("view") || params.get("proposal") || startPanel.current || params.has(MAILTO_PARAM) || checkout || card) {
          history.replaceState(null, "", "/");
        }
        if (checkout === "done") say(`Subscription active — welcome to ${APP_NAME}.`);
        else if (card === "done") say("Payment card saved.");
        setAccount(pick);
        setAccountState(pick);
        setSession(s);
      })
      .catch(() => setSession({ signedIn: false, demo: false }));
  }, []);

  // Another Google inbox. The Mac app hands sign-in to the system browser; the ticket proves it's you.
  const addAccount = async () => {
    if (!desktopApp) return void (location.href = "/api/auth/google?link=1");
    const { ticket } = await api<{ ticket: string }>("/api/auth/link-ticket", { method: "POST" });
    location.href = `/api/auth/google?link=1&app=1&ticket=${encodeURIComponent(ticket)}`;
  };
  const switchAccount = (email: string) => {
    if (!email || email === account) return;
    setAccount(email);
    setAccountState(email);
    try {
      localStorage.setItem("sm_account", email);
    } catch {}
    setView("list");
    setThread(null);
    setThreads([]);
    threadCache.current.clear();
    setSearch("");
    setRecentSearches([]);
    setSearchDraft(null);
    setFolder("inbox");
    setCompose(null);
    closeOverlay();
  };

  // Only the newest request may fill the list: a slow Inbox refresh must not land on top of the
  // folder opened after it.
  const listSeq = useRef(0);
  const loadList = useCallback(
    async (f: Folder, q: string, keepCursor = false) => {
      const seq = ++listSeq.current;
      setLoading(true);
      try {
        // A search looks where its scope says (the folder it started in, unless widened).
        const where = q ? searchParams(searchInRef.current) : { folder: f, everywhere: false };
        const r = await api<{ threads: ThreadSummary[]; status: ListStatus; followUps?: number; scheduled?: number }>(
          `/api/threads?folder=${where.folder}${where.everywhere ? "&everywhere=1" : ""}&q=${encodeURIComponent(q)}`,
          { busy: !keepCursor },
        );
        if (typeof r.followUps === "number") setFollowUps(r.followUps);
        if (typeof r.scheduled === "number") setScheduledCount(r.scheduled);
        if (seq !== listSeq.current) return;
        // Newest first, so the date headings run in order (Gmail sometimes returns a thread by an
        // older message's date).
        // The Reminders and Scheduled folders keep the server's order: soonest first.
        setThreads((f === "reminders" || f === "scheduled") && !q ? r.threads : [...r.threads].sort((a, b) => b.date - a.date));
        setListStatus(r.status);
        setListError(null);
        setCursor((c) => (keepCursor ? Math.min(c, Math.max(0, r.threads.length - 1)) : 0));
      } catch (e) {
        if (seq !== listSeq.current) return;
        // Keep what is already on screen; say why it could not refresh instead of "Nothing here".
        setListError((e as Error).message);
        say((e as Error).message);
      } finally {
        if (seq === listSeq.current) setLoading(false);
      }
    },
    [say],
  );

  // The badge's numbers only: one small request, never the queue's rows.
  const loadCounts = useCallback(async () => {
    const r = await api<{ drafts: number; proposals: Record<string, number> }>("/api/pending?counts=1").catch(() => null);
    if (!r) return;
    setCounts({ drafts: r.drafts, proposals: r.proposals || {} });
    setFullQueue(false);
  }, []);

  // The agent review queue and the proposal batches in full: loaded when Agent drafts or Agent
  // proposals opens (and after a decision there), never on a timer.
  const loadQueue = useCallback(async () => {
    setQueueLoading(true);
    try {
      const [r, pr] = await Promise.all([api<{ items: QueueItem[] }>("/api/pending?queue=1"), api<{ proposals: Proposal[]; history?: { byAccount?: Record<string, number> } }>("/api/proposals").catch(() => null)]);
      setQueue(r.items);
      setQueueCursor((c) => Math.min(c, Math.max(0, r.items.length - 1)));
      if (pr) {
        setProposals(pr.proposals);
        setHistoryCounts(pr.history?.byAccount || {});
        setFullQueue(true);
      }
    } catch {
      // Keep what is on screen; the next poll tries again.
    } finally {
      setQueueLoading(false);
    }
  }, []);
  // Until 2026-11-05 the whole queue was fetched every 30 s by every window, hidden ones included, which
  // used up the database's monthly transfer in two days. Load the lists on entering either review view
  // (including launch), and just the counts elsewhere.
  const queueView = view === "agent" || view === "proposals";
  useEffect(() => {
    if (!session?.signedIn) return;
    if (queueView) loadQueue();
    else loadCounts();
  }, [session?.signedIn, queueView, loadQueue, loadCounts]);

  // Sweep now (⇧T, ⌘K, or the button in Agent proposals; roadmap UI.19): one auto-triage pass over this
  // inbox between the scheduled ones (lib/autorun.ts runOne with `sweep`). It writes one batch to Agent
  // proposals, replies as text that approving turns into Agent drafts; nothing is applied or sent. A
  // worker or the agent on the API answers later: the job is long-waited on (no polling), then the
  // inbox's last run is read once to say what came of it.
  const [sweeping, setSweeping] = useState(false);
  const sweepingRef = useRef(false);
  const tell = useCallback((text: string, action?: { label: string; run: () => void }, ms = 8000) => {
    setToast({ text, action, key: Date.now() });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = ms ? setTimeout(() => setToast(null), ms) : null;
  }, []);
  const sweepInbox = async () => {
    const inbox = account || session?.me?.email || "";
    if (!inbox) return;
    if (sweepingRef.current) return say("Already sweeping this inbox");
    sweepingRef.current = true;
    setSweeping(true);
    tell(`Sweeping ${inbox}…`, undefined, 0);
    try {
      let r = (await api<{ result: RunResult }>("/api/autotriage/run", { method: "POST", json: { account: inbox, sweep: true }, busy: false })).result;
      if (r.jobId && !r.error) {
        tell(r.working ? "The agent is sweeping your inbox…" : "Your worker is sweeping your inbox…", undefined, 0);
        r = (await waitForSweep(r, inbox)) || r;
      }
      const goReview = { label: "Review", run: () => run("goAgentProposals") };
      // The rules sort, but their replies are only a short holding note ("Built-in rules", or "The built-in
      // rules" on Automatic): say where real drafts come from.
      const rulesOnly = /built-in rules/i.test(r.model) ? " · built-in rules, so replies are a short holding note; choose a model in Auto triage… for real drafts" : "";
      if (r.error) tell(`Sweep stopped: ${r.error}`);
      else if (r.jobId && !r.proposalId) tell("Still sweeping: the suggestions will wait in Agent proposals", goReview);
      else if (!r.candidates) tell("Sweep: nothing new to sort");
      else if (!r.items) tell(`Sweep: looked at ${r.candidates}, nothing to suggest${rulesOnly}`);
      else tell(`Sweep: ${r.items} ${r.items === 1 ? "suggestion" : "suggestions"} waiting${rulesOnly}`, view === "proposals" ? undefined : goReview);
      if (view === "agent" || view === "proposals") void loadQueue();
      else void loadCounts();
    } catch (e) {
      tell(`Sweep stopped: ${(e as Error).message}`);
    } finally {
      sweepingRef.current = false;
      setSweeping(false);
    }
  };
  // The pass that went to a worker or the agent: wait on its job (up to about 5 minutes), then read the
  // inbox's last run, which the job's answer wrote (same `at`, no job id any more).
  const waitForSweep = async (r: RunResult, inbox: string): Promise<RunResult | null> => {
    const until = Date.now() + 5 * 60_000;
    while (Date.now() < until) {
      const v = await api<{ status: string; error?: string }>(`/api/jobs/${r.jobId}?wait=50`, { busy: false }).catch(() => null);
      const d = await api<{ inboxes: TriageSettings[] }>("/api/autotriage", { busy: false }).catch(() => null);
      const last = d?.inboxes.find((s) => s.account === inbox)?.lastResult;
      if (last && last.at === r.at && !last.jobId) return last;
      // A worker that never took it says so; the agent's own runner may still be on it (its stretches
      // can outlast what the job's view expects), so that one ends as "still sweeping".
      if (!v || v.status === "failed") return v?.error && !r.working ? { ...r, error: v.error } : null;
    }
    return null;
  };

  // Agent proposals: keep the highlight on a waiting item.
  useEffect(() => {
    const order = focusOrder(inboxProposals);
    if (!order.some((o) => o.item.id === propFocus)) setPropFocus(order[0]?.item.id || null);
  }, [proposals, propFocus, account]);

  // A review link: open that item once the queue is known (or say what happened to it).
  useEffect(() => {
    if (!openReview || !session?.signedIn) return;
    setOpenReview(null);
    api<{ item: QueueItem }>(`/api/pending/${openReview}`)
      .then(({ item }) => {
        setQueueCursor(Math.max(0, queue.findIndex((x) => x.id === item.id)));
        return openItemRef.current(item);
      })
      .catch(() => say("That agent draft isn't here any more"));
  }, [openReview, session?.signedIn, queue, say]);

  // Undo send (lib/undosend.ts, Settings → Inbox → Sending): how long Send waits before the email goes.
  // Read again whenever Settings closes, so a change there counts for the next send.
  const [undoSeconds, setUndoSeconds] = useState(DEFAULT_UNDO_SEND);
  useEffect(() => {
    if (!session?.signedIn || settingsTab) return;
    api<MailSettings>("/api/settings/mail")
      .then((s) => setUndoSeconds(typeof s.undoSendSeconds === "number" ? s.undoSendSeconds : DEFAULT_UNDO_SEND))
      .catch(() => undefined);
  }, [session?.signedIn, settingsTab]);

  const loadSnippets = useCallback(async () => {
    const r = await api<{ snippets: Snippet[] }>("/api/snippets");
    setSnippets(r.snippets);
  }, []);

  useEffect(() => {
    if (!session?.signedIn) return;
    loadList(folder, search);
  }, [session?.signedIn, account, folder, search, searchIn, loadList]);

  useEffect(() => {
    if (session?.signedIn) loadSnippets().catch(() => undefined);
  }, [session?.signedIn, loadSnippets]);

  useEffect(() => {
    if (!session?.signedIn) return;
    api<RemindSettings>("/api/reminders/settings")
      .then((s) => {
        // The time zone follows the browser, so "8:00 AM" means 8:00 AM where you are.
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        setRemindSettings(tz ? { ...s, tz } : s);
      })
      .catch(() => undefined);
  }, [session?.signedIn]);

  // Keep the list and the badge fresh while they are on screen: every minute while the window is
  // visible (a hidden window, such as the Mac app's after its window is closed, asks for nothing), and
  // once when it comes back after a minute or more away.
  useEffect(() => {
    if (!session?.signedIn || view !== "list" || compose) return;
    let last = Date.now();
    const fresh = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 55_000) return;
      last = Date.now();
      loadList(folder, search, true);
      loadCounts();
    };
    const t = setInterval(fresh, 60_000);
    document.addEventListener("visibilitychange", fresh);
    return () => (clearInterval(t), document.removeEventListener("visibilitychange", fresh));
  }, [session?.signedIn, view, compose, folder, search, loadList, loadCounts]);

  // Read status updates live while a thread is open.
  useEffect(() => {
    if (view !== "thread" || !thread) return;
    const t = setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      const r = await api<{ status: Record<string, ReadStatus> }>(`/api/status?thread=${thread.id}`).catch(() => null);
      if (r) setThreadStatus(r.status);
    }, 15_000);
    return () => clearInterval(t);
  }, [view, thread]);

  // ---------- sending ----------

  // Send closed the composer at once; this runs when the email has gone. Read through a ref, so a
  // send that finishes after the owner moved on acts on what is on screen then.
  const afterSent = (info: SentInfo, reviewed?: ReviewTag) => {
    countDone();
    if (reviewed) loadQueue();
    const r = info.reminder;
    const sent = info.failed?.length
      ? `Sent, but not delivered to ${info.failed.map((f) => f.rcpt).join(", ")}`
      : r?.status === "pending"
        ? `Sent · ${r.auto ? "auto reminder" : "remind me"} ${r.at === null ? "someday" : whenText(r.at, Date.now(), remindSettings.tz)}${r.condition === "no_reply" ? " if no reply" : ""}`
        : "Sent · tracking read status";
    loadSnippets().catch(() => undefined);
    // Send and mark done (Settings → Inbox): the server already took it out of the Inbox; here it
    // leaves the list like Done, with Undo (Z) putting it back. A follow-up sent from the Follow up
    // folder leaves it too (the server took the label off).
    const doneId = info.markedDone ? info.threadId : undefined;
    if (doneId) threadCache.current.delete(doneId);
    const doneRow = doneId && (threads.find((t) => t.id === doneId) || (thread?.id === doneId ? current() : undefined));
    if (doneRow) return void flushSync(() => void moveOut("done", "undone", `${sent} · marked done`, (f) => f === "inbox" || f === "important" || f === "followup", async () => undefined, doneRow));
    if (doneId) {
      say(`${sent} · marked done`, true);
      undo.current = async () => {
        await api("/api/actions", { method: "POST", json: { ids: [doneId], action: "undone" } });
        say("Undone");
        loadList(folder, search, true);
      };
      return void loadList(folder, search, true);
    }
    say(sent);
    if (view === "thread" && thread) {
      threadCache.current.delete(thread.id);
      openAt(Math.max(0, threads.findIndex((t) => t.id === thread.id)));
    } else loadList(folder, search, true);
  };
  // A send that failed comes back in the composer with the reason. If another email is open by
  // then, it waits until that one closes, so nothing the owner is typing is replaced.
  const sendFailed = (back: ComposeState, msg: string) => {
    if (composeRef.current) {
      waitingReopen.current = back;
      return say(`Not sent: ${msg.replace(/^not sent:\s*/i, "")}. It reopens when you close this email.`);
    }
    setComposeKey((k) => k + 1);
    setCompose(back);
    say(`Not sent: ${msg.replace(/^not sent:\s*/i, "")}`);
  };
  // Undo send: the email comes back in the composer as it was at Send. If another email is open by
  // then, it waits until that one closes, like a failed send.
  const unsent = (back: ComposeState) => {
    if (composeRef.current) {
      waitingReopen.current = back;
      return say("Not sent. It reopens when you close this email.");
    }
    setComposeKey((k) => k + 1);
    setCompose(back);
    say("Not sent · back in the composer");
  };
  const unsentRef = useRef(unsent);
  unsentRef.current = unsent;

  // Send later (UI.14): the composer closed at once; the email is saved and scheduled in the background,
  // then "Scheduled for Tomorrow, 8:00 AM" with Undo (Z), which takes it off the schedule and reopens it.
  // An agent's draft (`reviewed`) leaves Agent drafts as scheduled, and Undo puts it back there.
  const scheduleFrom = (go: () => Promise<ScheduledInfo>, reopen: () => ComposeState, reviewed?: ReviewTag) => {
    setCompose(null);
    say("Scheduling…");
    go().then(
      (r) => {
        const when = sendTimeText(r.scheduled.at, Date.now(), remindSettings.tz);
        say(`Scheduled for ${when}${reviewed ? ` · ${reviewed.agent}'s draft` : ""}`, true);
        if (!reviewed || reviewed.account === account) setScheduledCount((n) => n + 1);
        if (reviewed) loadQueue();
        undo.current = async () => {
          const back = await api<{ draftId: string }>(`/api/scheduled/${r.scheduled.id}`, { method: "DELETE" }).catch((e: Error) => (say(e.message), null));
          if (!back) return;
          if (!reviewed || reviewed.account === account) setScheduledCount((n) => Math.max(0, n - 1));
          if (reviewed) loadQueue();
          const state = { ...reopen(), draftId: back.draftId || r.draftId, attachments: r.attachments?.length ? r.attachments : reopen().attachments };
          if (composeRef.current) {
            waitingReopen.current = state;
            return say("Not scheduled. It reopens when you close this email.");
          }
          setComposeKey((k) => k + 1);
          setCompose(state);
          say("Not scheduled · back in the composer");
        };
        if (folder === "scheduled" || folder === "drafts") loadList(folder, search, true);
      },
      (e: Error) => {
        // Back in the composer, unscheduled, to try again.
        if (reviewed) loadQueue();
        const back = reopen();
        if (composeRef.current) {
          waitingReopen.current = back;
          return say(`Not scheduled: ${e.message}. It reopens when you close this email.`);
        }
        setComposeKey((k) => k + 1);
        setCompose(back);
        say(`Not scheduled: ${e.message}`);
      },
    );
  };
  const scheduleRef = useRef(scheduleFrom);
  scheduleRef.current = scheduleFrom;
  // The email waiting out its undo time, if any. Only one waits: a second Send lets the first go.
  const held = useRef<HeldSend | null>(null);
  // Closing or reloading the page during the wait sends the waiting email instead of losing it; a
  // browser also asks first, so the request has time to go. (The Mac app hides its window instead.)
  useEffect(() => {
    const leaving = (e: BeforeUnloadEvent) => {
      if (held.current?.state() !== "waiting") return;
      held.current.now();
      if (!navigator.userAgent.includes("Electron")) e.preventDefault();
    };
    window.addEventListener("beforeunload", leaving);
    return () => window.removeEventListener("beforeunload", leaving);
  }, []);
  const afterSentRef = useRef(afterSent);
  afterSentRef.current = afterSent;
  const sendFailedRef = useRef(sendFailed);
  sendFailedRef.current = sendFailed;
  const composeRef = useRef(compose);
  composeRef.current = compose;
  const waitingReopen = useRef<ComposeState | null>(null);
  // A failed send that waited for the composer to close comes back now.
  useEffect(() => {
    if (compose || !waitingReopen.current) return;
    const back = waitingReopen.current;
    waitingReopen.current = null;
    const t = setTimeout(() => {
      setComposeKey((k) => k + 1);
      setCompose(back);
      say("Here's the email that didn't send");
    }, 400);
    return () => clearTimeout(t);
  }, [compose]);

  // ---------- actions ----------

  // A row's own buttons and swipes act on that row, whatever is highlighted (set just for that call).
  const rowTarget = useRef<ThreadSummary | null>(null);
  const current = (): ThreadSummary | undefined =>
    view === "agent" || view === "proposals" || view === "learning" ? undefined : rowTarget.current || (view === "thread" && thread ? threads.find((t) => t.id === thread.id) : threads[cursor]);

  // In Spam: the folder, or a row a search (Everywhere) found there.
  const inSpam = search ? searchIn === "spam" : folder === "spam";
  const isSpam = (t = current()): boolean => !!t && (inSpam || !!t.spam);

  // Conversations already fetched (opened, or the highlighted row fetched ahead), so opening one is
  // instant; a fresh copy always follows. Per inbox: switching clears it.
  const threadCache = useRef(new Map<string, ThreadData>());
  const openedRef = useRef<string | null>(null);
  // One already on its way (fetched ahead) is joined rather than asked for twice.
  const inFlight = useRef(new Map<string, Promise<ThreadData>>());
  const fetchThread = (id: string, busy: boolean): Promise<ThreadData> => {
    const going = inFlight.current.get(id);
    if (going) return busy ? track(going) : going;
    const run = getThreadData(id, busy)
      .then((r) => {
        threadCache.current.set(id, r);
        if (threadCache.current.size > 60) threadCache.current.delete(threadCache.current.keys().next().value!);
        return r;
      })
      .finally(() => inFlight.current.delete(id));
    inFlight.current.set(id, run);
    return run;
  };

  const openAt = useCallback(
    async (i: number) => {
      const t = threads[i];
      if (!t) return;
      setCursor(i);
      openedRef.current = t.id;
      if (t.draftId) {
        try {
          // Send later: a scheduled email comes off the schedule while it is open (so it can't go out
          // halfway through an edit); closing the composer puts it back for the same time.
          let scheduledAt: number | undefined;
          if (t.scheduled && t.scheduled.status !== "sent" && t.scheduled.status !== "cancelled") {
            if (t.scheduled.status === "sending") return say("It's going out right now");
            await api(`/api/scheduled/${t.scheduled.id}?edit=1`, { method: "DELETE", busy: true });
            if (t.scheduled.status === "waiting") scheduledAt = t.scheduled.at;
            else say(`It didn't send${t.scheduled.error ? `: ${t.scheduled.error}` : ""}. Send it now or pick a new time.`);
            setThreads((ts) => (folder === "scheduled" ? ts.filter((x) => x.id !== t.id) : ts.map((x) => (x.id === t.id ? { ...x, scheduled: undefined } : x))));
            setScheduledCount((n) => Math.max(0, n - 1));
          }
          const d = await api<DraftData>(`/api/drafts/${t.draftId}`, { busy: true });
          setCompose({
            mode: "draft",
            to: d.to,
            cc: d.cc,
            bcc: d.bcc || [],
            subject: d.subject,
            html: d.html,
            draftId: t.draftId,
            attachments: d.attachments || [],
            threadId: d.inReplyTo ? d.threadId : undefined,
            inReplyTo: d.inReplyTo || undefined,
            references: d.references || undefined,
            review: t.agent ? { id: t.agent.reviewId, agent: t.agent.name, kind: t.agent.kind, account } : undefined,
            scheduledAt,
          });
        } catch (e) {
          say((e as Error).message);
        }
        return;
      }
      // On a phone, opening a conversation adds a history step, so swiping from the left edge (or
      // the browser's back) returns to the list as on iPhone.
      if (phone() && history.state?.sm !== "thread") history.pushState({ sm: "thread" }, "");
      setMessageContact(null);
      setView("thread");
      // One opened or fetched ahead before shows at once and refreshes underneath.
      const seen = threadCache.current.get(t.id);
      setThread(seen?.thread || null);
      setThreadStatus(seen?.status || {});
      setThreadReminder(seen ? seen.reminder : t.reminder || null);
      if (t.unread) {
        setThreads((ts) => ts.map((x) => (x.id === t.id ? { ...x, unread: false } : x)));
        api("/api/actions", { method: "POST", json: { ids: [t.id], action: "read" }, busy: false }).catch(() => undefined);
      }
      try {
        const r = await fetchThread(t.id, !seen);
        if (openedRef.current === t.id) {
          setThread(r.thread);
          if (replyOnOpen.current === t.id) setReplyNow((n) => n + 1);
          setThreadStatus(r.status);
          setThreadReminder(r.reminder);
        }
        // Done and Trash move straight on to the next one: have it ready.
        const nx = threads[i + 1];
        if (nx && !nx.draftId && !threadCache.current.has(nx.id)) setTimeout(() => void fetchThread(nx.id, false).catch(() => undefined), 600);
      } catch (e) {
        if (seen) return;
        say((e as Error).message);
        setView("list");
      }
    },
    [threads, say, account, folder],
  );

  // The highlighted conversation is fetched ahead (after a pause, one at a time, quietly), so Enter
  // or a tap opens it at once. Gmail's per-account limit is shared, so never more than that.
  useEffect(() => {
    const t = threads[cursor];
    if (view !== "list" || !t || t.draftId || threadCache.current.has(t.id)) return;
    const timer = setTimeout(() => void fetchThread(t.id, false).catch(() => undefined), 450);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, cursor, threads]);

  // An agent's draft opens in the normal composer on its Gmail draft (in the inbox it was written in),
  // with Send / Send back / Discard. One already handled just shows in the preview panel.
  const openItem = async (item: QueueItem | undefined) => {
    if (!item) return;
    if (item.status !== "waiting" && item.status !== "returned" && item.status !== "scheduled") return say(`${item.agent}'s draft: ${item.status === "sent" ? "sent" : item.status}`);
    try {
      // One the owner scheduled comes off the schedule while it is open, as in Scheduled; closing the
      // composer puts it back for the same time.
      let scheduledAt: number | undefined;
      const sc = item.status === "scheduled" ? item.result?.scheduled : undefined;
      if (sc) {
        await api(`/api/scheduled/${sc.id}?edit=1`, { method: "DELETE", busy: true, headers: { "x-sm-account": item.account } });
        scheduledAt = sc.at;
        if (item.account === account) setScheduledCount((n) => Math.max(0, n - 1));
      }
      const { item: fresh } = await api<{ item: QueueItem }>(`/api/pending/${item.id}?open=1`, { busy: true });
      if (!fresh.draftId) throw new Error("This draft has no Gmail draft to open");
      const d = await api<DraftData>(`/api/drafts/${fresh.draftId}`, { headers: { "x-sm-account": fresh.account }, busy: true });
      setComposeKey((k) => k + 1);
      setCompose({
        mode: "draft",
        to: d.to,
        cc: d.cc,
        bcc: d.bcc || [],
        subject: d.subject,
        html: d.html,
        draftId: fresh.draftId,
        attachments: d.attachments || [],
        threadId: d.inReplyTo ? d.threadId : undefined,
        inReplyTo: d.inReplyTo || undefined,
        references: d.references || undefined,
        // A send request's quoted thread lives in the draft's own text once saved; until then, keep it.
        review: { id: fresh.id, agent: fresh.agent, kind: fresh.kind, account: fresh.account, status: fresh.status, version: fresh.version, revisedAfter: fresh.revisedAfter },
        scheduledAt,
      });
    } catch (e) {
      if (/not found|404/i.test((e as Error).message)) {
        const r = await api<{ item: QueueItem }>(`/api/pending/${item.id}?check=1`).catch(() => null);
        say(r?.item.status === "sent" ? "That draft was already sent from Gmail" : `That draft was deleted outside ${APP_NAME}`);
      } else say((e as Error).message);
      loadQueue();
    }
  };

  // Send back and Discard straight from the list (the composer has its own buttons).
  const decideItem = async (item: QueueItem | undefined, decision: "return" | "discard", note = "") => {
    if (!item || (item.status !== "waiting" && item.status !== "returned")) return;
    try {
      const r = await api<{ item: QueueItem }>(`/api/pending/${item.id}`, { method: "POST", json: { decision, note } });
      setQueue((q) => q.map((x) => (x.id === item.id ? r.item : x)));
      say(decision === "return" ? `Sent back to ${item.agent}` : `Discarded ${item.agent}'s draft`);
      loadQueue();
    } catch (e) {
      say((e as Error).message);
    }
  };

  // Approve (the items that are on) or turn down a batch. Approving runs them on the server through
  // the same calls the owner's keys make; the batch then moves to History, and Z puts it back.
  const putProposal = (next: Proposal) => {
    setProposals((ps) => (next.status === "open" ? ps.map((p) => (p.id === next.id ? next : p)) : ps.filter((p) => p.id !== next.id)));
    if (next.status !== "open") setPropHistory(null);
  };
  const decideProposal = async (proposalId: string, kind: "approve" | "dismiss") => {
    try {
      const r = await api<{ proposal: Proposal; applied: string[]; failed: { id: string; error: string }[] }>(`/api/proposals/${proposalId}`, {
        method: "POST",
        json: kind === "approve" ? { approve: "on" } : { dismiss: "all" },
      });
      putProposal(r.proposal);
      if (kind === "dismiss") return say("Turned down · moved to History");
      const off = r.proposal.items.filter((i) => i.status === "dismissed" && i.decidedAt && i.decidedBy && !/removed/.test(i.decidedBy)).length;
      const failed = r.failed.length ? ` · ${r.failed.length} failed: ${r.failed[0].error}` : "";
      const replies = r.proposal.items.filter((i) => i.action === "reply" && r.applied.includes(i.id)).length;
      say(
        `Approved ${r.applied.length}${off ? ` · ${off} off` : ""}${replies ? ` · ${replies} ${replies === 1 ? "reply" : "replies"} in Agent drafts` : ""}${failed}`,
        r.applied.length > 0,
      );
      if (replies) void loadQueue();
      if (r.applied.length)
        undo.current = async () => {
          const u = await api<{ proposal: Proposal }>(`/api/proposals/${proposalId}/undo`, { method: "POST", json: { items: r.applied } });
          setPropHistory(null);
          say("Undone");
          void loadQueue();
        };
    } catch (e) {
      say((e as Error).message);
    }
  };
  // One item, before approving: its switch (shown at once), its action, its reminder time, its reply.
  const editProposal = async (proposalId: string, itemId: string, edit: ItemEdit) => {
    if (edit.included !== undefined)
      setProposals((ps) => ps.map((p) => (p.id !== proposalId ? p : { ...p, items: p.items.map((i) => (i.id === itemId ? { ...i, included: edit.included! } : i)) })));
    try {
      const r = await api<{ proposal: Proposal }>(`/api/proposals/${proposalId}/items/${itemId}`, { method: "PATCH", json: edit });
      putProposal(r.proposal);
    } catch (e) {
      say((e as Error).message);
      void loadQueue();
    }
  };
  const removeProposalItem = async (proposalId: string, itemId: string) => {
    const order = focusOrder(inboxProposals);
    const i = order.findIndex((o) => o.item.id === itemId);
    if (propFocusRef.current === itemId) setPropFocus(order[i + 1]?.item.id || order[i - 1]?.item.id || null);
    setProposals((ps) => ps.map((p) => (p.id !== proposalId ? p : { ...p, items: p.items.map((x) => (x.id === itemId ? { ...x, status: "dismissed" as const } : x)) })));
    try {
      const r = await api<{ proposal: Proposal }>(`/api/proposals/${proposalId}/items/${itemId}`, { method: "DELETE" });
      putProposal(r.proposal);
      say(r.proposal.status === "open" ? "Removed from the batch" : "Removed · nothing left in this batch");
    } catch (e) {
      say((e as Error).message);
      void loadQueue();
    }
  };
  const focusedProposal = () => focusOrder(inboxProposals).find((o) => o.item.id === propFocusRef.current) || null;
  useEffect(() => {
    if (view !== "proposals" || propTab !== "history" || propHistory) return;
    api<{ proposals: Proposal[] }>(`/api/proposals?history=1&account=${encodeURIComponent(account)}`)
      .then((r) => setPropHistory(r.proposals))
      .catch((e) => say((e as Error).message));
  }, [view, propTab, propHistory, say, account]);
  // Another inbox: its own History.
  useEffect(() => setPropHistory(null), [account]);

  const backToList = () => {
    if (history.state?.sm === "thread") return history.back(); // popstate below finishes it
    setView("list");
    setThread(null);
  };
  useEffect(() => {
    const onPop = () => {
      setView((v) => (v === "thread" ? "list" : v));
      setThread(null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Actions that move a conversation out of the current folder, with Undo (Z).
  const moveOut = async (
    action: ThreadAction,
    inverse: ThreadAction,
    label: string,
    leaves: (f: Folder) => boolean,
    perform: (id: string) => Promise<unknown> = (id) => api("/api/actions", { method: "POST", json: { ids: [id], action } }),
    target?: ThreadSummary, // a conversation other than the one under the cursor (send and mark done)
  ) => {
    const t = target || current();
    if (!t) return;
    if (!target) countDone(); // send and mark done was counted as the send
    const idx = threads.findIndex((x) => x.id === t.id);
    const removed = leaves(folder);
    const next = threads.filter((x) => x.id !== t.id);
    const fromFollowUp = removed && folder === "followup" && !search;
    if (fromFollowUp) setFollowUps((n) => Math.max(0, n - 1));
    if (removed) {
      setThreads(next);
      setCursor(Math.min(idx, Math.max(0, next.length - 1)));
    } else {
      setThreads((ts) => ts.map((x) => (x.id === t.id ? { ...x, inInbox: action === "undone" || action === "unspam" ? true : action === "done" || action === "spam" ? false : x.inInbox, spam: action === "spam" ? true : action === "unspam" ? false : x.spam } : x)));
    }
    if (view === "thread" && (!target || thread?.id === t.id)) {
      // Move straight on to the next conversation.
      const target = removed ? next[idx] : threads[idx + 1];
      if (target) {
        const i = removed ? idx : idx + 1;
        setTimeout(() => openAtRef.current(i), 0);
      } else backToList();
    }
    say(label, true);
    undo.current = async () => {
      await api("/api/actions", { method: "POST", json: { ids: [t.id], action: inverse } });
      if (fromFollowUp && inverse === "followup") setFollowUps((n) => n + 1);
      if (removed) {
        setThreads((ts) => {
          const copy = ts.filter((x) => x.id !== t.id);
          copy.splice(idx, 0, t);
          return copy;
        });
        setCursor(idx);
      } else if (action === "spam" || action === "unspam") {
        setThreads((ts) => ts.map((x) => (x.id === t.id ? { ...x, inInbox: t.inInbox, spam: t.spam } : x)));
      }
      say("Undone");
    };
    try {
      await perform(t.id);
    } catch (e) {
      say((e as Error).message);
      loadList(folder, search, true);
    }
  };

  // Shred (or, in Trash and Spam, Delete forever), after its confirmation: the row goes at once, and
  // Gmail gets the delete only after SHRED_HOLD_MS, so Undo (Z) can still stop it. Leaving the page
  // before then deletes nothing.
  const shred = (t: ThreadSummary) => {
    const how = folder === "trash" || folder === "spam" ? "delete" : "shred";
    const idx = Math.max(0, threads.findIndex((x) => x.id === t.id));
    const next = threads.filter((x) => x.id !== t.id);
    setThreads(next);
    setCursor(Math.min(idx, Math.max(0, next.length - 1)));
    if (view === "thread" && thread?.id === t.id) {
      if (next[idx]) setTimeout(() => openAtRef.current(idx), 0);
      else backToList();
    }
    const restore = () =>
      setThreads((ts) => {
        if (ts.some((x) => x.id === t.id)) return ts;
        const copy = [...ts];
        copy.splice(Math.min(idx, copy.length), 0, t);
        return copy;
      });
    // One waiting from before goes now.
    heldShred.current?.now();
    let hold: HeldSend | null = null;
    const takeBack = async () => {
      if (!hold?.cancel()) return;
      if (heldShred.current === hold) heldShred.current = null;
      restore();
      setCursor(idx);
      say(how === "shred" ? "Not shredded" : "Not deleted");
    };
    const go = () => {
      if (undo.current === takeBack) undo.current = null;
      if (heldShred.current === hold) heldShred.current = null;
      threadCache.current.delete(t.id);
      api("/api/forever", { method: "POST", json: { ids: [t.id], how, confirm: true } }).then(
        () => say(deletedText(how, 1)),
        (e: Error) => (say(e.message), restore()),
      );
    };
    heldShred.current = hold = holdSend(SHRED_HOLD_MS, go);
    undo.current = takeBack;
    say(how === "shred" ? "Shredding…" : "Deleting forever…", true, SHRED_HOLD_MS);
  };

  const openAtRef = useRef(openAt);
  openAtRef.current = openAt;
  const openItemRef = useRef(openItem);
  openItemRef.current = openItem;

  const toggle = async (field: "starred" | "unread", on: ThreadAction, off: ThreadAction) => {
    const t = current();
    if (!t) return;
    const value = !t[field];
    setThreads((ts) => ts.map((x) => (x.id === t.id ? { ...x, [field]: value } : x)));
    if (thread && thread.id === t.id && field === "starred") setThread({ ...thread, starred: value });
    try {
      await api("/api/actions", { method: "POST", json: { ids: [t.id], action: value ? on : off } });
      if (field === "unread" && value && view === "thread") backToList();
    } catch (e) {
      say((e as Error).message);
    }
  };

  const startReply = (mode: "reply" | "replyAll" | "forward", autoDraft?: boolean) => {
    if (!thread || !session?.me) return;
    // Every address that is you: the inbox you're in and all your linked inboxes stay out of To/Cc.
    const mine = new Set([account, session.me.email, ...(session.accounts || []).map((a) => a.email)].filter(Boolean).map((e) => e.toLowerCase()));
    const msgs = thread.messages;
    // The message to answer: the newest from someone else, never another app's reminder note.
    const real = msgs.filter((x) => !x.reminderNote);
    const m = [...real].reverse().find((x) => !x.fromMe) || real[real.length - 1] || msgs[msgs.length - 1];
    if (!m) return;
    const quote = `<br><div class="gmail_quote">On ${escapeHtml(new Date(m.date).toLocaleString())}, ${escapeHtml(name(m.from))} &lt;${escapeHtml(m.from.email)}&gt; wrote:<blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${m.html}</blockquote></div>`;
    if (mode === "forward") {
      setCompose({
        mode,
        to: [],
        cc: [],
        bcc: [],
        subject: /^fwd?:/i.test(thread.subject) ? thread.subject : `Fwd: ${thread.subject}`,
        html: "",
        quoteHtml: `<br><div class="gmail_quote">---------- Forwarded message ---------<br>From: ${escapeHtml(name(m.from))} &lt;${escapeHtml(m.from.email)}&gt;<br>Subject: ${escapeHtml(m.subject)}<br><br>${m.html}</div>`,
        // Forwarding takes the email's files along; each can be removed.
        attachments: m.attachments.map((a) => ({ id: `fw${a.partId.replace(/\./g, "_")}`, filename: a.filename, mimeType: a.mimeType, size: a.size, source: { kind: "gmail" as const, messageId: a.messageId, partId: a.partId } })),
      });
      return;
    }
    const notMe = (p: Person) => !mine.has(p.email.toLowerCase());
    const to = (m.fromMe ? m.to : [m.from]).filter((p, i, list) => notMe(p) || list.length === 1);
    const cc = mode === "replyAll" ? [...(m.fromMe ? [] : m.to), ...m.cc].filter(notMe).filter((p) => !to.some((x) => x.email === p.email)) : [];
    setCompose({
      mode,
      to,
      cc,
      bcc: [],
      subject: /^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}`,
      html: "",
      quoteHtml: quote,
      threadId: thread.id,
      inReplyTo: m.messageIdHeader,
      references: [m.references, m.messageIdHeader].filter(Boolean).join(" "),
      autoDraft,
    });
  };

  // A Follow up row's button: the conversation opens with a reply to everyone on it.
  useEffect(() => {
    if (!replyNow || !thread || replyOnOpen.current !== thread.id) return;
    replyOnOpen.current = null;
    startReply("replyAll");
    // startReply reads the thread just loaded; it runs once per request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replyNow]);

  const followUpAt = (i: number) => {
    const t = threads[i];
    if (!t) return;
    replyOnOpen.current = t.id;
    void openAt(i);
  };

  // H: set a reminder on the highlighted or open conversation. One in the Inbox leaves it until
  // then (Undo puts it back); your own sent mail just gets the reminder.
  const openRemind = () => {
    const t = current() || (view === "thread" && thread ? ({ id: thread.id, lastFromMe: !![...thread.messages].reverse().find((m) => !m.reminderNote)?.fromMe, inInbox: thread.inInbox, reminder: threadReminder || undefined } as ThreadSummary) : undefined);
    if (!t) return say("Highlight a conversation first, then press H");
    setRemindFor({ ...t, reminder: view === "thread" && thread?.id === t.id ? threadReminder || t.reminder : t.reminder });
  };

  // Shown at once (the server takes a conversation in the Inbox out of it, so the row leaves now);
  // the server's answer fills in the reminder, and a failure puts the row back.
  const applyReminder = async (t: ThreadSummary, at: number | null, condition: RemindCondition) => {
    setRemindFor(null);
    const label = at === null ? "someday" : whenText(at, Date.now(), remindSettings.tz);
    const leaves = t.inInbox && (folder === "inbox" || folder === "important") && !search;
    const inFollowUp = folder === "followup" && !search;
    const idx = threads.findIndex((x) => x.id === t.id);
    const putBack = () =>
      setThreads((ts) => {
        const copy = ts.filter((x) => x.id !== t.id);
        copy.splice(Math.max(idx, 0), 0, { ...t, reminder: undefined });
        return copy;
      });
    const guess: ReminderInfo = { id: "", status: "pending", at, condition, auto: false, since: Date.now(), returnedAt: null };
    // The next conversation may be open by the time the server answers: only the one still open gets the banner.
    const takeOut = () => {
      const next = threads.filter((x) => x.id !== t.id);
      setThreads(next);
      setCursor(Math.min(Math.max(idx, 0), Math.max(0, next.length - 1)));
      if (view === "thread") {
        if (next[idx]) setTimeout(() => openAtRef.current(idx), 0);
        else backToList();
      }
    };
    if (leaves) {
      takeOut();
    } else {
      setThreads((ts) => ts.map((x) => (x.id === t.id ? { ...x, reminder: guess, inInbox: t.inInbox ? false : x.inInbox } : x)));
    }
    if (openedRef.current === t.id) setThreadReminder(guess);
    say(`Remind me ${label}${condition === "no_reply" ? " if no reply" : ""}`);
    try {
      const r = await api<{ reminder: ReminderInfo; movedOut: boolean; leftFollowUp?: boolean }>("/api/reminders", { method: "POST", json: { threadId: t.id, at, condition } });
      if (openedRef.current === t.id) setThreadReminder(r.reminder);
      if (r.leftFollowUp) setFollowUps((n) => Math.max(0, n - 1));
      if (leaves && !r.movedOut) putBack();
      // Set from the Follow up folder: the server took it out of Follow up, so it leaves the list.
      const outFollowUp = inFollowUp && !!r.leftFollowUp;
      if (outFollowUp) takeOut();
      if (!leaves && !outFollowUp) setThreads((ts) => ts.map((x) => (x.id === t.id ? { ...x, reminder: r.reminder, inInbox: r.movedOut ? false : x.inInbox } : x)));
      say(`Remind me ${label}${condition === "no_reply" ? " if no reply" : ""}`, true);
      undo.current = async () => {
        await api(`/api/reminders?threadId=${encodeURIComponent(t.id)}${r.movedOut ? "&restore=1" : ""}`, { method: "DELETE" });
        // Back in Follow up, as it was.
        if (r.leftFollowUp) {
          await api("/api/actions", { method: "POST", json: { ids: [t.id], action: "followup" } });
          setFollowUps((n) => n + 1);
        }
        if (openedRef.current === t.id) setThreadReminder(t.reminder || null);
        if ((leaves && r.movedOut) || outFollowUp) putBack();
        else setThreads((ts) => ts.map((x) => (x.id === t.id ? { ...x, reminder: undefined, inInbox: t.inInbox } : x)));
        say("Reminder removed");
      };
      if (folder === "reminders") loadList(folder, search, true);
    } catch (e) {
      if (leaves) putBack();
      else setThreads((ts) => ts.map((x) => (x.id === t.id ? { ...x, reminder: t.reminder, inInbox: t.inInbox } : x)));
      if (openedRef.current === t.id) setThreadReminder(t.reminder || null);
      say((e as Error).message);
    }
  };

  const cancelReminder = async (threadId: string) => {
    setRemindFor(null);
    try {
      await api(`/api/reminders?threadId=${encodeURIComponent(threadId)}`, { method: "DELETE" });
      if (thread?.id === threadId) setThreadReminder(null);
      if (folder === "reminders" && !search) setThreads((ts) => ts.filter((x) => x.id !== threadId));
      else setThreads((ts) => ts.map((x) => (x.id === threadId ? { ...x, reminder: undefined } : x)));
      say("Reminder cancelled");
    } catch (e) {
      say((e as Error).message);
    }
  };

  // One folder row. `badge` puts a count on it (the Inbox row carries Follow up's while its dropdown is closed).
  const folderButton = (f: (typeof FOLDERS)[number], badge = 0) => {
    const active = (view === "list" || view === "thread") && folder === f.id && !search;
    const count = f.id === "followup" ? followUps : f.id === "scheduled" ? scheduledCount : badge;
    const countTitle = f.id === "scheduled" ? `${count} ${count === 1 ? "email is" : "emails are"} scheduled to send later` : `${count} sent ${count === 1 ? "email has" : "emails have"} no reply yet`;
    return (
      <button key={f.id} className={`nav${f.group ? " nav-sub" : ""}${active ? " active" : ""}`} onClick={() => goFolder(f.id)}>
        <span>
          {f.label}
          {count > 0 && (
            <span className={f.id === "followup" || f.id === "scheduled" ? "nav-count" : "nav-count nav-carry"} title={countTitle}>
              {count}
            </span>
          )}
        </span>
        {f.key && (
          <span className="keys">
            <kbd>G</kbd>
            <kbd>{f.key.toUpperCase()}</kbd>
          </span>
        )}
      </button>
    );
  };

  const goFolder = (f: Folder) => {
    if (history.state?.sm === "thread") history.replaceState(null, "");
    setView("list");
    setThread(null);
    setSearch("");
    setFolder(f);
    closeOverlay();
  };

  const runSearch = (q: string, scope: SearchScope = draftScope) => {
    const query = q.trim();
    setSearchDraft(null);
    closeOverlay();
    if (!query) return;
    setView("list");
    setThread(null);
    setSearchIn(scope);
    setSearch(query);
    setRecentSearches((recent) => rememberSearch(recent, query));
  };

  // Adds a search operator from the tips panel to whatever is being typed.
  const addToSearch = (op: string) => {
    setSearchDraft((d) => `${(d || "").trim()} ${op}`.trim() + " ");
    setTimeout(() => searchInput.current?.focus(), 0);
  };

  const run = (id: CommandId) => {
    setPalette(false);
    const f = GO_FOLDER[id];
    if (f) return goFolder(f);
    id = onSpam(id, isSpam());
    switch (id) {
      case "palette":
        return setPalette(true);
      case "shortcuts":
        return setSheet((v) => !v);
      case "search": {
        // Searching from a folder looks in that folder; from a search, where that search looked;
        // from Agent drafts, proposals and the other pages, through All Mail.
        const start = search ? searchStart : view === "list" || view === "thread" ? scopeOf(folder) : "all";
        setSearchStart(start);
        setDraftScope(search ? searchIn : start);
        setSearchDraft(search);
        return setTimeout(() => searchInput.current?.focus(), 0);
      }
      case "undo":
        if (undo.current) {
          const u = undo.current;
          undo.current = null;
          u().catch((e) => say((e as Error).message));
        }
        return;
      case "refresh":
        if (view === "agent" || view === "proposals") return void loadQueue();
        return void loadList(folder, search, true);
      case "goAgentDrafts":
        if (history.state?.sm === "thread") history.replaceState(null, "");
        setView("agent");
        setThread(null);
        setSearch("");
        closeOverlay();
        return void loadQueue();
      case "goAgentProposals":
        if (history.state?.sm === "thread") history.replaceState(null, "");
        setView("proposals");
        setThread(null);
        setSearch("");
        closeOverlay();
        return void loadQueue();
      case "sweep":
        return void sweepInbox();
      case "toggleSelect": {
        const f = view === "proposals" ? focusedProposal() : null;
        if (!f) return;
        return void editProposal(f.proposalId, f.item.id, { included: !f.item.included });
      }
      case "approveSelected": {
        if (view !== "proposals") return;
        const f = focusedProposal() || focusOrder(inboxProposals)[0];
        if (!f) return say("Nothing waiting");
        return void decideProposal(f.proposalId, "approve");
      }
      case "sendBack":
        if (view !== "agent") return say("In Agent drafts or an agent's draft, press ⌘⇧E to send it back");
        return setSendBackFor(queue[queueCursor] || null);
      case "discardAgent":
        if (view !== "agent") return say("Open a draft first");
        return void decideItem(queue[queueCursor], "discard");
      case "next":
        if (view === "agent") return setQueueCursor((c) => Math.min(c + 1, queue.length - 1));
        if (view === "proposals") {
          const order = focusOrder(inboxProposals);
          const i = order.findIndex((o) => o.item.id === propFocusRef.current);
          return setPropFocus(order[Math.min(i + 1, order.length - 1)]?.item.id || null);
        }
        if (view === "thread") {
          const i = threads.findIndex((t) => t.id === thread?.id);
          if (i >= 0 && i < threads.length - 1) openAt(i + 1);
        } else setCursor((c) => Math.min(c + 1, threads.length - 1));
        return;
      case "prev":
        if (view === "agent") return setQueueCursor((c) => Math.max(c - 1, 0));
        if (view === "proposals") {
          const order = focusOrder(inboxProposals);
          const i = order.findIndex((o) => o.item.id === propFocusRef.current);
          return setPropFocus(order[Math.max(i - 1, 0)]?.item.id || null);
        }
        if (view === "thread") {
          const i = threads.findIndex((t) => t.id === thread?.id);
          if (i > 0) openAt(i - 1);
        } else setCursor((c) => Math.max(c - 1, 0));
        return;
      case "open":
        if (view === "list") openAt(cursor);
        if (view === "agent") openItem(queue[queueCursor]);
        return;
      case "back":
        if (sheet) return setSheet(false);
        if (menu && phone()) return setMenu(false);
        if (searchDraft !== null) return setSearchDraft(null);
        // Esc steps back one level at a time: conversation → the list it came from (search results
        // included) → the folder the search started in → this inbox's Inbox.
        if (view === "thread") return backToList();
        if (search && view === "list" && folder !== "inbox") return goFolder(folder);
        if (view === "snippets" || view === "agent" || view === "proposals" || view === "learning" || search || folder !== "inbox") return goFolder("inbox");
        return setCursor(0);
      case "done":
        if (view === "proposals") return void (focusedProposal() && editProposal(focusedProposal()!.proposalId, focusedProposal()!.item.id, { action: "done" }));
        // In Follow up, Done clears it (no follow-up needed); Undo puts it back in the folder.
        if (folder === "followup" && !search) return void moveOut("done", "followup", "Done: no follow-up needed", () => true);
        return void moveOut("done", "undone", "Marked done", (f) => f === "inbox" || f === "important");
      case "undone":
        return void moveOut("undone", "done", "Moved to inbox", (f) => f === "done");
      case "trash":
        if (view === "proposals") return void (focusedProposal() && removeProposalItem(focusedProposal()!.proposalId, focusedProposal()!.item.id));
        return void moveOut("trash", "untrash", "Moved to trash", (f) => f !== "trash");
      case "spam":
        return void moveOut("spam", "unspam", "Marked as spam", () => true);
      case "notSpam":
        if (!current()) return;
        if (!isSpam()) return say("This isn't in Spam.");
        return void moveOut("unspam", "spam", "Not spam: moved to Inbox", () => inSpam);
      case "shred": {
        if (view !== "thread" && view !== "list") return say("Open or highlight a conversation, then press ⌘⌫ to shred it.");
        const t = current();
        if (!t) return;
        if (t.draftId) return say("This is a draft: discard it instead (⌘⇧,).");
        return setShredAsk(t);
      }
      case "goCleanup":
        closeOverlay();
        return setSettingsTab("cleanup");
      case "unsubscribe":
        // Unsubscribing from spam tells the spammer the address is live; report it instead.
        if (isSpam()) return say("This is in Spam: leave it there rather than unsubscribing (that confirms your address to spammers).");
        return void moveOut("unsubscribe", "resubscribe", "Unsubscribing in the background. Marked done (Z to undo)", (f) => f !== "unsubscribed", (id) =>
          api("/api/unsubscribe", { method: "POST", json: { threadId: id } }),
        );
      case "remind":
        if (view === "proposals") return void (focusedProposal() && editProposal(focusedProposal()!.proposalId, focusedProposal()!.item.id, { action: "remind", when: "tomorrow" }));
        return openRemind();
      case "remindDraft":
        return say("In a draft, press ⌘⇧H");
      case "sendLater":
        return say(compose ? "Click in the email, then press ⌘⇧L" : "In an email you're writing, press ⌘⇧L (or Send later)");
      case "attach":
        return say(compose ? "Click in the email, then press ⌘⇧U" : "In a draft, press ⌘⇧U (or drop files on it)");
      case "draftForMe":
        // From an open conversation: a reply that drafts itself in your voice.
        if (compose) return say("Click in the email, then press ⌘J");
        if (view === "thread" && thread) return startReply("reply", true);
        return say("Open a conversation (or a new email), then press ⌘J");
      case "reminderSettings":
        closeOverlay();
        return setRemindSettingsPanel(true);
      case "settings":
        closeOverlay();
        return setSettingsTab("account");
      case "star":
        return void toggle("starred", "star", "unstar");
      case "readToggle":
        return void toggle("unread", "unread", "read");
      case "compose":
        return setCompose({ mode: "new", to: [], cc: [], bcc: [], subject: "", html: "" });
      case "reply":
      case "replyAll":
      case "forward":
        if (view === "proposals" && id === "reply") {
          const f = focusedProposal();
          if (!f) return;
          if (f.item.action !== "reply") void editProposal(f.proposalId, f.item.id, { action: "reply" });
          setReplyFocus(null);
          return void setTimeout(() => setReplyFocus(f.item.id), 0);
        }
        if (view === "thread") startReply(id);
        else if (view === "list" && threads[cursor]) say("Open the conversation first (enter)");
        return;
      case "goLearning":
        setView("learning");
        closeOverlay();
        return;
      case "goSnippets":
        setView("snippets");
        closeOverlay();
        return void loadSnippets();
      case "newSnippet":
        setView("snippets");
        return setNewSnippet((n) => n + 1);
      case "useSnippet":
        return say("Open a draft, then press ⌘; or type ;");
      case "starGitHub":
        closeOverlay();
        if (!starRepo) return say("The source isn't public on GitHub yet");
        window.open(starRepo.url, "_blank", "noopener,noreferrer");
        return starNow();
      case "signOut":
        return void api("/api/auth/logout", { method: "POST" }).then(() => {
          // Notify other open windows without writing any search or account data.
          try {
            localStorage.setItem("sm_signed_out", String(Date.now()));
          } catch {}
          location.reload();
        });
      case "openAttachment": {
        // ⌘O: the newest message's first file.
        const withFiles = view === "thread" ? [...(thread?.messages || [])].reverse().find((m) => m.attachments.length) : undefined;
        if (withFiles) openAttachment(withFiles.attachments, 0, setPreview, say);
        else say(view === "thread" ? "No attachments in this conversation" : "Open a conversation first");
        return;
      }
      case "allFiles":
        if (view !== "thread" || !thread) return say("Open a conversation first");
        if (!fileDays.length) return say("No attachments in this conversation");
        return setFilesOpen(true);
      case "schedule":
        if (view === "thread" && thread) setScheduling(true);
        else say("Open a conversation first, then press B");
        return;
      case "send":
      case "sendDone":
      case "discard":
      case "hyperlink":
        return say("Open a draft first");
    }
  };

  const onRow = (i: number, id: "done" | "unsubscribe" | "remind") => {
    rowTarget.current = threads[i] || null;
    try {
      run(id);
    } finally {
      rowTarget.current = null;
    }
  };

  // ---------- keyboard ----------

  const runRef = useRef(run);
  runRef.current = run;
  const stateRef = useRef({ compose, palette, view, sheet, accounts: session?.accounts || [], modal: false });
  stateRef.current = { compose, palette, view, sheet, accounts: session?.accounts || [], modal: !!preview || filesOpen || scheduling || agentPanel || signaturePanel || !!remindFor || remindSettingsPanel || !!sendBackFor || !!settingsTab || !!shredAsk };
  const switchRef = useRef(switchAccount);
  switchRef.current = switchAccount;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = stateRef.current;
      if (s.compose || s.palette || s.modal) return; // those own the keyboard while open
      const k = keyName(e);
      if (k === "mod+k") {
        e.preventDefault();
        return setPalette(true);
      }
      if (isTyping(e.target)) return;
      // Native activation of a message control must not also trigger Reply all.
      if ((k === "enter" || e.key === " ") && e.target instanceof Element && e.target.closest(".message button, button.message")) return;
      if (e.metaKey || e.ctrlKey) {
        const n = k.match(/^mod\+([1-9])$/);
        if (n) {
          const a = s.accounts[Number(n[1]) - 1];
          if (a) (e.preventDefault(), switchRef.current(a.email));
          return;
        }
        const id = KEYMAP[k];
        if (id) (e.preventDefault(), runRef.current(id));
        return;
      }
      if (goAt.current && Date.now() - goAt.current < 1500) {
        goAt.current = 0;
        const id = GO_KEYS[e.key.length === 1 ? e.key.toLowerCase() : ""] || GO_KEYS[e.key];
        if (id) (e.preventDefault(), runRef.current(id));
        return;
      }
      if (k === "g") {
        goAt.current = Date.now();
        return;
      }
      let id = KEYMAP[k];
      if (k === "enter" && s.view === "thread") id = "replyAll";
      if (k === "c" && s.view === "snippets") id = "newSnippet";
      if (id) {
        e.preventDefault();
        runRef.current(id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---------- render ----------

  if (!session)
    return (
      <div className={`boot${macApp ? " desktop-app" : ""}`}>
        {macApp && <div className="welcome-dragbar" aria-hidden="true" />}
        <div className="boot-mark">
          <span className="welcome-pulse" aria-hidden="true" />
          <span>{APP_NAME}</span>
        </div>
      </div>
    );
  if (!session.signedIn)
    return (
      <div className={`signin${macApp ? " desktop-app" : ""}`}>
        {macApp && <div className="welcome-dragbar" aria-hidden="true" />}
        <div className="signin-card">
          <div className="logo">{APP_NAME[0]}</div>
          <h1>{APP_NAME}</h1>
          <p className="signin-lead">Fast Gmail built for people who work with AI agents.</p>
          {authError && (
            <div className="signin-error" role="alert">
              <span>{authError}</span>
              <button type="button" className="icon-btn" onClick={() => setAuthError("")} aria-label="Dismiss">
                ×
              </button>
            </div>
          )}
          <ul className="signin-points">
            <li>Automatic AI triage — nothing moves or sends without your OK</li>
            <li>Voice-matched reply drafts learned from your own sent mail</li>
            <li>Keyboard-first speed, snippets, read tracking &amp; MCP agents</li>
          </ul>
          {session.signUp ? (
            <SignUpButton inviteOnly={session.signUp.inviteOnly} guide={!!session.signUp.guide} app={desktopApp} />
          ) : (
            <a className="btn primary big" href={desktopApp ? "/api/auth/google?app=1" : "/api/auth/google"}>
              Sign in with Google
            </a>
          )}
        </div>
      </div>
    );

  const folderLabel = search ? searchTitle(search, searchIn) : FOLDERS.find((f) => f.id === folder)?.label;

  // Who the right-hand panel is about: the other person in the open or highlighted conversation.
  const mine = new Set([account, session.me?.email, ...(session.accounts || []).map((a) => a.email)].filter(Boolean).map((e) => e!.toLowerCase()));
  const isMine = (p: Person) => p.name === "me" || mine.has(p.email.toLowerCase());
  // The people on screen (the list and the open conversation), offered in the composer's To, Cc and Bcc.
  const composePeople = compose
    ? [...threads.flatMap((t) => t.participants), ...(thread?.messages || []).flatMap((m) => [m.from, ...m.to, ...m.cc])].filter((p) => p.email && !isMine(p))
    : undefined;
  // The open conversation's files by day, for the right-hand panel and the All files window.
  const fileDays = view === "thread" && thread ? filesByDay(thread.messages) : [];
  const fileActions = {
    onOpen: (items: Attachment[], i: number) => openAttachment(items, i, setPreview, say),
    onDownload: (a: Attachment) => download(a, say),
    onZip: (files: Attachment[], zip: string) => downloadZip(files, zip, say),
  };
  let person: Person | null = null;
  if (view === "thread" && thread) {
    const msgs = thread.messages;
    const real = msgs.filter((m) => !m.reminderNote);
    const theirs = [...real].reverse().find((m) => !m.fromMe);
    // Keep the last preview visible so the pointer can travel to its links.
    person = messageContact ?? theirs?.from ?? real.at(-1)?.to.find((p) => !isMine(p)) ?? null;
  } else if (view === "list" && threads[cursor]) {
    person = threads[cursor].participants.find((p) => !isMine(p)) || null;
  }

  // While typing a search: people from the list on screen and recent searches that match.
  // The box opens holding the current search; until it is edited, everything is shown.
  const typed = (searchDraft || "").trim().toLowerCase() === search.toLowerCase() ? "" : (searchDraft || "").trim().toLowerCase();
  const people = searchDraft === null ? [] : [...new Map(threads.flatMap((t) => t.participants).filter((p) => !isMine(p)).map((p) => [p.email.toLowerCase(), p])).values()]
    .filter((p) => !typed || p.email.toLowerCase().includes(typed) || p.name.toLowerCase().includes(typed))
    .slice(0, 5);
  const pastSearches = recentSearches.filter((q) => !typed || q.toLowerCase().includes(typed));

  return (
    <div
      className={`app view-${view}${menu ? " menu-open" : ""}${searchDraft !== null ? " searching" : ""}${macApp ? " desktop-app" : ""}`}
      style={{ "--right-w": `${panelWidth}px` } as React.CSSProperties}
    >
      {session.notice && !settingsTab && <NoticeBanner notice={session.notice} />}
      {session.publicDemo && <DemoBanner info={session.publicDemo} />}
      {/* The rail holds Inbox, Snippets and the rest, and shows or hides the folder panel. */}
      <div className="rail">
        <button className="rail-btn" onClick={toggleMenu} title={menu ? "Hide folders" : "Show folders"}>
          <span className="logo small">{APP_NAME[0]}</span>
        </button>
        <button className={(view === "list" || view === "thread") && folder === "inbox" && !search ? "rail-btn active" : "rail-btn"} onClick={() => goFolder("inbox")} title="Inbox (G then I)">
          <Icon name="inbox" />
        </button>
        <button className={view === "snippets" ? "rail-btn active" : "rail-btn"} onClick={() => run("goSnippets")} title="Snippets (G then ;)">
          <Icon name="braces" />
        </button>
        <span className="spacer" />
        {waiting > 0 && (
          <button
            className={view === "agent" || view === "proposals" ? "rail-btn rail-waiting active" : "rail-btn rail-waiting"}
            onClick={() => run(waiting - openProposals > 0 ? "goAgentDrafts" : "goAgentProposals")}
            title={`Waiting for you: ${waiting - openProposals} agent drafts, ${openProposals} proposals`}
          >
            {waiting}
          </button>
        )}
        <button className="rail-btn" onClick={() => setPalette(true)} title="Command (⌘K)">
          <Icon name="bolt" />
        </button>
        <button className="rail-btn rail-key" onClick={() => setSheet(true)} title="Shortcuts (!)">
          !
        </button>
      </div>
      {menu && <div className="drawer-backdrop" onClick={() => setMenu(false)} />}
      <nav className="sidebar">
        {/* Folders scroll on their own; the account and settings below them stay put. */}
        <div className="sidebar-scroll">
          <div className="brand">
            <span className="logo small">{APP_NAME[0]}</span> {APP_NAME}
          </div>
          {!session.demo && (
            <div className="accounts">
              {(session.accounts || []).map((a, i) => (
                <button
                  key={a.email}
                  className={a.email === account ? "acct active" : "acct"}
                  onClick={() => switchAccount(a.email)}
                  title={`${a.email}${i < 9 ? ` (Ctrl ${i + 1})` : ""}`}
                >
                  <span className="acct-dot" aria-hidden>
                    {(a.email[0] || "?").toUpperCase()}
                  </span>
                  <span className="acct-email">{a.email}</span>
                  {i < 9 && (
                    <span className="keys">
                      <kbd>⌃</kbd>
                      <kbd>{i + 1}</kbd>
                    </span>
                  )}
                </button>
              ))}
              <a
                className="acct add"
                href="/api/auth/google?link=1"
                title="Sign in to another Google inbox"
                onClick={(e) => {
                  if (!desktopApp) return;
                  e.preventDefault();
                  void addAccount();
                }}
              >
                <span className="acct-dot" aria-hidden>
                  +
                </span>
                <span className="acct-email">Add account</span>
              </a>
            </div>
          )}
          {FOLDERS.filter((f) => !f.group).map((f) => (
            <Fragment key={f.id}>
              {f.id === "inbox" ? (
                <NavGroup
                  open={navGroups.inbox}
                  onToggle={() => toggleNavGroup("inbox")}
                  label="Inbox folders"
                  head={folderButton(f, followUps > 0 && !navGroups.inbox ? followUps : 0)}
                >
                  {FOLDERS.filter((g) => g.group === "inbox").map((g) => folderButton(g))}
                </NavGroup>
              ) : (
                folderButton(f)
              )}
              {f.id === "drafts" && (
                <button className={view === "agent" ? "nav nav-agent active" : "nav nav-agent"} onClick={() => run("goAgentDrafts")}>
                  <span>
                    Agent drafts
                    {waiting - openProposals > 0 && <span className="nav-count">{waiting - openProposals}</span>}
                  </span>
                  <span className="keys">
                    <kbd>G</kbd>
                    <kbd>Q</kbd>
                  </span>
                </button>
              )}
              {f.id === "drafts" && (
                <button className={view === "proposals" ? "nav nav-agent active" : "nav nav-agent"} onClick={() => run("goAgentProposals")}>
                  <span>
                    Agent proposals
                    {openProposals > 0 && <span className="nav-count">{openProposals}</span>}
                  </span>
                  <span className="keys">
                    <kbd>G</kbd>
                    <kbd>P</kbd>
                  </span>
                </button>
              )}
            </Fragment>
          ))}
          <button className={view === "snippets" ? "nav active" : "nav"} onClick={() => run("goSnippets")}>
            <span>Snippets</span>
            <span className="keys">
              <kbd>G</kbd>
              <kbd>;</kbd>
            </span>
          </button>
          <NavGroup
            open={navGroups.more}
            onToggle={() => toggleNavGroup("more")}
            label="More folders"
            head={
              <button className="nav nav-more" onClick={() => toggleNavGroup("more")} aria-expanded={navGroups.more}>
                <span>More</span>
              </button>
            }
          >
            {FOLDERS.filter((g) => g.group === "more").map((g) => folderButton(g))}
          </NavGroup>
        </div>
        {starBox("star-box-drawer")}
        <SidebarFoot
          label={session.demo ? "Demo mailbox" : account || session.me?.email || ""}
          avatar={((session.demo ? "D" : account || session.me?.email || "?")[0] || "?").toUpperCase()}
          waiting={waiting > 0 && view !== "agent" && view !== "proposals" ? `${[waiting - openProposals > 0 ? `${waiting - openProposals} agent ${waiting - openProposals === 1 ? "draft" : "drafts"}` : "", openProposals ? `${openProposals} ${openProposals === 1 ? "proposal" : "proposals"}` : ""].filter(Boolean).join(" · ")} waiting for you` : ""}
          onWaiting={() => run(waiting - openProposals > 0 ? "goAgentDrafts" : "goAgentProposals")}
          items={[
            { id: "settings", label: "Settings", icon: "gear", keys: ["⌘", ","], onPick: () => run("settings") },
            { id: "signature", label: "Signature", icon: "signature", onPick: () => setSignaturePanel(true) },
            { id: "reminders", label: "Reminder settings", icon: "clock", onPick: () => run("reminderSettings") },
            { id: "learning", label: "How you use email", icon: "chart", active: view === "learning", onPick: () => run("goLearning") },
            { id: "agents", label: "Agent access", icon: "key", onPick: () => setAgentPanel(true) },
            { id: "shortcuts", label: "Shortcuts", icon: "keyboard", keys: ["!"], onPick: () => setSheet(true) },
            ...(starRepo ? [{ id: "star", label: "Star on GitHub", icon: "star" as const, hint: starsText(starRepo.stars), onPick: () => run("starGitHub") }] : []),
          ]}
          onSignOut={session.demo ? undefined : () => run("signOut")}
        />
      </nav>

      <main className="main">
        <header className="topbar">
          <button className="icon-btn hamburger" onClick={toggleMenu} aria-label="Menu" title={menu ? "Hide folders" : "Show folders"}>
            <Icon name="menu" />
          </button>
          {searchDraft !== null ? (
            <input
              ref={searchInput}
              className="search"
              placeholder="Search mail (Gmail search works: from:, has:attachment…)"
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  runSearch(searchDraft);
                  (e.target as HTMLInputElement).blur();
                } else if (e.key === "Tab") {
                  // Tab / ⇧Tab moves along the "Search in" chips.
                  e.preventDefault();
                  const all = scopeChoices(searchStart);
                  const i = all.indexOf(draftScope);
                  setDraftScope(all[(i + (e.shiftKey ? all.length - 1 : 1)) % all.length]);
                } else if (e.key === "Escape") {
                  setSearchDraft(null);
                  (e.target as HTMLInputElement).blur();
                }
              }}
            />
          ) : (
            <h2 className="folder-title" onClick={() => phone() && setMenu(true)}>{view === "snippets" ? "Snippets" : view === "agent" ? "Agent drafts" : view === "proposals" ? "Agent proposals" : view === "learning" ? "How you use email" : folderLabel}</h2>
          )}
          {searchDraft !== null && (
            <button className="link-btn search-cancel" onMouseDown={(e) => (e.preventDefault(), setSearchDraft(null))}>
              Cancel
            </button>
          )}
          <span className="spacer" />
          <button className="icon-btn top-compose" onClick={() => run("compose")} title="Compose (C)">
            <Icon name="compose" />
          </button>
          <button className="icon-btn top-search" onClick={() => run("search")} title="Search (/)">
            <Icon name="search" />
          </button>
        </header>

        {searchDraft !== null ? (
          <div className="search-suggest">
            <SearchScopeBar start={searchStart} value={draftScope} onPick={setDraftScope} hint="Tab to change" />
            {people.map((p) => (
              <button key={p.email} onMouseDown={(e) => (e.preventDefault(), runSearch(p.email))}>
                <strong>{name(p)}</strong>
                <span>{p.email}</span>
              </button>
            ))}
            {people.length > 0 && pastSearches.length > 0 && <hr />}
            {pastSearches.map((q) => (
              <button key={q} onMouseDown={(e) => (e.preventDefault(), runSearch(q))}>
                <strong>{q}</strong>
              </button>
            ))}
            {!people.length && !pastSearches.length && <p className="muted">{searchHint(draftScope)}</p>}
          </div>
        ) : view === "learning" ? (
          <LearningPage account={account} onToast={say} />
        ) : view === "snippets" ? (
          <SnippetsPage snippets={snippets} reload={loadSnippets} newSignal={newSnippet} onToast={say} />
        ) : view === "proposals" ? (
          <AgentProposals
            proposals={inboxProposals}
            history={propHistory}
            historyCount={historyCounts[account] ?? null}
            tab={propTab}
            loading={queueLoading}
            focused={propFocus}
            replyFocus={replyFocus}
            onTab={(t) => {
              setPropTab(t);
              if (t === "history") setPropHistory(null);
            }}
            onFocus={setPropFocus}
            onEdit={(pid, id, edit) => void editProposal(pid, id, edit)}
            onRemove={(pid, id) => void removeProposalItem(pid, id)}
            onApprove={(pid) => void decideProposal(pid, "approve")}
            onDismiss={(pid) => void decideProposal(pid, "dismiss")}
            onSettings={() => setTriagePanel(true)}
            onSweep={() => run("sweep")}
            sweeping={sweeping}
          />
        ) : view === "agent" ? (
          <AgentDrafts
            items={queue}
            cursor={queueCursor}
            loading={queueLoading}
            onOpen={(i) => {
              setQueueCursor(i);
              openItem(queue[i]);
            }}
            onHover={setQueueCursor}
            onSendBack={(i) => setSendBackFor(queue[i] || null)}
            onDiscard={(i) => decideItem(queue[i], "discard")}
          />
        ) : view === "thread" ? (
          <ThreadView
            thread={thread}
            status={threadStatus}
            onContact={setMessageContact}
            onNotice={say}
            loading={true}
            onBack={backToList}
            onAction={(a) => run(a)}
            calendar={{
              me: account || session.me?.email || "",
              isPrimary: !!(session.accounts || []).find((a) => a.email === account)?.primary || !!session.demo,
              desktopApp,
            }}
            reminder={threadReminder}
            onCancelReminder={() => thread && cancelReminder(thread.id)}
            onAttachment={(items, i) => openAttachment(items, i, setPreview, say)}
            onDownload={(a) => download(a, say)}
            trashFolder={folder === "trash" || folder === "spam"}
            spam={isSpam()}
          />
        ) : (
          <>
          {search && <SearchScopeBar start={searchStart} value={searchIn} onPick={setSearchIn} />}
          {folder === "unsubscribed" && !search && <UnsubscribePanel onToast={say} />}
          {(folder === "trash" || folder === "spam") && !search && <EmptyFolderBar folder={folder} count={threads.length} say={say} onEmptied={() => loadList(folder, search, true)} />}
          <ThreadList
            threads={threads}
            status={listStatus}
            cursor={cursor}
            loading={loading}
            emptyText={
              listError
                ? `Couldn't load this folder: ${listError}`
                : folder === "inbox" && !search
                  ? "Inbox Zero. Nice work."
                  : folder === "scheduled" && !search
                    ? "Nothing scheduled. In an email you're writing, press Send later (⌘⇧L) to pick a day and time."
                    : folder === "reminders" && !search
                    ? "No reminders waiting. Press H on a conversation, or send an email that asks for an answer."
                    : folder === "followup" && !search
                      ? "No one to follow up with. Emails you sent that get no reply come back here."
                      : "Nothing here."
            }
            onOpen={openAt}
            onHover={setCursor}
            onDone={(i) => onRow(i, "done")}
            onUnsubscribe={(i) => onRow(i, "unsubscribe")}
            onRemind={(i) => onRow(i, "remind")}
            remindersFolder={folder === "reminders" && !search}
            scheduledFolder={folder === "scheduled" && !search}
            followUpFolder={folder === "followup" && !search}
            onFollowUp={followUpAt}
            me={mine}
            onRefresh={() => loadList(folder, search, true)}
            onCommand={(i) => {
              setCursor(i);
              setPalette(true);
            }}
          />
          </>
        )}
        {/* iPhone: a floating bar at the bottom, with compose beside it. */}
        {view !== "thread" && searchDraft === null && (
          <div className="phone-bar">
            <div className="phone-tabs">
              <button className={view === "list" && folder === "inbox" && !search ? "on" : ""} onClick={() => goFolder("inbox")} aria-label="Inbox">
                <Icon name="mail" size={22} />
              </button>
              <button className={view === "snippets" ? "on" : ""} onClick={() => run("goSnippets")} aria-label="Snippets">
                <Icon name="braces" size={22} />
              </button>
              <button onClick={() => run("search")} aria-label="Search">
                <Icon name="search" size={22} />
              </button>
              <button className="phone-me" onClick={toggleMenu} aria-label="Folders and accounts">
                {(account || session.me?.email || "S")[0].toUpperCase()}
                {waiting > 0 && <span className="phone-badge">{waiting}</span>}
              </button>
            </div>
            <button className="phone-compose" onClick={() => run("compose")} aria-label="Compose">
              <Icon name="compose" size={24} />
            </button>
          </div>
        )}
      </main>

      {((view === "agent" && searchDraft === null) || (view === "proposals" && searchDraft === null) || (view !== "snippets" && view !== "agent" && view !== "proposals" && view !== "learning")) && (
        <PanelResizer width={panelWidth} onChange={setPanelWidth} onDone={savePanelWidth} />
      )}
      {view === "agent" && searchDraft === null && (
        <AgentPreview
          item={queue[queueCursor]}
          onOpen={(it) => void openItem(it)}
          onSendBack={(it) => setSendBackFor(it)}
          onDiscard={(it) => void decideItem(it, "discard")}
        />
      )}
      {view === "proposals" && searchDraft === null && (
        <ProposalPreview
          item={focusOrder(inboxProposals).find((x) => x.item.id === propFocus)?.item || focusOrder(inboxProposals)[0]?.item}
          onOpenThread={async (id) => {
            openedRef.current = id;
            setMessageContact(null);
            setView("thread");
            setThread(null);
            setThreadStatus({});
            setThreadReminder(null);
            try {
              const d = await fetchThread(id, true);
              if (openedRef.current !== id) return;
              setThread(d.thread);
              setThreadStatus(d.status);
              setThreadReminder(d.reminder);
            } catch (e) {
              if (openedRef.current !== id) return;
              setView((v) => (v === "thread" ? "proposals" : v));
              say(e instanceof Error ? e.message : "Couldn't open thread.");
            }
          }}
        />
      )}
      {view !== "snippets" &&
        view !== "agent" &&
        view !== "proposals" &&
        view !== "learning" &&
        (searchDraft !== null ? (
          <SearchTips onPick={addToSearch} foot={starBox()} />
        ) : (
          <ContactPanel
            person={person}
            threads={threads}
            currentId={view === "thread" ? thread?.id : threads[cursor]?.id}
            onOpenThread={(id) => {
              const i = threads.findIndex((t) => t.id === id);
              if (i >= 0) openAt(i);
            }}
            onSearch={runSearch}
            onNotice={say}
            foot={starBox()}
            files={fileDays.length > 0 && thread ? <FilesSection days={fileDays} subject={thread.subject} onViewAll={() => setFilesOpen(true)} {...fileActions} /> : null}
          />
        ))}

      {compose && (
        <Composer
          key={composeKey}
          initial={compose}
          from={(session.accounts || []).length > 1 ? compose.review?.account || account : undefined}
          account={compose.review?.account || account || session.me?.email || ""}
          snippets={snippets}
          people={composePeople}
          remindSettings={remindSettings}
          onError={(m) => say(m)}
          onNotice={(m) => say(m)}
          onNewEmail={(p, saved) => {
            setComposeKey((k) => k + 1);
            setCompose({ mode: "new", to: [p], cc: [], bcc: [], subject: "", html: "" });
            say(`${saved ? "Saved to Drafts · " : ""}New email to ${p.name || p.email}`);
          }}
          onSchedule={(go, reopen) => scheduleRef.current(go, reopen, compose.review)}
          onSend={(go, reopen) => {
            const reviewed: ReviewTag | undefined = compose.review;
            setCompose(null);
            // Undo send: the email waits before it goes, and Undo (the toast's button, Z or ⌘Z) brings
            // it back into the composer.
            let hold: HeldSend | null = null;
            const takeBack = async () => {
              if (!hold?.cancel()) return;
              if (held.current === hold) held.current = null;
              unsentRef.current(reopen());
            };
            const start = () => {
              if (undo.current === takeBack) undo.current = null;
              say("Sending…");
              go().then(
                (info) => afterSentRef.current(info, reviewed),
                (e: Error) => sendFailedRef.current(reopen(), e.message),
              );
            };
            // An email still waiting from before goes now.
            held.current?.now();
            held.current = null;
            if (!undoSeconds) return start();
            held.current = hold = holdSend(undoSeconds * 1000, start);
            undo.current = takeBack;
            say("Sending…", true, undoSeconds * 1000);
          }}
          onClose={(result) => {
            const reviewed: ReviewTag | undefined = compose.review;
            setCompose(null);
            if (reviewed) {
              loadQueue();
              if (folder === "drafts") setTimeout(() => loadList(folder, search, true), result === "saved" ? 1500 : 0);
              if (result === "returned") return say(`Sent back to ${reviewed.agent}`);
              if (result === "discarded") return say(`Discarded ${reviewed.agent}'s draft`);
              if (result === "saved") return say(`Saved · still waiting in Agent drafts`);
            }
            if (result === "saved") {
              say("Saved to Drafts");
              // The save finishes in the background; refresh Drafts once it has.
              if (folder === "drafts") setTimeout(() => loadList(folder, search, true), 1500);
            } else if (result === "discarded") {
              say("Draft discarded");
              if (folder === "drafts") loadList(folder, search, true);
            }
          }}
        />
      )}
      {palette && <CommandPalette onRun={run} onClose={() => setPalette(false)} conversation={view === "thread" ? !!thread : view === "list" && !!threads[cursor]} spam={isSpam()} />}
      {agentPanel && <AgentAccess onClose={() => setAgentPanel(false)} />}
      {triagePanel && (
        <AutoTriageSettings
          onClose={() => setTriagePanel(false)}
          onRan={(r) => {
            say(r.error ? `Auto triage stopped: ${r.error}` : r.items ? `Auto triage: ${r.items} ${r.items === 1 ? "suggestion" : "suggestions"} waiting` : r.candidates ? "Auto triage: nothing to suggest" : "Auto triage: no new mail");
            void loadQueue();
          }}
        />
      )}
      {signaturePanel && (
        <SignatureEditor
          account={account || session.me?.email || ""}
          onClose={(saved) => {
            setSignaturePanel(false);
            if (saved) {
              setSigRev((r) => r + 1);
              say(saved.html ? "Signature saved" : "No signature for this inbox");
            }
          }}
        />
      )}
      {scheduling && thread && (
        <SchedulePanel
          thread={thread}
          me={account || session.me?.email || ""}
          mine={mine}
          accounts={session.accounts?.length ? session.accounts : [{ email: account || session.me?.email || "", name: session.me?.name || "", primary: true }]}
          isPrimary={!!(session.accounts || []).find((a) => a.email === account)?.primary || session.demo}
          desktopApp={desktopApp}
          onClose={() => setScheduling(false)}
          onDone={(msg) => {
            setScheduling(false);
            say(msg);
          }}
        />
      )}
      {remindFor && (
        <RemindPanel
          settings={remindSettings}
          condition={remindFor.lastFromMe ? "no_reply" : "always"}
          current={remindFor.reminder}
          onPick={(at, condition) => applyReminder(remindFor, at, condition)}
          onRemove={() => cancelReminder(remindFor.id)}
          onClose={() => setRemindFor(null)}
        />
      )}
      {remindSettingsPanel && (
        <ReminderSettings
          initial={remindSettings}
          onClose={(saved) => {
            setRemindSettingsPanel(false);
            if (saved) {
              setRemindSettings(saved);
              say("Reminder settings saved");
            }
          }}
        />
      )}
      {sendBackFor && (
        <SendBackBox
          agent={sendBackFor.agent}
          onDone={(note) => {
            const item = sendBackFor;
            setSendBackFor(null);
            if (note !== null) decideItem(item, "return", note);
          }}
        />
      )}
      {shredAsk && (
        <ForeverConfirm
          {...shredWarning(1, folder === "trash" || folder === "spam")}
          onDone={(ok) => {
            const t = shredAsk;
            setShredAsk(null);
            if (ok) shred(t);
          }}
        />
      )}
      {sheet && <ShortcutSheet onClose={() => setSheet(false)} />}
      {settingsTab && (
        <SettingsModal
          initialTab={settingsTab}
          me={session.me?.email || ""}
          account={account || session.me?.email || ""}
          accounts={session.accounts || []}
          demo={session.demo}
          remind={remindSettings}
          sigRev={sigRev}
          onRemindSaved={setRemindSettings}
          onSwitchAccount={switchAccount}
          onAddAccount={() => void addAccount()}
          onSignOut={() => run("signOut")}
          onEditSignature={() => setSignaturePanel(true)}
          onAgentSetup={() => setAgentPanel(true)}
          onTriageDetails={() => setTriagePanel(true)}
          onToast={say}
          onLearning={() => {
            setSettingsTab(null);
            run("goLearning");
          }}
          onClose={closeSettings}
        />
      )}
      {filesOpen && thread && view === "thread" && (
        <FilesSheet days={fileDays} subject={thread.subject} paused={!!preview} onClose={() => setFilesOpen(false)} {...fileActions} />
      )}
      {preview && <AttachmentPreview state={preview} onClose={() => setPreview(null)} onDownload={(a) => download(a, say)} />}
      {starAsk && starRepo && !compose && <StarPrompt url={starRepo.url} stars={starRepo.stars} onStar={() => answerStar("star")} onLater={() => answerStar("later")} />}
      <Busy />
      {toast && (
        <div className={`toast${toast.hold ? " toast-hold" : ""}`}>
          {toast.hold && <span key={toast.key} className="toast-bar" style={{ animationDuration: `${toast.hold}ms` }} aria-hidden />}
          {toast.text}
          {toast.undo && (
            <button className="link-btn" onClick={() => run("undo")}>
              Undo <kbd>Z</kbd>
            </button>
          )}
          {toast.action && (
            <button
              className="link-btn"
              onClick={() => {
                setToast(null);
                toast.action!.run();
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// A folder row with a dropdown of folders under it, on a computer; the phone's drawer lists them all.
// Closed, it still shows the folder you are in, so you can see where you are.
function NavGroup({ open, onToggle, label, head, children }: { open: boolean; onToggle: () => void; label: string; head: ReactNode; children: ReactNode }) {
  return (
    <div className={open ? "nav-group open" : "nav-group"}>
      <div className="nav-group-head">
        {head}
        <button className="nav-caret" onClick={onToggle} aria-expanded={open} aria-label={open ? `Hide ${label}` : `Show ${label}`} title={open ? `Hide ${label}` : `Show ${label}`}>
          <Icon name="right" size={12} />
        </button>
      </div>
      <div className="nav-group-items">{children}</div>
    </div>
  );
}

// The sign-in button where this server takes new sign-ups (the edition's, /api/me `signUp`): the same
// Google sign-in, with an invite code going along when the server asks for one (prefilled from ?invite=).
// With a `guide`, signing up goes through /signup first (what to click on Google's pages) and people who
// have an account keep a way straight to Google.
function SignUpButton({ inviteOnly, guide, app }: { inviteOnly: boolean; guide: boolean; app: boolean }) {
  const [code, setCode] = useState(() => (typeof location === "undefined" ? "" : new URLSearchParams(location.search).get("invite") || ""));
  // Open sign-up asks nobody for a code; someone who was given one can still enter it.
  const [asked, setAsked] = useState(() => inviteOnly || !!code);
  // A referral link (/?ref=CODE) goes along to sign-up; the edition decides what it is worth.
  const ref = typeof location === "undefined" ? "" : new URLSearchParams(location.search).get("ref") || "";
  const along = { app, invite: code, ref };
  const google = signUpHref("/api/auth/google", along);
  return (
    <>
      {asked && (
        <label className="signin-invite">
          <span>{inviteOnly ? "New here? Your invite code" : "Your invite code"}</span>
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-EFGH" autoComplete="off" spellCheck={false} maxLength={64} />
        </label>
      )}
      <a className="btn primary big" href={guide ? signUpHref(SIGN_UP_PAGE, along) : google}>
        {guide ? "Sign up with Google" : inviteOnly ? "Sign in or sign up with Google" : "Sign up or sign in with Google"}
      </a>
      {guide ? (
        <p className="muted signin-note">
          Already have an account? <a href={google}>Sign in</a>
        </p>
      ) : (
        inviteOnly && <p className="muted signin-note">Already have an account? No code needed.</p>
      )}
      {!asked && (
        <button type="button" className="link-btn signin-note" onClick={() => setAsked(true)}>
          Have an invite code?
        </button>
      )}
    </>
  );
}
