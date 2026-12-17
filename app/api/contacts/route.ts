import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { senderHabits } from "@/lib/learning.ts";
import { contactsFromHabits } from "@/lib/contacts.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// Recipient suggestions for the inbox in x-sm-account: the people the mailbox study found
// (`sender_habits`), ranked by how much the owner writes with them (lib/contacts.ts). Names and
// addresses only; the composer matches what is typed against this list in the browser.
export async function GET() {
  try {
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    const box = await mailbox();
    const account = (await box.me()).email.toLowerCase();
    const contacts = contactsFromHabits(await senderHabits(owner, account), Date.now()).map(({ name, email, score }) => ({ name, email, score }));
    return Response.json({ account, contacts }, { headers: { "cache-control": "private, no-store" } });
  } catch (e) {
    return apiError(e);
  }
}
