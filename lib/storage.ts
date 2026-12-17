import { createHash, randomBytes } from "node:crypto";
import { AwsV4Signer } from "aws4fetch";
import { safeFilename } from "./attachments.ts";

// The storage port for composer uploads (docs/ROADMAP.md 4, F.7). Files picked in the composer wait
// in one of three stores until the email is sent or saved as a draft:
// - local: a folder next to the database (lib/localstore.ts), for a laptop, Docker or the demo;
// - s3: any S3-compatible bucket (AWS S3, Cloudflare R2, MinIO), here;
// - vercel-blob: a private Vercel Blob store (lib/uploads.ts), what the production deployment runs on.
// lib/uploads.ts picks one at boot and every caller goes through it. The browser never learns which
// store it is beyond what the handshake (GET /api/uploads) tells it: Blob's own client upload, or a
// plain request to `upload` (a presigned PUT for S3, a POST to the server for local).
//
// Pure apart from the S3 adapter's injected fetch, and tested (test/storage.test.ts).

export const STORAGE_KINDS = ["local", "s3", "vercel-blob"] as const;
export type StorageKind = (typeof STORAGE_KINDS)[number];

// Where the browser sends the file. Headers are the exact ones it must send (signed, for S3).
export type UploadTarget = { method: "PUT" | "POST"; url: string; headers: Record<string, string> };

// What the composer says about a file before uploading it.
export type FileFacts = { name: string; size: number; type: string };

export interface Storage {
  readonly kind: StorageKind;
  // Where the browser uploads `key`. null: the store has its own client (Vercel Blob).
  target(key: string, file: FileFacts, now?: number): Promise<UploadTarget | null>;
  // Server-side writes (files an agent attaches over MCP). Returns the key stored.
  put(key: string, data: Uint8Array, type: string): Promise<string>;
  // The bytes, or null when the file is gone.
  read(key: string): Promise<Uint8Array | null>;
  remove(keys: string[]): Promise<void>;
  // Keys under `prefix` written before `before` (ms), for the 7-day sweep.
  listOlderThan(prefix: string, before: number): Promise<string[]>;
}

// ---------------------------------------------------------------------------------------------
// Keys. `compose/<owner tag>/<random>/<file name>`; every read and delete checks the owner tag, so
// one signed-in person can never point a send at another's file.

export const UPLOAD_PREFIX = "compose/";

export function ownerTag(owner: string): string {
  return createHash("sha256").update(`sterling-mail-uploads:${owner.toLowerCase()}`).digest("hex").slice(0, 20);
}

export function ownerPrefix(owner: string): string {
  return `${UPLOAD_PREFIX}${ownerTag(owner)}/`;
}

// A key any store may be handed: exactly the shape newKey makes, compose/<owner>/<random>/<name>. No
// part may be empty, "." or "..", so a path can never climb out of its own random folder (C12).
export function cleanKey(key: string): boolean {
  const parts = key.split("/");
  return parts.length === 4 && `${parts[0]}/` === UPLOAD_PREFIX && parts.every((p) => /^[A-Za-z0-9._ -]+$/.test(p) && !/^[. ]+$/.test(p)) && !key.includes("..");
}

export function ownsKey(owner: string, key: string): boolean {
  return key.startsWith(ownerPrefix(owner)) && cleanKey(key);
}

// A path the client may upload to: its own prefix, a random folder, and a tidy file name.
export function newKey(owner: string, filename: string): string {
  const name = safeFilename(filename)
    .replace(/[^A-Za-z0-9._ -]+/g, "_")
    .replace(/^[._ ]+/, "")
    .slice(0, 120) || "file";
  return `${ownerPrefix(owner)}${randomBytes(9).toString("base64url").replace(/[^A-Za-z0-9]/g, "x")}/${name}`;
}

// The type an upload is stored with: a plain `type/subtype`, else bytes.
export function cleanType(type: string | null | undefined): string {
  const t = (type || "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/.test(t) ? t : "application/octet-stream";
}

// ---------------------------------------------------------------------------------------------
// Choosing a store. Order: storage.uploads in angel.config.ts, else a Blob token → Vercel Blob,
// else S3 env → S3, else the local folder. A deployment on Vercel has no disk that lasts between
// requests, so there it is local only for a demo preview (today's rule); otherwise there is no store
// and the composer says attachments aren't set up.

type Env = Record<string, string | undefined>;

export type S3Settings = {
  bucket: string;
  // Set for R2, MinIO and other S3-compatible services (path-style URLs). Unset: AWS.
  endpoint: string | null;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
};

export const S3_ENV = ["S3_BUCKET", "S3_ENDPOINT", "S3_REGION", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const;
const S3_NEEDED = ["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const;

const val = (env: Env, k: string) => env[k]?.trim() || "";

// S3 settings from env. `named`: any S3_* is set (the owner meant S3). `problem`: why it can't run.
export function readS3Env(env: Env): { settings: S3Settings | null; named: boolean; problem: string | null } {
  const named = S3_ENV.some((k) => val(env, k));
  const missing = S3_NEEDED.filter((k) => !val(env, k));
  let endpoint: string | null = null;
  let problem: string | null = missing.length ? `${missing.join(", ")} missing` : null;
  const rawEndpoint = val(env, "S3_ENDPOINT");
  if (rawEndpoint) {
    try {
      const u = new URL(rawEndpoint);
      if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password || u.search || u.hash) throw new Error();
      endpoint = `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
    } catch {
      problem = [problem, "S3_ENDPOINT should be an http(s) address like https://<account>.r2.cloudflarestorage.com"].filter(Boolean).join("; ");
    }
  }
  const bucket = val(env, "S3_BUCKET");
  if (bucket && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    problem = [problem, "S3_BUCKET should be a bucket name (lowercase letters, digits, dots and dashes)"].filter(Boolean).join("; ");
  }
  if (problem) return { settings: null, named, problem };
  return {
    settings: {
      bucket,
      endpoint,
      region: val(env, "S3_REGION") || "us-east-1",
      accessKeyId: val(env, "S3_ACCESS_KEY_ID"),
      secretAccessKey: val(env, "S3_SECRET_ACCESS_KEY"),
    },
    named,
    problem: null,
  };
}

export type StorageNote = { level: "error" | "warn" | "info"; key: string; message: string };
export type StoragePick = { kind: StorageKind | "none"; notes: StorageNote[] };

// `choice` is storage.uploads from angel.config.ts (null: automatic). Never throws; what is wrong
// comes back as notes for the boot checklist (lib/config.ts) and names env variables, never values.
export function pickStorage(choice: StorageKind | null, env: Env, demo: boolean): StoragePick {
  const notes: StorageNote[] = [];
  const blob = !!val(env, "BLOB_READ_WRITE_TOKEN");
  const s3 = readS3Env(env);
  const localOk = !env.VERCEL || demo;
  const s3Note = (lead: string): StorageNote => ({
    level: "error",
    key: "S3",
    message: `${lead}${s3.problem}. S3 uploads need S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (plus S3_ENDPOINT and S3_REGION for R2 or MinIO). Files can't be attached until then.`,
  });
  const s3Ready = (): StoragePick => {
    const where = s3.settings!.endpoint ? `${s3.settings!.bucket} at ${new URL(s3.settings!.endpoint).host}` : `${s3.settings!.bucket} (AWS ${s3.settings!.region})`;
    notes.push({ level: "info", key: "S3", message: `Uploads go to the S3 bucket ${where}. Its CORS rules must allow PUT with a content-type header from this app's address.` });
    return { kind: "s3", notes };
  };

  if (choice === "vercel-blob") {
    if (blob) return { kind: "vercel-blob", notes };
    notes.push({ level: "error", key: "BLOB_READ_WRITE_TOKEN", message: "storage.uploads is vercel-blob, but BLOB_READ_WRITE_TOKEN is missing: link a private Vercel Blob store to the project. Files can't be attached until then." });
    return { kind: "none", notes };
  }
  if (choice === "s3") {
    if (s3.settings) return s3Ready();
    notes.push(s3Note("storage.uploads is s3, but "));
    return { kind: "none", notes };
  }
  if (choice === "local") {
    if (localOk) return { kind: "local", notes };
    notes.push({ level: "error", key: "storage.uploads", message: "storage.uploads is local, but a Vercel deployment has no disk that keeps files between requests: use vercel-blob or s3." });
    return { kind: "none", notes };
  }

  if (blob) {
    if (s3.named) notes.push({ level: "info", key: "S3", message: "Both a Blob store and S3_* are set: uploads use Vercel Blob. Set storage.uploads in angel.config.ts to choose." });
    return { kind: "vercel-blob", notes };
  }
  if (s3.named) {
    if (s3.settings) return s3Ready();
    notes.push(s3Note(""));
    return { kind: "none", notes };
  }
  if (localOk) return { kind: "local", notes };
  notes.push({ level: "warn", key: "BLOB_READ_WRITE_TOKEN", message: "No upload storage: files can't be attached in the composer until a Vercel Blob store is linked (BLOB_READ_WRITE_TOKEN) or an S3 bucket is set (S3_*)." });
  return { kind: "none", notes };
}

// ---------------------------------------------------------------------------------------------
// S3. Requests are signed with AWS Signature V4 (aws4fetch, no SDK). The browser gets a presigned
// PUT for one key under the owner's prefix, signed with the exact size and type it said, valid 30
// minutes; S3 refuses any other size, type or key. The server reads, writes, deletes and lists with
// signed requests. The secret key never leaves the server and is never logged.

export const PRESIGN_SECONDS = 30 * 60;

function encodeKey(key: string): string {
  return key
    .split("/")
    .map((p) => encodeURIComponent(p).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join("/");
}

// Path-style when an endpoint is set (R2, MinIO) or the bucket has dots (its TLS name wouldn't
// match); virtual-hosted on AWS otherwise.
export function bucketUrl(s: S3Settings): string {
  if (s.endpoint) return `${s.endpoint}/${s.bucket}`;
  if (s.bucket.includes(".")) return `https://s3.${s.region}.amazonaws.com/${s.bucket}`;
  return `https://${s.bucket}.s3.${s.region}.amazonaws.com`;
}

export function objectUrl(s: S3Settings, key: string): string {
  return `${bucketUrl(s)}/${encodeKey(key)}`;
}

export function amzDate(now: number): string {
  return new Date(now).toISOString().replace(/[:-]|\.\d{3}/g, "");
}

type Creds = Pick<S3Settings, "accessKeyId" | "secretAccessKey" | "region">;

// A presigned URL: the signature and credential scope go in the query string. Every header given is
// signed, so the request must carry exactly those values.
export async function presignUrl(
  url: string,
  creds: Creds,
  opts: { method: string; headers: Record<string, string>; expires: number; now: number },
): Promise<string> {
  const u = new URL(url);
  u.searchParams.set("X-Amz-Expires", String(opts.expires));
  const signer = new AwsV4Signer({
    method: opts.method,
    url: u.toString(),
    headers: opts.headers,
    accessKeyId: creds.accessKeyId,
    secretAccessKey: creds.secretAccessKey,
    service: "s3",
    region: creds.region,
    datetime: amzDate(opts.now),
    signQuery: true,
    allHeaders: true,
  });
  return (await signer.sign()).url.toString();
}

// The browser's upload for one key: a PUT that only works with this size and type.
export async function presignPut(s: S3Settings, key: string, file: { size: number; type: string }, now: number): Promise<UploadTarget> {
  const type = cleanType(file.type);
  const url = await presignUrl(objectUrl(s, key), s, {
    method: "PUT",
    headers: { "content-length": String(file.size), "content-type": type },
    expires: PRESIGN_SECONDS,
    now,
  });
  // The browser sets content-length itself (it may not be set by hand); it is signed all the same.
  return { method: "PUT", url, headers: { "content-type": type } };
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function unxml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : XML_ENTITIES[e.toLowerCase()],
  );
}
const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1];

// One page of ListObjectsV2.
export function parseList(xml: string): { items: { key: string; modified: number }[]; next: string | null } {
  const items: { key: string; modified: number }[] = [];
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const key = tag(m[1], "Key");
    const modified = Date.parse(tag(m[1], "LastModified") || "");
    if (key !== undefined && Number.isFinite(modified)) items.push({ key: unxml(key), modified });
  }
  const truncated = tag(xml, "IsTruncated") === "true";
  const token = tag(xml, "NextContinuationToken");
  return { items, next: truncated && token ? unxml(token) : null };
}

// The error code from an S3 error body (e.g. NoSuchKey, AccessDenied), for messages.
export function s3ErrorCode(xml: string): string | null {
  const c = tag(xml, "Code");
  return c && /^[A-Za-z]{2,64}$/.test(c) ? c : null;
}

type Fetch = (url: string, init: { method: string; headers: Headers; body?: Uint8Array }) => Promise<Response>;

export function s3Bucket(s: S3Settings, deps: { fetch?: Fetch; now?: () => number } = {}): Storage {
  const doFetch: Fetch = deps.fetch ?? ((url, init) => fetch(url, init as RequestInit));
  const now = deps.now ?? Date.now;

  async function call(method: string, url: string, init: { headers?: Record<string, string>; body?: Uint8Array } = {}): Promise<Response> {
    const signer = new AwsV4Signer({
      method,
      url,
      headers: init.headers,
      accessKeyId: s.accessKeyId,
      secretAccessKey: s.secretAccessKey,
      service: "s3",
      region: s.region,
      datetime: amzDate(now()),
    });
    const signed = await signer.sign();
    return doFetch(signed.url.toString(), { method, headers: signed.headers, body: init.body });
  }

  // Never the URL or headers: only the status and S3's own error code.
  async function fail(r: Response, what: string): Promise<never> {
    const code = s3ErrorCode(await r.text().catch(() => ""));
    throw new Error(`Upload storage couldn't ${what} (S3 ${r.status}${code ? ` ${code}` : ""}).`);
  }

  return {
    kind: "s3",
    async target(key, file, at) {
      if (!cleanKey(key)) throw new Error("Not an upload path");
      return presignPut(s, key, file, at ?? now());
    },
    async put(key, data, type) {
      if (!cleanKey(key)) throw new Error("Not an upload path");
      const r = await call("PUT", objectUrl(s, key), { headers: { "content-type": cleanType(type) }, body: data });
      if (!r.ok) await fail(r, "save the file");
      return key;
    },
    async read(key) {
      if (!cleanKey(key)) return null;
      const r = await call("GET", objectUrl(s, key));
      if (r.status === 404) return null;
      if (!r.ok) await fail(r, "read the file");
      return new Uint8Array(await r.arrayBuffer());
    },
    async remove(keys) {
      for (const key of keys.filter(cleanKey)) {
        const r = await call("DELETE", objectUrl(s, key));
        if (!r.ok && r.status !== 404) await fail(r, "delete a file");
      }
    },
    async listOlderThan(prefix, before) {
      const old: string[] = [];
      let token: string | null = null;
      do {
        const u = new URL(`${bucketUrl(s)}/`);
        u.searchParams.set("list-type", "2");
        u.searchParams.set("prefix", prefix);
        u.searchParams.set("max-keys", "1000");
        if (token) u.searchParams.set("continuation-token", token);
        const r = await call("GET", u.toString());
        if (!r.ok) await fail(r, "list files");
        const page = parseList(await r.text());
        old.push(...page.items.filter((i) => i.modified < before).map((i) => i.key));
        token = page.next;
      } while (token);
      return old;
    },
  };
}
