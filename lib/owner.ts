import "server-only";
import { config } from "./config.ts";
import { isDemo } from "./auth.ts";
import { accountName } from "./google.ts";
import { mailboxFor } from "./mail.ts";
import { APP_NAME, capital, ownerLabel, type Names } from "./brand.ts";

// How the product names its owner (roadmap F.2): owner.displayName in angel.config.ts, else the
// first name on the signed-in Google profile (google_accounts.name, written at sign-in; the demo
// mailbox's persona in demo mode), else "the owner". lib/brand.ts ownerLabel decides, tested.
export async function ownerName(owner: string): Promise<string> {
  const set = config().owner.displayName;
  if (set) return set;
  const profile = isDemo()
    ? await mailboxFor(owner).then((b) => b.me()).then((m) => m.name).catch(() => "")
    : await accountName(owner).catch(() => "");
  return ownerLabel(null, profile);
}

// Who decided a proposal item, as stored in decided_by: the owner's name, "(iPhone)" from the app.
// With no config this is the profile's first name, "Jane" / "Jane (iPhone)", as before F.2.
export async function decidedBy(owner: string, via?: string | null): Promise<string> {
  const name = capital(await ownerName(owner));
  return via === "iphone" ? `${name} (iPhone)` : name;
}

// The names agent text is filled with (lib/brand.ts fill).
export async function namesFor(owner: string): Promise<Names> {
  return { owner: await ownerName(owner), app: APP_NAME };
}
