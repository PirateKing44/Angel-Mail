"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OutgoingFile, Person, ReminderInfo, Snippet } from "@/lib/types.ts";
import { attachmentUrl, fileKind, formatSize, inlineIds, overLimit } from "@/lib/attachments.ts";
import { needsFollowUp, whenText, defaultRemindAt, type RemindChoice, type ReminderSettings } from "@/lib/remind.ts";
import { fillVariables } from "@/lib/mime.ts";
import { linkHtml, pastedLink, urlBefore } from "@/lib/autolink.ts";
import { hasSignature, type InboxSignature } from "@/lib/signature.ts";
import { safeHtml } from "@/lib/safehtml.ts";
import { findPlaceholders } from "@/lib/voice.ts";
import { SignatureEditor } from "./SignatureEditor.tsx";
import { VoiceEditor } from "./VoiceEditor.tsx";
import { api } from "./api.ts";
import { keyName } from "./commands.ts";
import { textToPeople } from "./format.ts";
import { GuestInput } from "./GuestInput.tsx";
import { RecipientDrag } from "./RecipientDrag.tsx";
import { moveRecipient, type RecipientField } from "@/lib/recipient.ts";
import { loadContacts } from "./contacts.ts";
import { mergeContacts, type Contact } from "@/lib/contacts.ts";
import { Icon } from "./icons.tsx";
import { RemindPanel } from "./RemindPanel.tsx";
import { SendLaterPanel } from "./SendLaterPanel.tsx";
import { sendTimeText } from "@/lib/sendlater.ts";
import { SendBackBox } from "./AgentDrafts.tsx";
import { dropUploads, uploadFile } from "./uploads.ts";
import { desktopClaude } from "./macDrafter.ts";

export type ComposeState = {
  mode: "new" | "reply" | "replyAll" | "forward" | "draft";
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  html: string;
  quoteHtml?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  draftId?: string;
  attachments?: OutgoingFile[]; // a forwarded email's files, or a saved draft's
  review?: ReviewTag; // an agent's draft from the review queue: Send goes through it
  autoDraft?: boolean; // Draft for me as soon as it opens (⌘J on a conversation)
  // Send later (UI.14): opened from Scheduled or Drafts, it was set to go at this time. It is off the
  // schedule while open; closing it schedules it again for the same time.
  scheduledAt?: number;
};

// What scheduling answered (POST /api/scheduled): the row, and the draft that now holds the email.
export type ScheduledInfo = { scheduled: { id: string; at: number }; draftId: string; attachments?: OutgoingFile[] };

export type SentInfo = { threadId?: string; reminder?: ReminderInfo | null; failed?: { rcpt: string }[]; markedDone?: boolean };

// The review queue item a draft belongs to (lib/queue.ts). Send, Send back and Discard decide it.
export type ReviewTag = { id: string; agent: string; kind: "draft" | "send_request"; account: string; status?: string; version?: number; revisedAfter?: string | null };

// A file in the composer: what is sent (OutgoingFile) plus how its upload is going. `local` is the
// picked file's own address in this browser, for thumbnails and pictures in the text.
type ComposerFile = OutgoingFile & { status: "uploading" | "ready" | "error"; loaded: number; error?: string; local?: string; abort?: AbortController; done?: Promise<void> };

const newId = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const isImage = (f: File) => /^image\/(png|jpe?g|gif|webp|bmp|avif|heic|heif)$/i.test(f.type);

type Props = {
  initial: ComposeState;
  from?: string; // shown when more than one inbox is linked
  account: string; // the inbox this is sent from, for the signature editor
  snippets: Snippet[];
  remindSettings: ReminderSettings;
  onClose: (result: "saved" | "discarded" | "returned" | "empty") => void;
  // Send closes the composer at once: `sending` finishes in the background, and
  // `reopen` gives back the email as it was if it fails.
  // `go` sends it (MailApp holds it for the undo-send wait first, lib/undosend.ts); `reopen` is the
  // email as it was at Send, for Undo and for a send that failed.
  onSend: (go: () => Promise<SentInfo>, reopen: () => ComposeState) => void;
  // Send later: closes at once like Send; `go` schedules it for `at`, `reopen` is the email as it was.
  onSchedule: (go: () => Promise<ScheduledInfo>, reopen: () => ComposeState, at: number) => void;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
  // A recipient bubble's "New email": this draft is kept (saved: whether there was anything to keep)
  // and a fresh composer opens to that person.
  onNewEmail: (p: Person, saved: boolean) => void;
  people?: Person[]; // in the conversations on screen, suggested along with the inbox's contacts
};

export function Composer({ initial, from, account, snippets, remindSettings, onClose, onSend, onSchedule, onError, onNotice, onNewEmail, people }: Props) {
  // Every request names this composer's inbox: an agent's draft can be from another inbox than the one open.
  const call = <T,>(path: string, init: RequestInit & { json?: unknown; busy?: boolean } = {}) => api<T>(path, { ...init, headers: account ? { "x-sm-account": account } : undefined });
  const review = initial.review;
  const [sendBackOpen, setSendBackOpen] = useState(false);
  const [to, setToState] = useState<Person[]>(initial.to);
  const [cc, setCcState] = useState<Person[]>(initial.cc);
  const [bcc, setBccState] = useState<Person[]>(initial.bcc);
  // Who To, Cc and Bcc suggest while typing: the inbox's contacts (lib/contacts.ts) and the people on screen.
  const [contacts, setContacts] = useState<Contact[]>([]);
  useEffect(() => {
    let live = true;
    loadContacts(account).then((list) => live && setContacts(list));
    return () => {
      live = false;
    };
  }, [account]);
  const suggestions = useMemo(() => mergeContacts(contacts, people || [], initial.to, initial.cc), [contacts, people, initial.to, initial.cc]);
  // Typed but not yet turned into a bubble; Send and drafts include it.
  const typed = useRef({ to: "", cc: "", bcc: "" });
  const all = (field: "to" | "cc" | "bcc", list: Person[]) => {
    const extra = textToPeople(typed.current[field]).filter((p) => !list.some((x) => x.email === p.email));
    return [...list, ...extra];
  };
  const [showCc, setShowCc] = useState(initial.cc.length > 0 || initial.bcc.length > 0);
  // A bubble dragged (or moved from its card) to another of To, Cc and Bcc.
  const moveTo = (email: string, from: RecipientField, field: RecipientField, index?: number) => {
    const now = { to, cc, bcc };
    const next = moveRecipient(now, email, from, field, index);
    if (next === now) return;
    if (next.to !== to) setToState(next.to);
    if (next.cc !== cc) setCcState(next.cc);
    if (next.bcc !== bcc) setBccState(next.bcc);
    if (field !== "to") setShowCc(true);
    touch();
  };
  const [subject, setSubject] = useState(initial.subject);
  const [track, setTrack] = useState(true);
  const [sending, setSending] = useState(false);
  const [picker, setPicker] = useState<null | { inline: boolean }>(null);
  const [linkBox, setLinkBox] = useState(false);
  // Remind me (⌘⇧H): unset follows the auto reminder rule; the footer says which applies.
  const [remind, setRemind] = useState<RemindChoice | undefined>(undefined);
  const [remindOpen, setRemindOpen] = useState(false);
  // Send later (⌘⇧L): the panel, and the time it had when it was opened from the schedule.
  const [laterOpen, setLaterOpen] = useState(false);
  const [keepAt, setKeepAt] = useState<number | null>(initial.scheduledAt ?? null);
  const [asks, setAsks] = useState(false);
  // Files: kept in a ref (uploads finish after the composer may have closed) and mirrored to state.
  const filesRef = useRef<ComposerFile[]>((initial.attachments || []).map((f) => ({ ...f, status: "ready", loaded: f.size })));
  const [files, setFilesState] = useState<ComposerFile[]>(filesRef.current);
  const setFiles = (fn: (list: ComposerFile[]) => ComposerFile[]) => {
    filesRef.current = fn(filesRef.current);
    setFilesState(filesRef.current);
  };
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const pickInline = useRef(false);
  const draftId = useRef(initial.draftId);
  const snippetIds = useRef<string[]>([]);
  const dirty = useRef(false);
  const body = useRef<HTMLDivElement>(null);
  const savedRange = useRef<Range | null>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  // The inbox's signature, added on Send after the text and shown behind •••.
  // A draft started elsewhere may already carry one in its body; then nothing is added.
  const [signature, setSignature] = useState<string | null>(null);
  const [withSignature, setWithSignature] = useState(true);
  const [signatureOpen, setSignatureOpen] = useState(false);
  const [editingSignature, setEditingSignature] = useState(false);
  const bodyHasSignature = hasSignature(initial.html);
  // Draft for me (⌘J, lib/voice.ts): writes the email in your voice into the body; what's typed there first counts as notes.
  const [drafting, setDrafting] = useState(false);
  // Who is writing it when that takes a while: a worker on an always-on Mac ("Mac mini is writing…").
  const [writer, setWriter] = useState("");
  const [drafted, setDrafted] = useState<null | { unsure: string[]; examples: number; usedVoice: boolean; model: string }>(null);
  const [editingVoice, setEditingVoice] = useState(false);
  // Remember the user's original notes before Draft for me rewrites the body, so quick-refine chips
  // ("Shorter", "Warmer", "More direct") steer the draft cleanly without stacking AI output as notes.
  const draftNotes = useRef("");
  // Guard against accidentally sending an AI draft that still has unfilled [placeholders].
  const [placeholderWarn, setPlaceholderWarn] = useState<null | { items: string[]; markDone?: boolean }>(null);
  useEffect(() => {
    call<InboxSignature>("/api/signature")
      .then((r) => setSignature(r.html))
      .catch(() => setSignature(""));
  }, []);

  useEffect(() => {
    // A reopened draft quotes the sender's HTML and an agent's can be its own: cleaned of anything
    // that runs before it goes into the page (lib/safehtml.ts); the formatting stays.
    if (body.current) body.current.innerHTML = safeHtml(initial.html);
    setAsks(needsFollowUp(body.current?.innerText || ""));
    // Replies start in the body; new mail starts in To.
    if (initial.mode === "reply" || initial.mode === "replyAll" || (initial.mode === "draft" && initial.to.length)) {
      body.current?.focus();
    } else if (initial.mode === "new" && initial.to.length) subjectRef.current?.focus();
    else toRef.current?.focus();
  }, [initial]);

  const payload = useCallback(
    () => ({
      to: all("to", to),
      cc: all("cc", cc),
      bcc: all("bcc", bcc),
      subject,
      html: body.current?.innerHTML || "",
      quoteHtml: initial.quoteHtml,
      threadId: initial.threadId,
      inReplyTo: initial.inReplyTo,
      references: initial.references,
      draftId: draftId.current,
      snippetIds: snippetIds.current,
      track,
      withSignature: withSignature && !bodyHasSignature,
      remind,
      tz: remindSettings.tz,
      attachments: outgoing(body.current?.innerHTML || ""),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [to, cc, bcc, subject, track, initial, withSignature, bodyHasSignature, remind, remindSettings.tz],
  );

  const isEmpty = () => !all("to", to).length && !subject.trim() && !(body.current?.innerText || "").trim() && !filesRef.current.length;

  // Drafts are saved one at a time: a save moves the files into Gmail (new addresses), so the next
  // save or Send must start from what the last one returned.
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const aiDraftRunId = useRef<string | undefined>(undefined);
  const postDraft = (p: ReturnType<typeof payload>) => {
    const run = saving.current.then(async () => {
      // Saving while typing is quiet: no busy envelope.
      const r = await call<{ draftId: string; attachments?: OutgoingFile[] }>("/api/drafts", { method: "POST", json: { ...p, draftId: draftId.current, aiDraftRunId: aiDraftRunId.current, attachments: outgoing(p.html) }, busy: false });
      draftId.current = r.draftId;
      const moved = new Map((r.attachments || []).map((f) => [f.id, f.source]));
      setFiles((list) => list.map((f) => (moved.has(f.id) ? { ...f, source: moved.get(f.id)! } : f)));
    });
    saving.current = run.catch(() => undefined);
    return run;
  };
  const saveDraft = useCallback(async () => {
    if (!dirty.current || isEmpty()) return;
    dirty.current = false;
    await postDraft(payload());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payload]);

  // Autosave a few seconds after typing stops, like a native client.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touch = () => {
    dirty.current = true;
    setAsks(needsFollowUp(body.current?.innerText || ""));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => saveDraft().catch(() => undefined), 4000);
  };
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  // Checks what it can here, then closes at once; MailApp waits out the undo-send time and then sends
  // in the background (files still uploading and a draft save in flight are waited for there). Undo or
  // a failure reopens the email.
  // markDone: ⌘⇧Enter sends and marks done whatever Settings → Inbox says.
  const send = (markDone?: boolean, forcePlaceholders?: boolean) => {
    if (sending) return;
    const first = payload();
    if (!first.to.length && !first.cc.length && !first.bcc.length) return onError("Add a recipient");
    const broken = filesRef.current.find((f) => f.status === "error");
    if (broken) return onError(`${broken.filename} didn't upload. Remove it or attach it again.`);
    if (drafted && !forcePlaceholders) {
      const left = findPlaceholders(body.current?.innerText || "");
      if (left.length) {
        setPlaceholderWarn({ items: left, markDone });
        return;
      }
    }
    setPlaceholderWarn(null);
    setSending(true);
    if (timer.current) clearTimeout(timer.current);
    const reopen = (): ComposeState => ({
      ...initial,
      to: first.to,
      cc: first.cc,
      bcc: first.bcc,
      subject: first.subject,
      html: first.html,
      draftId: draftId.current,
      attachments: filesRef.current.filter((f) => f.status === "ready").map(({ id, filename, mimeType, size, inline, source }) => ({ id, filename, mimeType, size, inline, source })),
    });
    const go = async (): Promise<SentInfo> => {
      await uploadsDone();
      const failed = filesRef.current.find((f) => f.status === "error");
      if (failed) throw new Error(`${failed.filename} didn't upload. Remove it or attach it again.`);
      await saving.current;
      const p = { ...first, draftId: draftId.current, aiDraftRunId: aiDraftRunId.current, attachments: outgoing(first.html), ...(markDone ? { markDone } : {}) };
      if (review) {
        // An agent's draft: sent through its queue item, so it is decided exactly once, with the owner's edits.
        const r = await call<{ item: { status: string; result: { threadId?: string; failed?: { rcpt: string }[]; error?: string; reminder?: ReminderInfo | null; markedDone?: boolean } | null } }>(
          `/api/pending/${review.id}`,
          { method: "POST", json: { decision: "send", mail: p } },
        );
        const res = r.item.result;
        if (r.item.status === "failed") throw new Error(res?.error || `Not sent: ${(res?.failed || []).map((f) => f.rcpt).join(", ")}`);
        if (r.item.status !== "sent") throw new Error(`This draft was already ${r.item.status === "discarded" ? "discarded" : r.item.status}; nothing sent.`);
        return { threadId: res?.threadId, reminder: res?.reminder, failed: res?.failed, markedDone: res?.markedDone };
      }
      // `call` names this composer's inbox, so switching inboxes during the wait can't change the sender.
      return call<SentInfo & { threadId: string }>("/api/send", { method: "POST", json: p });
    };
    onSend(go, reopen);
  };

  // Send later: the same checks as Send, then closes at once; MailApp schedules it in the background
  // (after uploads and a draft save in flight finish) and shows "Scheduled" with Undo.
  const schedule = (at: number) => {
    if (sending) return;
    const first = payload();
    if (!first.to.length && !first.cc.length && !first.bcc.length) return onError("Add a recipient");
    const broken = filesRef.current.find((f) => f.status === "error");
    if (broken) return onError(`${broken.filename} didn't upload. Remove it or attach it again.`);
    setSending(true);
    if (timer.current) clearTimeout(timer.current);
    const reopen = (): ComposeState => ({
      ...initial,
      to: first.to,
      cc: first.cc,
      bcc: first.bcc,
      subject: first.subject,
      html: first.html,
      draftId: draftId.current,
      scheduledAt: undefined,
      attachments: filesRef.current.filter((f) => f.status === "ready").map(({ id, filename, mimeType, size, inline, source }) => ({ id, filename, mimeType, size, inline, source })),
    });
    const go = async (): Promise<ScheduledInfo> => {
      await uploadsDone();
      const failed = filesRef.current.find((f) => f.status === "error");
      if (failed) throw new Error(`${failed.filename} didn't upload. Remove it or attach it again.`);
      await saving.current;
      // An agent's draft is decided as scheduled (it leaves Agent drafts until it goes or is taken off).
      const r = await call<ScheduledInfo>("/api/scheduled", { method: "POST", json: { ...first, draftId: draftId.current, attachments: outgoing(first.html), at, ...(review ? { review: review.id } : {}) } });
      draftId.current = r.draftId;
      return r;
    };
    onSchedule(go, reopen, at);
  };

  // Closes at once; the draft saves in the background, once uploads finish. One opened from the
  // schedule goes back on it for the same time (unless that time passed while it was open).
  const close = () => {
    if (timer.current) clearTimeout(timer.current);
    if (isEmpty()) return onClose("empty");
    if (keepAt) {
      const p = payload();
      const anyone = p.to.length + p.cc.length + p.bcc.length > 0;
      if (keepAt > Date.now() && anyone && !filesRef.current.some((f) => f.status === "error")) return schedule(keepAt);
      onNotice(anyone ? "Its scheduled time passed while it was open: saved to Drafts. Send it or pick a new time." : "Not scheduled (no recipient): saved to Drafts");
    }
    const p = payload();
    onClose("saved");
    uploadsDone()
      .then(() => postDraft(p))
      .catch((e: Error) => onError(`Draft not saved: ${e.message}`));
  };
  const newEmailTo = (p: Person) => {
    const saved = !isEmpty();
    close();
    onNewEmail(p, saved);
  };
  // Esc closes the composer even when the cursor isn't inside it yet (a draft just opened).
  const root = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  const busyRef = useRef(false);
  busyRef.current = !!picker || linkBox || editingSignature || editingVoice || remindOpen || laterOpen || sendBackOpen;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || busyRef.current || root.current?.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);


  const discard = async () => {
    if (timer.current) clearTimeout(timer.current);
    for (const f of filesRef.current) f.abort?.abort();
    dropUploads(filesRef.current.flatMap((f) => (f.source.kind === "upload" && f.source.key ? [f.source.key] : [])));
    await saving.current;
    // An agent's draft is discarded through its queue item (which deletes the Gmail draft).
    if (review) await call(`/api/pending/${review.id}`, { method: "POST", json: { decision: "discard" } }).catch((e: Error) => onError(e.message));
    else if (draftId.current) await call(`/api/drafts/${draftId.current}`, { method: "DELETE" }).catch(() => undefined);
    onClose("discarded");
  };

  // Send back (⌘⇧E): the draft keeps the owner's edits so far, and the agent gets their note.
  const sendBack = async (note: string | null) => {
    setSendBackOpen(false);
    if (note === null || !review) return body.current?.focus();
    if (timer.current) clearTimeout(timer.current);
    try {
      await uploadsDone();
      if (dirty.current && !isEmpty()) await postDraft(payload());
      await saving.current;
      await call(`/api/pending/${review.id}`, { method: "POST", json: { decision: "return", note } });
      onClose("returned");
    } catch (e) {
      onError((e as Error).message);
    }
  };

  // ---------- Files ----------

  // What goes with the email: uploaded files, and pictures still in the text.
  function outgoing(html: string): OutgoingFile[] {
    const used = inlineIds(html);
    return filesRef.current
      .filter((f) => f.status === "ready" && (!f.inline || used.has(f.id)))
      .map(({ id, filename, mimeType, size, inline, source }) => ({ id, filename, mimeType, size, inline, source }));
  }

  const uploadsDone = () => Promise.all(filesRef.current.map((f) => f.done).filter(Boolean));

  // Adds files from the picker, a drop or a paste. Pictures dropped or pasted into the text go in
  // the text (inline); everything else is an attachment.
  const addFiles = (list: File[], inline: boolean) => {
    if (!list.length) return;
    const html = body.current?.innerHTML || "";
    const used = inlineIds(html);
    let total = filesRef.current.filter((f) => f.status !== "error" && (!f.inline || used.has(f.id))).reduce((n, f) => n + f.size, 0);
    const added: ComposerFile[] = [];
    for (const file of list) {
      const over = overLimit(total + file.size);
      if (over) {
        onError(`${file.name}: ${over}`);
        continue;
      }
      total += file.size;
      const asPicture = inline && isImage(file);
      const f: ComposerFile = {
        id: newId(),
        filename: file.name || (asPicture ? "image.png" : "file"),
        mimeType: file.type || "application/octet-stream",
        size: file.size,
        inline: asPicture,
        source: { kind: "upload", key: "" },
        status: "uploading",
        loaded: 0,
        local: isImage(file) ? URL.createObjectURL(file) : undefined,
        abort: new AbortController(),
      };
      if (asPicture) {
        restoreCaret();
        document.execCommand("insertHTML", false, `<img src="${f.local}" data-sm-cid="${f.id}" alt="" style="max-width:100%">`);
        // Chrome copies the text's computed font onto what it inserts; a picture only needs its width.
        body.current?.querySelector(`img[data-sm-cid="${f.id}"]`)?.setAttribute("style", "max-width:100%");
      }
      f.done = uploadFile(file, (loaded) => setFiles((l) => l.map((x) => (x.id === f.id ? { ...x, loaded } : x))), f.abort!.signal).then(
        (source) => {
          setFiles((l) => l.map((x) => (x.id === f.id ? { ...x, source, status: "ready", loaded: x.size, abort: undefined, done: undefined } : x)));
          touch();
        },
        (e: Error) => {
          if (e.name === "AbortError") return;
          setFiles((l) => l.map((x) => (x.id === f.id ? { ...x, status: "error", error: e.message, abort: undefined, done: undefined } : x)));
          onError(`${f.filename} didn't upload: ${e.message}`);
        },
      );
      added.push(f);
    }
    if (added.length) setFiles((l) => [...l, ...added]);
  };

  const removeFile = (id: string) => {
    const f = filesRef.current.find((x) => x.id === id);
    if (!f) return;
    f.abort?.abort();
    if (f.source.kind === "upload" && f.source.key) dropUploads([f.source.key]);
    if (f.local) URL.revokeObjectURL(f.local);
    body.current?.querySelectorAll(`img[data-sm-cid="${CSS.escape(id)}"]`).forEach((img) => img.remove());
    setFiles((l) => l.filter((x) => x.id !== id));
    touch();
  };

  const openFilePicker = (inline = false) => {
    const sel = window.getSelection();
    savedRange.current = sel && sel.rangeCount && body.current?.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    pickInline.current = inline;
    fileInput.current?.click();
  };

  // Pasting a screenshot or a copied file: pictures go in the text, other files attach. Pasting a
  // web address on its own puts it in as a link (lib/autolink.ts); any other text pastes as usual.
  const onPaste = (e: React.ClipboardEvent) => {
    const list = Array.from(e.clipboardData?.files || []);
    if (!list.length) {
      const text = e.clipboardData?.getData("text/plain") || "";
      const href = pastedLink(text);
      if (!href || inLink(window.getSelection()?.anchorNode)) return;
      e.preventDefault();
      document.execCommand("insertHTML", false, linkHtml(text, href));
      touch();
      return;
    }
    e.preventDefault();
    const sel = window.getSelection();
    savedRange.current = sel && sel.rangeCount && body.current?.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    addFiles(list.filter(isImage), true);
    addFiles(list.filter((f) => !isImage(f)), false);
  };

  // Dragging files over the composer shows where they will go; dropping on the text puts pictures
  // in it at the drop point, anywhere else attaches.
  const hasFiles = (e: React.DragEvent | DragEvent) => Array.from(e.dataTransfer?.types || []).includes("Files");
  const onDragOver = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!dragging) setDragging(true);
  };
  const onDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragging(false);
  };
  const onDrop = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const list = Array.from(e.dataTransfer.files || []);
    const intoText = !!body.current && body.current.contains(e.target as Node);
    if (intoText) {
      const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
      const r = doc.caretRangeFromPoint?.(e.clientX, e.clientY);
      savedRange.current = r && body.current!.contains(r.startContainer) ? r : savedRange.current;
    }
    addFiles(list.filter((f) => intoText && isImage(f)), true);
    addFiles(list.filter((f) => !(intoText && isImage(f))), false);
  };

  // Files dropped anywhere on the page while writing attach here instead of opening in the window.
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e) || root.current?.contains(e.target as Node)) return;
      e.preventDefault();
      addFilesRef.current(Array.from(e.dataTransfer?.files || []), false);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);
  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;
  useEffect(() => () => filesRef.current.forEach((f) => f.local && setTimeout(() => URL.revokeObjectURL(f.local!), 60_000)), []);

  const openPicker = (inline: boolean) => {
    const sel = window.getSelection();
    savedRange.current = sel && sel.rangeCount && body.current?.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    setPicker({ inline });
  };

  const restoreCaret = () => {
    body.current?.focus();
    const sel = window.getSelection();
    if (sel && savedRange.current) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    } else if (sel && body.current) {
      const r = document.createRange();
      r.selectNodeContents(body.current);
      r.collapse(false);
      sel.removeAllRanges();
      sel.addRange(r);
    }
  };

  const insertSnippet = (s: Snippet | null, typed: string) => {
    setPicker(null);
    restoreCaret();
    if (!s) {
      // Escaped out of an inline ";" — give the writer back what they typed.
      if (picker?.inline) document.execCommand("insertText", false, `;${typed}`);
      return;
    }
    const first = all("to", to)[0];
    document.execCommand("insertHTML", false, safeHtml(fillVariables(s.bodyHtml, first)));
    if (!subject.trim() && s.subject) setSubject(fillVariables(s.subject, first));
    if (!snippetIds.current.includes(s.id)) snippetIds.current.push(s.id);
    touch();
  };

  // ⌘K with words selected: put a link on them.
  const openLinkBox = () => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed || !body.current?.contains(sel.anchorNode)) {
      onError("Select the words to link first, then press ⌘K");
      return;
    }
    savedRange.current = sel.getRangeAt(0).cloneRange();
    setLinkBox(true);
  };

  const applyLink = (raw: string | null) => {
    setLinkBox(false);
    restoreCaret();
    const url = (raw || "").trim();
    if (!url) return;
    const href = /^(https?:|mailto:|tel:)/i.test(url) ? url : `https://${url}`;
    document.execCommand("createLink", false, href);
    touch();
  };

  const draftingNow = useRef(false);
  // Who writes it, on demand: Claude Code in this Mac app; otherwise the server, which hands it to a
  // worker that is online (then this waits on the job, 50 s per request, up to 3 minutes), uses its API
  // key or the demo's stand-in, or says who could write it.
  type Drafted = { html: string; unsure: string[]; examples: number; usedVoice: boolean; model: string; aiDraftRunId?: string };
  type Job = { status: "waiting" | "running" | "done" | "failed"; result?: Drafted; error?: string };
  type QueuedDraft = { job: string; worker: string; runId: string };
  const waitForWorker = async (job: string, worker: string, aiDraftRunId?: string): Promise<Drafted> => {
    setWriter(worker);
    const until = Date.now() + 3 * 60_000;
    while (Date.now() < until) {
      const j = await call<Job>(`/api/jobs/${encodeURIComponent(job)}?wait=50`);
      if (j.status === "done" && j.result) return { ...j.result, ...(aiDraftRunId ? { aiDraftRunId } : {}) };
      if (j.status === "failed") throw new Error(`${worker} couldn't write it: ${j.error || "it stopped"}`);
    }
    throw new Error(`${worker} is taking over 3 minutes; try again.`);
  };
  const writeDraft = async (ask: Record<string, unknown>): Promise<Drafted> => {
    const claude = desktopClaude();
    if (claude && (await claude.status().catch(() => ({ available: false }))).available) {
      const p = await call<{ system: string; prompt: string; schema: unknown; examples: number; usedVoice: boolean; check?: string }>("/api/voice/draft", { method: "POST", json: { ...ask, action: "prepare" } });
      const out = await claude.draft({ system: p.system, prompt: p.prompt, schema: p.schema });
      if (!out.ok) throw new Error(out.error);
      return call<Drafted>("/api/voice/draft", { method: "POST", json: { action: "finish", draft: out.json, examples: p.examples, usedVoice: p.usedVoice, check: p.check } });
    }
    const r = await call<Drafted | QueuedDraft>("/api/voice/draft", { method: "POST", json: { ...ask, queue: true } });
    return "job" in r ? waitForWorker(r.job, r.worker, r.runId) : r;
  };
  const draftForMe = async (steer?: string) => {
    if (draftingNow.current || sending) return;
    const currentText = (body.current?.innerText || "").trim();
    // On the first draft, remember the owner's raw notes; on a quick refine ("Shorter", "Warmer",
    // "More direct", "Regenerate"), combine their original notes with the steering instruction.
    if (!steer) draftNotes.current = currentText;
    const notes = steer
      ? [draftNotes.current, `Adjustment: ${steer}`].filter(Boolean).join("\n\n")
      : currentText;
    const people = all("to", to);
    if (!initial.threadId && !people.length && !subject.trim() && !notes) return onError("Add who it's to, a subject or a few words to go on first");
    draftingNow.current = true;
    setPlaceholderWarn(null);
    setDrafting(true);
    try {
      const ask = { mode: initial.mode, threadId: initial.threadId, to: people, subject, notes };
      const r = await writeDraft(ask);
      const el = body.current;
      if (!el) return;
      // Replaces the text as one edit, so ⌘Z brings your notes back.
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      const html = safeHtml(r.html);
      if (!document.execCommand("insertHTML", false, html)) el.innerHTML = html;
      aiDraftRunId.current = r.aiDraftRunId;
      setDrafted({ unsure: r.unsure, examples: r.examples, usedVoice: r.usedVoice, model: r.model });
      // Saved as a draft right away: it waits in Drafts until you send it.
      touch();
      if (timer.current) clearTimeout(timer.current);
      await saveDraft().catch(() => undefined);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      draftingNow.current = false;
      setDrafting(false);
      setWriter("");
    }
  };

  useEffect(() => {
    if (initial.autoDraft) draftForMe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const k = keyName(e);
    if (k === "mod+enter") {
      e.preventDefault();
      send();
    } else if (k === "mod+shift+enter") {
      e.preventDefault();
      send(true);
    } else if (k === "escape") {
      e.preventDefault();
      close();
    } else if (k === "mod+k") {
      e.preventDefault();
      if (!linkBox) openLinkBox();
    } else if (k === "mod+shift+h") {
      e.preventDefault();
      setRemindOpen(true);
    } else if (k === "mod+shift+l") {
      e.preventDefault();
      setLaterOpen(true);
    } else if (k === "mod+;") {
      e.preventDefault();
      openPicker(false);
    } else if (k === "mod+shift+u") {
      e.preventDefault();
      openFilePicker();
    } else if (k === "mod+<" || k === "mod+,") {
      if (e.shiftKey) {
        e.preventDefault();
        discard();
      }
    } else if (k === "mod+j") {
      e.preventDefault();
      draftForMe();
    } else if (k === "mod+shift+e" && review) {
      e.preventDefault();
      setSendBackOpen(true);
    }
  };

  // A web address typed (or pasted earlier as text) becomes a link when Enter or Space follows it. The
  // link goes on as one edit (⌘Z takes it off), then Enter or Space carries on as usual after it.
  const linkTyped = () => {
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    if (!sel || !node || !sel.isCollapsed || node.nodeType !== Node.TEXT_NODE || !body.current?.contains(node) || inLink(node)) return;
    const caret = sel.anchorOffset;
    const found = urlBefore((node.textContent || "").slice(0, caret));
    if (!found) return;
    const range = document.createRange();
    range.setStart(node, found.start);
    range.setEnd(node, found.end);
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand("createLink", false, found.href);
    // Back where the cursor was: after the link, or after the punctuation that followed it.
    const a = inLink(window.getSelection()?.anchorNode);
    const back = document.createRange();
    const rest = caret - found.end;
    const next = a?.nextSibling;
    if (a && rest > 0 && next && next.nodeType === Node.TEXT_NODE && (next.textContent || "").length >= rest) back.setStart(next, rest);
    else if (a) back.setStartAfter(a);
    else return;
    back.collapse(true);
    sel.removeAllRanges();
    sel.addRange(back);
  };

  const onBodyKeyDown = (e: React.KeyboardEvent) => {
    if ((e.key === "Enter" || e.key === " ") && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing) linkTyped();
    if (e.key === ";" && !e.metaKey && !e.ctrlKey) {
      // ";" at the start of a word opens the inline snippet search.
      const sel = window.getSelection();
      const node = sel?.anchorNode;
      const before = node && node.nodeType === 3 ? (node.textContent || "").slice(0, sel!.anchorOffset) : "";
      if (!before || /\s$/.test(before)) {
        e.preventDefault();
        openPicker(true);
      }
    }
  };

  // What the footer's Remind me says: your pick, the auto reminder this email will get, or nothing.
  function remindLabel(): string {
    const now = Date.now();
    if (remind && "off" in remind) return "No reminder";
    if (remind) return `${remind.at === null ? "Someday" : whenText(remind.at, now, remindSettings.tz)}${remind.condition === "no_reply" ? " if no reply" : ""}`;
    const auto = remindSettings.auto === "external" ? true : remindSettings.auto === "follow_up" && asks;
    return auto ? `Auto: ${whenText(defaultRemindAt(now, remindSettings), now, remindSettings.tz)}` : "Remind me";
  }

  const title = review ? `${review.agent}'s draft` : initial.mode === "reply" || initial.mode === "replyAll" ? "Reply" : initial.mode === "forward" ? "Forward" : initial.mode === "draft" ? "Draft" : "New Message";

  return (
    <div className={dragging ? "composer dragging" : "composer"} onKeyDown={onKeyDown} ref={root} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <div className="composer-head">
        {/* iPhone: close on the left, Send on the right, in the full-screen composer. */}
        <button className="composer-x" onClick={close} aria-label="Close and keep draft">
          <Icon name="close" size={20} />
        </button>
        <span className="composer-title">
          {title}
          {from && <span className="composer-from"> · from {from}</span>}
        </span>
        <span className="composer-head-actions">
          <button className={track ? "chip on" : "chip"} onClick={() => setTrack((v) => !v)} title="Read status for this email">
            {track ? "Tracking on" : "Tracking off"}
          </button>
          <button className="icon-btn composer-close" onClick={close} title="Close and keep draft (esc)">
            ×
          </button>
          <button className={keepAt ? "composer-later on" : "composer-later"} disabled={sending} onClick={() => setLaterOpen(true)} aria-label="Send later">
            <Icon name="calendar" size={20} />
          </button>
          <button className="composer-send" disabled={sending} onClick={() => send()} aria-label="Send">
            <Icon name="send" size={20} />
          </button>
        </span>
      </div>
      {review && (
        <div className="review-banner">
          <span className="agent-chip">{review.agent}</span>
          <span className="review-text">
            {review.status === "returned"
              ? `You sent this back to ${review.agent}`
              : (review.version || 1) > 1
                ? `v${review.version} · ${review.agent} revised${review.revisedAfter ? ` after your note: “${review.revisedAfter}”` : ""}`
                : `Drafted by ${review.agent}`}
            {review.kind === "send_request" && review.status !== "returned" ? " · wants to send" : ""}
          </span>
          <span className="spacer" />
          <button className="btn small primary" disabled={sending} onClick={() => send()} title="Send (⌘↵)">
            Send
          </button>
          <button className="btn small" onClick={() => setSendBackOpen(true)} title="Send back with a note (⌘⇧E)">
            Send back
          </button>
          <button className="btn small ghost" onClick={discard} title="Discard (⌘⇧,)">
            Discard
          </button>
        </div>
      )}
      <RecipientDrag onMove={moveTo} onStart={() => setShowCc(true)}>
      <div className="field field-recipients" data-drop-field="to">
        <span>To</span>
        <GuestInput
          variant="recipient"
          guests={to}
          onChange={(v) => (setToState(v), touch())}
          suggestions={suggestions}
          placeholder={to.length ? "" : "Name or email"}
          onText={(t) => ((typed.current.to = t), touch())}
          inputRef={toRef}
          onNotice={onNotice}
          onNewEmail={newEmailTo}
          field="to"
        />
        {!showCc && (
          <button className="link-btn" onClick={() => setShowCc(true)}>
            Cc Bcc
          </button>
        )}
      </div>
      {showCc && (
        <>
          <div className="field field-recipients" data-drop-field="cc">
            <span>Cc</span>
            <GuestInput
              variant="recipient"
              guests={cc}
              onChange={(v) => (setCcState(v), touch())}
              suggestions={suggestions}
              placeholder=""
              onText={(t) => ((typed.current.cc = t), touch())}
              onNotice={onNotice}
              onNewEmail={newEmailTo}
              field="cc"
            />
          </div>
          <div className="field field-recipients" data-drop-field="bcc">
            <span>Bcc</span>
            <GuestInput
              variant="recipient"
              guests={bcc}
              onChange={(v) => (setBccState(v), touch())}
              suggestions={suggestions}
              placeholder=""
              onText={(t) => ((typed.current.bcc = t), touch())}
              onNotice={onNotice}
              onNewEmail={newEmailTo}
              field="bcc"
            />
          </div>
        </>
      )}
      </RecipientDrag>
      <label className="field">
        <span>Subject</span>
        <input ref={subjectRef} spellCheck value={subject} onChange={(e) => (setSubject(e.target.value), touch())} />
      </label>
      <div
        className="composer-scroll"
        onMouseDown={(e) => {
          // Clicking the empty space under the text puts the cursor at its end.
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          savedRange.current = null;
          restoreCaret();
        }}
      >
        <div
          ref={body}
          className={drafting ? "composer-body drafting" : "composer-body"}
          contentEditable={!drafting}
          suppressContentEditableWarning
          spellCheck
          onInput={() => {
            if (placeholderWarn) setPlaceholderWarn(null);
            touch();
          }}
          onKeyDown={onBodyKeyDown}
          onPaste={onPaste}
          data-placeholder="Write, type ; for a snippet, or ⌘J to draft it in your voice"
        />
        {drafting && (
          <div className="drafting-overlay" role="status">
            <span className="welcome-pulse" aria-hidden="true" />
            <span>{writer ? `${writer} is writing in your voice…` : "Writing in your voice…"}</span>
          </div>
        )}
        {!bodyHasSignature && signature !== null && (
          <div className="composer-sig">
            {!signature ? (
              <span className="muted">
                No signature for this inbox ·{" "}
                <button className="link-btn" onClick={() => setEditingSignature(true)}>
                  Create one
                </button>
              </span>
            ) : withSignature ? (
              <>
                <button className="sig-dots" onClick={() => setSignatureOpen((v) => !v)} title={signatureOpen ? "Hide signature" : "Show signature (sent with this email)"}>
                  •••
                </button>
                {signatureOpen && (
                  <>
                    <SignaturePreview html={signature} />
                    <span className="sig-actions">
                      <button className="link-btn" onClick={() => setEditingSignature(true)}>
                        Edit signature
                      </button>
                      <button className="link-btn" onClick={() => setWithSignature(false)}>
                        Leave it off this email
                      </button>
                    </span>
                  </>
                )}
              </>
            ) : (
              <button className="link-btn" onClick={() => setWithSignature(true)}>
                Add signature
              </button>
            )}
          </div>
        )}
      </div>
      {files.some((f) => !f.inline) && <FileChips files={files.filter((f) => !f.inline)} account={account} onRemove={removeFile} />}
      {initial.quoteHtml && <div className="composer-quote">Quoted message included</div>}
      {drafted && (
        <div className="drafted-note">
          <div className="drafted-top">
            <Icon name="sparkle" size={13} />
            <span>
              {drafted.model === "demo" ? "Demo voice writer" : `Drafted in your voice by ${drafted.model}`}
              {drafted.usedVoice ? " using your voice guide" : ""}
              {drafted.examples ? ` and ${drafted.examples} past emails` : ""}.
              {drafted.unsure.length > 0 && <span className="drafted-check"> Fill in: {drafted.unsure.join(" · ")}</span>}
            </span>
            <button className="link-btn" onClick={() => setEditingVoice(true)}>
              {drafted.usedVoice ? "Edit voice" : "Add voice"}
            </button>
            <button className="icon-btn" onClick={() => setDrafted(null)} aria-label="Hide">
              ×
            </button>
          </div>
          <div className="drafted-refine">
            <span className="muted">Refine:</span>
            {[
              ["Shorter", "Make it noticeably shorter and tighter."],
              ["Warmer", "Make the tone warmer and friendlier."],
              ["More direct", "Make it more direct and crisp."],
              ["Regenerate", "Write a fresh alternative version."],
            ].map(([label, steer]) => (
              <button key={label} type="button" className="refine-chip" disabled={drafting} onClick={() => draftForMe(steer)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {placeholderWarn && (
        <div className="composer-placeholder-warn" role="alert">
          <span>
            Unfilled placeholder{placeholderWarn.items.length > 1 ? "s" : ""}: <strong>{placeholderWarn.items.join(" · ")}</strong>
          </span>
          <span className="spacer" />
          <button className="btn ghost" onClick={() => (setPlaceholderWarn(null), body.current?.focus())}>
            Review
          </button>
          <button className="btn primary" onClick={() => send(placeholderWarn.markDone, true)}>
            Send anyway
          </button>
        </div>
      )}
      {keepAt && (
        <div className="composer-scheduled">
          <Icon name="clock" size={13} />
          <span>Scheduled for {sendTimeText(keepAt, Date.now(), remindSettings.tz)}. Closing keeps it scheduled.</span>
          <span className="spacer" />
          <button className="link-btn" onClick={() => setLaterOpen(true)}>
            Change time
          </button>
          <button className="link-btn" onClick={() => (setKeepAt(null), onNotice(review ? `Not scheduled: it waits in Agent drafts until you send it` : "Not scheduled: it stays in Drafts until you send it"))}>
            Don&apos;t schedule
          </button>
        </div>
      )}
      <div className="composer-foot">
        <span className="send-group split">
          <button className="btn primary" disabled={sending} onClick={() => send()}>
            {sending ? "Sending…" : "Send"} <kbd>⌘</kbd>
            <kbd>↵</kbd>
          </button>
          {/* Send later (⌘⇧L): pick a day and time; an agent's draft too. */}
          <button className={keepAt ? "btn primary later-btn on" : "btn primary later-btn"} disabled={sending} onClick={() => setLaterOpen(true)} title="Send later: pick a day and time (⌘⇧L)" aria-label="Send later">
            <Icon name="calendar" size={15} />
          </button>
        </span>
        <button className="btn" onClick={() => openPicker(false)}>
          Snippet <kbd>⌘</kbd>
          <kbd>;</kbd>
        </button>
        <button className={drafting ? "btn draft-btn busy" : "btn draft-btn"} disabled={drafting} onClick={() => draftForMe()} title="Write this in your voice (⌘J). Text already here counts as notes.">
          <Icon name="sparkle" size={14} /> {drafting ? (writer ? `${writer} is writing…` : "Writing…") : <>Draft<span className="long"> for me</span></>}
        </button>
        <button className={remind && !("off" in remind) ? "btn remind-btn on" : "btn remind-btn"} onClick={() => setRemindOpen(true)} title="Remind me if no reply (⌘⇧H)">
          <Icon name="clock" size={14} /> {remindLabel()}
        </button>
        <span className="spacer" />
        <button className="icon-btn attach-btn" onClick={() => openFilePicker()} title="Attach files (⌘⇧U)" aria-label="Attach files">
          <Icon name="paperclip" size={17} />
        </button>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            addFiles(Array.from(e.target.files || []), pickInline.current);
            e.target.value = "";
            body.current?.focus();
          }}
        />
        <button className="btn ghost" onClick={discard} title="Discard draft (⌘⇧,)">
          Discard
        </button>
      </div>
      {editingSignature && (
        <SignatureEditor
          account={account}
          onClose={(saved) => {
            setEditingSignature(false);
            if (saved) {
              setSignature(saved.html);
              setWithSignature(true);
              setSignatureOpen(!!saved.html);
            }
            body.current?.focus();
          }}
        />
      )}
      {editingVoice && (
        <VoiceEditor
          account={account}
          onClose={() => {
            setEditingVoice(false);
            body.current?.focus();
          }}
        />
      )}
      {remindOpen && (
        <RemindPanel
          settings={remindSettings}
          condition={remind && !("off" in remind) ? remind.condition : remindSettings.condition}
          draft
          onPick={(at, condition) => {
            setRemind({ at, condition });
            setRemindOpen(false);
            body.current?.focus();
          }}
          onRemove={() => {
            setRemind({ off: true });
            setRemindOpen(false);
            body.current?.focus();
          }}
          onClose={() => {
            setRemindOpen(false);
            body.current?.focus();
          }}
        />
      )}
      {laterOpen && (
        <SendLaterPanel
          tz={remindSettings.tz}
          current={keepAt}
          onPick={(at) => {
            setLaterOpen(false);
            schedule(at);
          }}
          onClose={() => {
            setLaterOpen(false);
            body.current?.focus();
          }}
        />
      )}
      {dragging && <div className="composer-drop">Drop files to attach · pictures dropped on the text go in it</div>}
      {picker && <SnippetPicker snippets={snippets} onPick={insertSnippet} />}
      {sendBackOpen && review && <SendBackBox agent={review.agent} onDone={sendBack} />}
      {linkBox && <LinkBox onDone={applyLink} />}
    </div>
  );
}

// Attached files under the text: type, name, size (or upload progress) and remove, as
// cards. A picture shows its thumbnail.
function FileChips({ files, account, onRemove }: { files: ComposerFile[]; account: string; onRemove: (id: string) => void }) {
  return (
    <div className="composer-files">
      {files.map((f) => {
        const kind = fileKind(f.filename, f.mimeType);
        const pct = f.size ? Math.min(100, Math.round((f.loaded / f.size) * 100)) : 0;
        const ext = (f.filename.split(".").pop() || "").toUpperCase();
        // A picture shows itself: the picked file, or the forwarded email's copy.
        const thumb = kind !== "image" ? "" : f.local || (f.source.kind === "gmail" ? attachmentUrl(account, f.source.messageId, f.source.partId) : "");
        return (
          <div key={f.id} className={`attachment file-chip ${f.status}`} title={f.error || f.filename}>
            <span className={`file-icon k-${kind}`}>{thumb ? <img src={thumb} alt="" /> : ext && ext.length <= 4 && ext !== f.filename.toUpperCase() ? ext : kind.toUpperCase().slice(0, 4)}</span>
            <span className="attachment-text">
              <span className="attachment-name">{f.filename}</span>
              <span className="attachment-size">{f.status === "uploading" ? `Uploading… ${pct}%` : f.status === "error" ? "Didn't upload" : formatSize(f.size)}</span>
            </span>
            <button className="file-chip-x" onClick={() => onRemove(f.id)} title="Remove" aria-label={`Remove ${f.filename}`}>
              <Icon name="close" size={13} />
            </button>
            {f.status === "uploading" && <span className="file-chip-bar" style={{ width: `${pct}%` }} />}
          </div>
        );
      })}
    </div>
  );
}

// The signature as it will look, in a frame with scripts off (it is email HTML).
function SignaturePreview({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(60);
  const doc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>body{margin:0;display:flow-root;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;color:#1d1d1f}img{max-width:100%;height:auto}</style></head><body>${html}</body></html>`;
  return (
    <iframe
      ref={ref}
      className="sig-preview"
      sandbox="allow-same-origin allow-popups"
      srcDoc={doc}
      style={{ height }}
      title="Signature"
      onLoad={() => setHeight(Math.max(24, (ref.current?.contentDocument?.body.scrollHeight || 40) + 4))}
    />
  );
}

function SnippetPicker({ snippets, onPick }: { snippets: Snippet[]; onPick: (s: Snippet | null, typed: string) => void }) {
  const [query, setQuery] = useState("");
  const [idx, setIdx] = useState(0);
  const list = useMemo(() => {
    const ql = query.toLowerCase();
    return snippets.filter((s) => !ql || s.name.toLowerCase().includes(ql) || s.subject.toLowerCase().includes(ql)).slice(0, 12);
  }, [snippets, query]);
  return (
    <div className="picker" onKeyDown={(e) => e.stopPropagation()}>
      <input
        autoFocus
        placeholder="Search snippets"
        value={query}
        onChange={(e) => (setQuery(e.target.value), setIdx(0))}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") (e.preventDefault(), setIdx((i) => Math.min(i + 1, list.length - 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setIdx((i) => Math.max(i - 1, 0)));
          else if (e.key === "Enter") (e.preventDefault(), onPick(list[idx] || null, query));
          else if (e.key === "Escape") (e.preventDefault(), onPick(null, query));
        }}
      />
      <div className="picker-list">
        {list.length === 0 && <div className="picker-empty">No snippets match. Create them under Snippets (G then ;).</div>}
        {list.map((s, i) => (
          <button key={s.id} className={i === idx ? "picker-item active" : "picker-item"} onMouseEnter={() => setIdx(i)} onClick={() => onPick(s, query)}>
            <strong>{s.name}</strong>
            <span>{(s.subject ? `${s.subject} — ` : "") + s.bodyHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 90)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// The link the node sits in, if any.
function inLink(node: Node | null | undefined): HTMLAnchorElement | null {
  const el = node ? (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement) : null;
  return el?.closest("a") || null;
}

function LinkBox({ onDone }: { onDone: (url: string | null) => void }) {
  const [url, setUrl] = useState("");
  return (
    <div className="picker link-box" onKeyDown={(e) => e.stopPropagation()}>
      <input
        autoFocus
        placeholder="Paste a link, then press Enter"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.preventDefault(), onDone(url));
          else if (e.key === "Escape") (e.preventDefault(), onDone(null));
        }}
      />
    </div>
  );
}
