// When a key of the owner's own stops working, they are told once, with two ways on (M4.11,
// 2026-11-29): re-add the key, or our AI (the hosted plan on a server of their own; on the hosted one our
// AI already covers). Pure, tested in test/keytrouble.test.ts; lib/noticeserver.ts runs it.

import type { ProviderState } from "./ai.ts";

export type Trouble = "refused" | "credit";

// Is it the key (refused, or out of credit)? A busy or broken provider, a wrong model, a network error
// isn't: those pass by themselves and say nothing about the key.
export function keyTrouble(e: unknown): Trouble | null {
  const status = Number((e as { status?: unknown })?.status) || 0;
  const msg = String((e as { message?: unknown })?.message || "");
  if (status === 402 || /credit balance is too low|exceeded your current quota|insufficient[_ ](quota|credits?|funds|balance)/i.test(msg)) return "credit";
  if (status === 401) return "refused";
  if ((status === 400 || status === 403) && /api.?key/i.test(msg)) return "refused";
  return null;
}

// Kept in the owner's mail_settings row beside the Inbox settings (no table of its own): which connection's
// key failed, with its last four characters, so a new key is never blamed for the old one; and the
// notices they closed. Each is one statement. $1 owner, $2 the key in settings, $3 { … } merged into it.
export const MERGE_SETTING_SQL = `insert into mail_settings (owner_email, settings) values ($1, jsonb_build_object($2::text, $3::jsonb))
  on conflict (owner_email) do update set updated_at = now(),
    settings = mail_settings.settings || jsonb_build_object($2::text, coalesce(mail_settings.settings -> $2::text, '{}'::jsonb) || $3::jsonb)`;
// $1 owner, $2 the key in settings, $3 the entry that goes.
export const DROP_SETTING_SQL = `update mail_settings set settings = settings #- array[$2::text, $3::text]
  where owner_email = $1 and settings -> $2::text ->> $3::text is not null`;
export const TROUBLE = "keyTrouble";
export const SHUT = "noticeShut";

export type Broken = { id: string; name: string; last4: string; why: Trouble };

// The first connection whose key, the one in use now, last failed.
export function brokenKey(settings: unknown, states: Pick<ProviderState, "id" | "name" | "set" | "last4">[]): Broken | null {
  const all = ((settings as Record<string, unknown> | null)?.[TROUBLE] || {}) as Record<string, { why?: unknown; last4?: unknown } | undefined>;
  for (const s of states) {
    const t = all[s.id];
    if (s.set && t && t.last4 === s.last4 && (t.why === "refused" || t.why === "credit")) return { id: s.id, name: s.name, last4: s.last4, why: t.why };
  }
  return null;
}

export const isShut = (settings: unknown, id: string): boolean => !!((settings as Record<string, unknown> | null)?.[SHUT] as Record<string, unknown> | undefined)?.[id];

// A new key, or the same one failing in another way, is a new notice.
export const brokenId = (b: Broken) => `key-${b.id}-${b.last4}-${b.why}`;
export const brokenText = (b: Broken) => `Your ${b.name} key ${b.why === "credit" ? "is out of credit" : "stopped working"}`;
