import "server-only";
import { homedir } from "node:os";
import { join } from "node:path";
import { HttpError } from "./auth.ts";
import { MAX_ATTACH_BYTES } from "./attachments.ts";
import { config } from "./config.ts";
import { localFolder } from "./localstore.ts";
import { UPLOAD_PREFIX, cleanType, newKey, ownerPrefix, ownsKey, readS3Env, s3Bucket, type Storage, type StorageKind, type UploadTarget } from "./storage.ts";
import { log } from "./log.ts";

// Files picked in the composer wait here until the email is sent (or the draft is saved, which puts
// them in Gmail). Which store holds them is the storage port (lib/storage.ts), chosen once at boot by
// lib/config.ts: a private Vercel Blob store (the production deployment), an S3-compatible bucket, or a
// folder next to the database (locally and in the demo). The browser uploads straight to Blob or S3,
// because a function's request body is capped at about 4.5 MB; the local folder takes a POST
// (app/api/uploads/local).
//
// Keys are `compose/<owner tag>/<random>/<file name>`; every read and delete checks the owner tag, so
// one signed-in person can never point a send at another's file.

export { ownerPrefix, ownerTag, ownsKey, newKey } from "./storage.ts";

// The Vercel Blob store, as it has always run: private files, no random suffix, the browser's
// upload through @vercel/blob/client with the handshake in app/api/uploads.
function vercelBlob(): Storage {
  return {
    kind: "vercel-blob",
    async target() {
      return null;
    },
    async put(key, data, type) {
      const { put } = await import("@vercel/blob");
      const r = await put(key, Buffer.from(data), { access: "private", contentType: type, addRandomSuffix: false });
      return r.pathname;
    },
    async read(key) {
      const { get } = await import("@vercel/blob");
      const r = await get(key, { access: "private", useCache: false });
      if (!r || r.statusCode !== 200) return null;
      return new Uint8Array(await new Response(r.stream).arrayBuffer());
    },
    async remove(keys) {
      const { del } = await import("@vercel/blob");
      await del(keys);
    },
    async listOlderThan(prefix, before) {
      const { list } = await import("@vercel/blob");
      const old: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await list({ prefix, cursor, limit: 1000 });
        old.push(...page.blobs.filter((b) => new Date(b.uploadedAt).getTime() < before).map((b) => b.pathname));
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return old;
    },
  };
}

function localDir(): string {
  const db = process.env.SM_DB_DIR || join(homedir(), "SterlingMail", "db");
  return process.env.SM_UPLOAD_DIR || `${db.replace(/\/+$/, "")}-uploads`;
}

let store: Storage | null | undefined;

// The store this server uses, or null when none is set up (the boot checklist says why).
export function storage(): Storage | null {
  if (store !== undefined) return store;
  const use: StorageKind | "none" = config().storage.use;
  if (use === "vercel-blob") store = vercelBlob();
  else if (use === "s3") store = s3Bucket(readS3Env(process.env).settings!);
  else if (use === "local") store = localFolder(localDir());
  else store = null;
  return store;
}

export function storageKind(): StorageKind | "none" {
  return storage()?.kind ?? "none";
}

// What GET /api/uploads answers. `mode` keeps the names the web client and the iPhone app already
// know ("blob", "local"); `upload` is where to send the file when the store isn't Blob.
export type UploadHandshake = { mode: "blob" | "local" | "s3" | "none"; key: string; max: number; upload?: UploadTarget };

export async function uploadHandshake(owner: string, file: { name: string; size?: number; type?: string }): Promise<UploadHandshake> {
  const key = newKey(owner, file.name);
  const s = storage();
  if (!s) return { mode: "none", key, max: MAX_ATTACH_BYTES };
  if (file.size !== undefined && file.size > MAX_ATTACH_BYTES) throw new HttpError(413, "File is over 25 MB");
  if (s.kind === "vercel-blob") return { mode: "blob", key, max: MAX_ATTACH_BYTES };
  // A presigned upload is signed with the file's size, so the request has to say it.
  if (s.kind === "s3" && file.size === undefined) throw new HttpError(400, "This upload needs the file's size: update the app and try again.");
  const upload = await s.target(key, { name: file.name, size: file.size ?? 0, type: cleanType(file.type) });
  return { mode: s.kind, key, max: MAX_ATTACH_BYTES, ...(upload ? { upload } : {}) };
}

export async function putUpload(owner: string, filename: string, contentType: string, data: Uint8Array): Promise<string> {
  if (data.byteLength > MAX_ATTACH_BYTES) throw new Error("File is over 25 MB");
  const s = storage();
  if (!s) throw new Error("File uploads need a storage store: a Vercel Blob store (BLOB_READ_WRITE_TOKEN) or an S3 bucket (S3_*).");
  return s.put(newKey(owner, filename), data, contentType);
}

export async function readUpload(owner: string, key: string): Promise<Uint8Array> {
  if (!ownsKey(owner, key)) throw new Error("That file isn't one of yours");
  const data = await storage()?.read(key);
  if (!data) throw new Error("A file on this email is no longer available. Attach it again.");
  return data;
}

// Best effort: a file left behind is removed by the daily clean-up (cleanupUploads).
export async function deleteUploads(owner: string, keys: string[]): Promise<void> {
  const mine = [...new Set(keys)].filter((k) => ownsKey(owner, k));
  const s = storage();
  if (!mine.length || !s) return;
  try {
    await s.remove(mine);
  } catch (e) {
    log.error("upload cleanup", e);
  }
}

// Every file the owner has waiting (Delete my account), in whichever store is in use. Returns how many
// were removed.
export async function deleteAllUploads(owner: string): Promise<number> {
  const s = storage();
  if (!s) return 0;
  const keys = await s.listOlderThan(ownerPrefix(owner), Date.now() + 60_000);
  for (let i = 0; i < keys.length; i += 1000) await s.remove(keys.slice(i, i + 1000));
  return keys.length;
}

// Uploads older than this are gone: an email waiting for approval (or a composer left open) longer
// than a week has to attach its files again.
export const UPLOAD_TTL_MS = 7 * 24 * 3600_000;

export async function cleanupUploads(now = Date.now()): Promise<number> {
  const s = storage();
  if (!s) return 0;
  const old = await s.listOlderThan(UPLOAD_PREFIX, now - UPLOAD_TTL_MS);
  for (let i = 0; i < old.length; i += 1000) await s.remove(old.slice(i, i + 1000));
  return old.length;
}
