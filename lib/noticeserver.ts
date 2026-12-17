import "server-only";
import { q } from "./db.ts";
import { isDemo } from "./auth.ts";
import { log } from "./log.ts";
import { edition } from "./editionserver.ts";
import { providerStates } from "./aikeys.ts";
import { withoutEnvKey } from "./ai.ts";
import { listWorkers } from "./workers.ts";
import { listTokens } from "./tokens.ts";
import { routingFor } from "./skillhost.ts";
import type { Notice } from "./edition.ts";
import { brokenKey, isShut, MERGE_SETTING_SQL, SHUT } from "./keytrouble.ts";

// The one notice over the app (/api/me `notice`), if any and not closed: the edition's words about a key
// that stopped working, or (a server of one's own) no AI at all.
export async function noticeFor(owner: string): Promise<Notice | null> {
  try {
    const [row, all, routing] = await Promise.all([q<{ settings: unknown }>("select settings from mail_settings where owner_email = $1", [owner]), providerStates(owner), routingFor(owner)]);
    const raw = row[0]?.settings;
    const settings = typeof raw === "string" ? JSON.parse(raw) : raw;
    const states = routing.envKeys ? all : all.map(withoutEnvKey);
    const noAi = !isDemo() && !states.some((s) => s.set) && !(await listWorkers(owner)).length && !(await listTokens(owner)).length;
    const n = await edition().notice(owner, { broken: brokenKey(settings, states), noAi });
    return n && !isShut(settings, n.id) ? n : null;
  } catch (e) {
    log.warn("notice", { error: e instanceof Error ? e.message.slice(0, 160) : String(e) });
    return null;
  }
}

export const shutNotice = (owner: string, id: string) => q(MERGE_SETTING_SQL, [owner, SHUT, JSON.stringify({ [id]: true })]);
