"use client";
import type { FileSource } from "@/lib/attachments.ts";
import type { UploadTarget } from "@/lib/storage.ts";

// Sends one file from the composer to upload storage (lib/uploads.ts) and reports progress. The
// server's handshake says how: Vercel Blob's own client upload ("blob"), or one request to `upload`
// (a presigned PUT straight to an S3 bucket, or a POST to the server's local folder). Either way the
// file goes straight to the store where there is one, so its size is not limited by the 4.5 MB
// request cap of a function.

export type Progress = (loaded: number, total: number) => void;

export async function uploadFile(file: File, onProgress: Progress, signal: AbortSignal): Promise<FileSource> {
  const type = file.type || "application/octet-stream";
  const q = new URLSearchParams({ name: file.name || "file", size: String(file.size), type });
  const r = await fetch(`/api/uploads?${q}`, { signal });
  const cfg = (await r.json().catch(() => ({}))) as { mode?: string; key?: string; upload?: UploadTarget; error?: string };
  if (!r.ok || !cfg.key) throw new Error(cfg.error || "Couldn't start the upload");
  if (cfg.mode === "blob") {
    const { upload } = await import("@vercel/blob/client");
    const done = await upload(cfg.key, file, {
      access: "private",
      handleUploadUrl: "/api/uploads",
      contentType: type,
      multipart: file.size > 8 * 1024 * 1024,
      abortSignal: signal,
      onUploadProgress: (p) => onProgress(p.loaded, p.total),
    });
    return { kind: "upload", key: done.pathname };
  }
  if (cfg.upload) return { kind: "upload", key: await send(cfg.upload, cfg.key, file, onProgress, signal) };
  throw new Error("Attachments aren't set up on this server yet");
}

// The key the store answers with (the local folder names its own), else the one handed out.
function send(target: UploadTarget, key: string, file: File, onProgress: Progress, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(target.method, target.url);
    for (const [k, v] of Object.entries(target.headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => onProgress(e.loaded, e.total || file.size);
    x.onload = () => {
      const j = (() => {
        try {
          return JSON.parse(x.responseText) as { key?: string; error?: string };
        } catch {
          return {};
        }
      })();
      if (x.status >= 200 && x.status < 300) resolve(j.key || key);
      else reject(new Error(j.error || `Upload failed (${x.status})`));
    };
    x.onerror = () => reject(new Error("Upload failed: no connection"));
    x.onabort = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", () => x.abort());
    x.send(file);
  });
}

export function dropUploads(keys: string[]) {
  if (!keys.length) return;
  fetch("/api/uploads", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ keys }) }).catch(() => undefined);
}
