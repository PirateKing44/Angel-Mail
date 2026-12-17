import { AsyncLocalStorage } from "node:async_hooks";
import type { DbScope } from "./tenancy.ts";

// Which account a database statement is for (roadmap F.4, lib/tenancy.ts), carried through async
// calls so that callers of q() don't pass it. Only multi mode reads it (lib/db.ts); in single mode
// these wrappers just run the function. A request signed in with a session needs nothing here: q()
// takes the account from the session (lib/tenants.ts requestScope). Everything else names its scope:
// - withAccount(id, fn): an agent's token, a worker, an OAuth grant, one owner's row in a cron;
// - asSystem(why, fn): work across accounts (crons and the scheduler, the tracking pixel's lookup,
//   finding a token by its hash, rate limits, migrations' callers). It sees every row, and a row it
//   adds must name its account.
// Kept on globalThis so every route bundle and a reloaded dev server share one store.

const g = globalThis as unknown as { __smScope?: AsyncLocalStorage<DbScope> };
const store = (g.__smScope ??= new AsyncLocalStorage<DbScope>());

export function withAccount<T>(account: string, fn: () => Promise<T>): Promise<T> {
  return store.run({ account }, fn);
}

export function asSystem<T>(why: string, fn: () => Promise<T>): Promise<T> {
  return store.run({ system: why }, fn);
}

// The scope named by an enclosing withAccount / asSystem, if any.
export const namedScope = (): DbScope | undefined => store.getStore();
