import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isDemoEnv } from "./config.ts";
import { PUBLIC_DEMO_OFF, publicDemo } from "./publicdemo.ts";

// Fetching pages named in emails (unsubscribe links) without letting an email point the server at
// anything internal. Unit-tested.

// The server only opens public https addresses: no internal networks, metadata endpoints or
// localhost, checked again on every redirect.
export function privateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  // IPv6, read as its eight 16-bit groups, so every spelling of one address is judged the same:
  // "::ffff:127.0.0.1" and "::ffff:7f00:1" (how URL writes it) alike (SEC.2). An IPv4 address carried
  // inside one (mapped, compatible, NAT64, 6to4) is judged as that IPv4 address.
  const g = ipv6Groups(ip);
  if (!g) return true;
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (zeros(5) && g[5] === 0xffff) return privateAddress(v4(g[6], g[7])); // ::ffff:a.b.c.d
  if (zeros(4) && g[4] === 0xffff && g[5] === 0) return privateAddress(v4(g[6], g[7])); // ::ffff:0:a.b.c.d
  if (zeros(6)) return true; // ::, ::1 and the old IPv4-compatible ::a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b) return g[2] !== 0 || privateAddress(v4(g[6], g[7])); // NAT64; 64:ff9b:1::/48 is local
  if (g[0] === 0x2002) return privateAddress(v4(g[1], g[2])); // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true; // documentation
  if (g[0] === 0 && g[1] === 0) return true; // the rest of ::/32
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64, discard
  return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 || (g[0] & 0xff00) === 0xff00;
}

// An IPv6 address as eight numbers, or null when it isn't one.
export function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const dotted = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    if (isIP(dotted[2]) !== 4) return null;
    const [a, b, c, d] = dotted[2].split(".").map(Number);
    s = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const all = [...head, ...Array<string>(fill).fill("0"), ...tail];
  if (all.length !== 8 || all.some((x) => !/^[0-9a-f]{1,4}$/.test(x))) return null;
  return all.map((x) => parseInt(x, 16));
}

export async function assertPublic(url: URL, what = "unsubscribe") {
  // The public demo fetches nothing from outside (lib/publicdemo.ts).
  if (publicDemo(process.env, isDemoEnv(process.env)).on) throw new Error(PUBLIC_DEMO_OFF.fetch);
  if (url.protocol !== "https:") throw new Error(`Only https ${what} links are opened.`);
  if (url.username || url.password) throw new Error(`The ${what} link carries credentials; not opened.`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => privateAddress(a.address))) throw new Error(`${host} is not a public address; not opened.`);
}

// `what` names the link in the refusal ("unsubscribe", "alert webhook").
export async function safeFetch(raw: string, init: RequestInit = {}, what = "unsubscribe"): Promise<{ status: number; html: string; finalUrl: string }> {
  let url = new URL(raw);
  let method = init.method || "GET";
  let body = init.body;
  for (let hop = 0; hop < 6; hop++) {
    await assertPublic(url, what);
    const r = await fetch(url, {
      ...init,
      method,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(12_000),
      headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AngelMail-Unsubscribe/1.0", accept: "text/html,*/*", ...(init.headers || {}) },
    });
    const loc = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && loc) {
      url = new URL(loc, url);
      if (r.status === 303 || ((r.status === 301 || r.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      continue;
    }
    const text = (await r.text()).slice(0, 300_000);
    return { status: r.status, html: text, finalUrl: url.toString() };
  }
  throw new Error("Too many redirects.");
}


// A file named by an agent (MCP attachments): public https only, rechecked on every redirect, and
// never more than `max` bytes read.
export async function safeFetchFile(raw: string, max: number): Promise<{ data: Uint8Array; contentType: string; finalUrl: string }> {
  let url = new URL(raw);
  for (let hop = 0; hop < 6; hop++) {
    await assertPublic(url, "file");
    const r = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { "user-agent": "AngelMail-Attach/1.0" } });
    const loc = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && loc) {
      url = new URL(loc, url);
      continue;
    }
    if (!r.ok) throw new Error(`Couldn't download ${url.hostname}${url.pathname} (HTTP ${r.status})`);
    if (Number(r.headers.get("content-length") || 0) > max) throw new Error("File is over 25 MB");
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = r.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel();
        throw new Error("File is over 25 MB");
      }
      chunks.push(value);
    }
    const data = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) (data.set(c, at), (at += c.byteLength));
    return { data, contentType: (r.headers.get("content-type") || "").split(";")[0].trim(), finalUrl: url.toString() };
  }
  throw new Error("Too many redirects.");
}
