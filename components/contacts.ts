"use client";
import { api } from "./api.ts";
import type { Contact } from "@/lib/contacts.ts";

// Recipient suggestions per inbox (app/api/contacts), fetched once when a composer opens and kept
// for ten minutes; a failure just means no suggestions from the study this time.
const FRESH_MS = 10 * 60_000;
const cache = new Map<string, { at: number; list: Promise<Contact[]> }>();

export function loadContacts(account: string): Promise<Contact[]> {
  const key = account.toLowerCase();
  const had = cache.get(key);
  if (had && Date.now() - had.at < FRESH_MS) return had.list;
  const list = api<{ contacts: Contact[] }>("/api/contacts", { busy: false, headers: account ? { "x-sm-account": account } : undefined })
    .then((r) => r.contacts || [])
    .catch(() => {
      cache.delete(key);
      return [];
    });
  cache.set(key, { at: Date.now(), list });
  return list;
}
