import type { Message, Person } from "./types.ts";

type Headers = Pick<Message, "from" | "replyTo" | "to" | "cc" | "bcc">;

// Stay within one message. Never fill in missing headers from other messages or tracking data.
export function addressGroups(m: Headers) {
  const groups: [string, Person[]][] = [
    ["From", [m.from]],
    ["Reply-To", m.replyTo ?? []],
    ["To", m.to],
    ["Cc", m.cc],
    ["Bcc", m.bcc ?? []],
  ];
  return groups.filter(([, people]) => people.length);
}

// Keep blind copies separate, even when the reader has a Bcc header.
export function publicRecipients(m: Pick<Message, "to" | "cc">): string[] {
  const seen = new Set<string>();
  const emails: string[] = [];
  for (const { email } of [...m.to, ...m.cc]) {
    const key = email.toLowerCase();
    if (email && !seen.has(key)) emails.push(email);
    seen.add(key);
  }
  return emails;
}
