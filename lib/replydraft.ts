import "server-only";
import { mimeFor } from "./compose.ts";
import { linkify } from "./tracking.ts";
import { createPending } from "./pending.ts";
import type { MailProvider } from "./mail.ts";
import type { OutgoingMail, Person, Thread } from "./types.ts";

// A reply written by an agent, as a Gmail draft in the owner's review queue (Agent drafts). Shared by
// create_draft (lib/agent.ts) and approved Reply items in Agent proposals (lib/proposals.ts). Never sends.

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function textToHtml(text: string): string {
  return linkify(
    text
      .split(/\n{2,}/)
      .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
      .join(""),
  );
}

export function replyFields(thread: Thread, me: string, all: boolean): Partial<OutgoingMail> {
  const msgs = thread.messages;
  const real = msgs.filter((x) => !x.reminderNote); // never answer another app's reminder note
  const m = [...real].reverse().find((x) => !x.fromMe) || real[real.length - 1] || msgs[msgs.length - 1];
  if (!m) return {};
  const notMe = (p: Person) => p.email.toLowerCase() !== me.toLowerCase();
  const to = m.fromMe ? m.to : [m.from];
  const cc = all ? [...(m.fromMe ? [] : m.to), ...m.cc].filter(notMe).filter((p) => !to.some((x) => x.email === p.email)) : [];
  return {
    to,
    cc,
    subject: /^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}`,
    threadId: thread.id,
    inReplyTo: m.messageIdHeader,
    references: [m.references, m.messageIdHeader].filter(Boolean).join(" "),
    quoteHtml: `<br><div class="gmail_quote">On ${esc(new Date(m.date).toUTCString())}, ${esc(m.from.name || m.from.email)} &lt;${esc(m.from.email)}&gt; wrote:<blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${m.html}</blockquote></div>`,
  };
}

// Saves `body` as a reply in `threadId` and queues it in Agent drafts under `label`. Returns the review id.
export async function saveReplyDraft(
  owner: string,
  box: MailProvider,
  threadId: string,
  body: string,
  agent: { label: string; tokenId?: string | null },
): Promise<{ reviewId: string; draftId: string }> {
  const me = await box.me();
  const r = replyFields(await box.thread(threadId), me.email, false);
  const mail: OutgoingMail = { to: r.to || [], cc: [], bcc: [], subject: r.subject || "", html: textToHtml(body), snippetIds: [], track: true, ...r };
  const saved = await box.saveDraft(mimeFor(me, mail, { files: [] }), threadId);
  const reviewId = await createPending(owner, me.email, { ...mail, draftId: saved.draftId, attachments: [] }, agent.label, {
    kind: "draft",
    tokenId: agent.tokenId || undefined,
    draftId: saved.draftId,
    threadId: saved.threadId || threadId,
  });
  return { reviewId, draftId: saved.draftId };
}
