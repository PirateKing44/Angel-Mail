import { apiError, currentEmail } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { validOutgoing } from "@/lib/compose.ts";
import { saveAsDraft } from "@/lib/savedraft.ts";

export const maxDuration = 120;

// Saves the composer as a Gmail draft, files included. Gmail now holds the files, so uploads are
// dropped and the composer gets back where each file lives in the saved draft (lib/savedraft.ts).
export async function POST(req: Request) {
  try {
    const mail = validOutgoing(await req.json());
    const owner = (await currentEmail()) || undefined;
    return Response.json(await saveAsDraft(await mailbox(), owner, mail));
  } catch (e) {
    return apiError(e);
  }
}
