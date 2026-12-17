import type { Person } from "@/lib/types.ts";

export function listDate(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: "short", day: "numeric" }).toUpperCase();
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: "2-digit" });
}

// "Tue Oct 06, 6:33 PM" — the format the read-status card uses.
export function openDate(ms: number): string {
  const d = new Date(ms);
  const day = d.toLocaleDateString("en-US", { weekday: "short" });
  const mon = d.toLocaleDateString("en-US", { month: "short" });
  const dd = String(d.getDate()).padStart(2, "0");
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${day} ${mon} ${dd}, ${time}`;
}

export function name(p: Person): string {
  return p.name || p.email.split("@")[0];
}

export function participantsLine(ps: Person[]): string {
  if (!ps.length) return "";
  if (ps.length === 1) return name(ps[0]);
  return ps
    .slice(0, 3)
    .map((p) => (p.name === "me" ? "me" : name(p).split(/\s+/)[0]))
    .join(", ");
}

export function peopleToText(ps: Person[]): string {
  return ps.map((p) => (p.name ? `${p.name} <${p.email}>` : p.email)).join(", ");
}

export function textToPeople(s: string): Person[] {
  return s
    .split(/[,;\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const m = x.match(/^"?([^"<]*?)"?\s*<([^>]+)>$/);
      return m ? { name: m[1].trim(), email: m[2].trim() } : { name: "", email: x };
    });
}

const ordinal = (n: number) => `${n}${["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10 < 4 ? n % 10 : 0] || "th"}`;

// The date heading a conversation sits under in the list: nothing for
// today, then "Yesterday", then "October 13th" (with the year once it isn't this year).
export function dayHeading(ms: number, now = new Date()): string {
  const d = new Date(ms);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(now) - start(d)) / 86_400_000);
  if (days <= 0) return "";
  if (days === 1) return "Yesterday";
  const md = `${d.toLocaleDateString("en-US", { month: "long" })} ${ordinal(d.getDate())}`;
  return d.getFullYear() === now.getFullYear() ? md : `${md}, ${d.getFullYear()}`;
}
