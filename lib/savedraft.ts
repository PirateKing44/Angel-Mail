import "server-only";
import { mimeFor } from "./compose.ts";
import { loadFiles } from "./outfiles.ts";
import { deleteUploads } from "./uploads.ts";
import type { MailProvider } from "./mail.ts";
import type { OutgoingFile } from "./attachments.ts";
import type { OutgoingMail } from "./types.ts";
import { recordDraftSaved } from "./draftreceipts.ts";

export type SavedDraft = { draftId: string; messageId: string; threadId?: string; attachments: OutgoingFile[] };

// Saves an email as a Gmail draft, files included (the composer's autosave, and Send later). Gmail
// then holds the files, so uploads are dropped and the caller gets back where each file lives in the
// saved draft: pictures match by Content-ID (the composer's id), the rest in order. Ids stay the same.
export async function saveAsDraft(box: MailProvider, owner: string | undefined, mail: OutgoingMail): Promise<SavedDraft> {
  const loaded = await loadFiles(box, owner, mail);
  const me = await box.me();
  const saved = await box.saveDraft(mimeFor(me, loaded.mail, { files: loaded.files }), mail.threadId, mail.draftId);
  if (owner) await recordDraftSaved(owner, me.email.toLowerCase(), mail.aiDraftRunId, saved.draftId);
  if (!mail.attachments?.length) return { ...saved, attachments: [] };
  const inDraft = (await box.getDraft(saved.draftId)).attachments;
  const plain = inDraft.filter((f) => !f.inline);
  let n = 0;
  const attachments = loaded.mail.attachments!.flatMap((f) => {
    const hit = f.inline ? inDraft.find((d) => d.inline && d.id === f.id) : plain[n++];
    return hit ? [{ ...f, source: hit.source }] : [];
  });
  if (owner) await deleteUploads(owner, loaded.uploads);
  return { ...saved, attachments };
}
