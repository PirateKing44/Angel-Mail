import "server-only";
import { q } from "./db.ts";
import { cleanMailSettings, type MailSettings } from "./inboxrules.ts";

// Settings → Inbox (lib/inboxrules.ts), one row per owner for all their inboxes.
export async function getMailSettings(owner: string): Promise<MailSettings> {
  const rows = await q<{ settings: unknown }>("select settings from mail_settings where owner_email = $1", [owner]);
  const raw = rows[0]?.settings;
  return cleanMailSettings(typeof raw === "string" ? JSON.parse(raw) : raw);
}

// Merged, not replaced: the row also holds which key failed and which notices were closed (lib/keytrouble.ts).
export async function saveMailSettings(owner: string, s: MailSettings): Promise<MailSettings> {
  const clean = cleanMailSettings(s);
  await q(
    `insert into mail_settings (owner_email, settings) values ($1, $2::jsonb)
     on conflict (owner_email) do update set settings = mail_settings.settings || excluded.settings, updated_at = now()`,
    [owner, JSON.stringify(clean)],
  );
  return clean;
}
