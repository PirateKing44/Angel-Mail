import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { cleanKey, cleanType, type Storage } from "./storage.ts";

// The local folder store (lib/storage.ts): for a laptop, Docker or the demo. Files live at
// `<dir>/<key>`, one random folder per upload; the browser posts the file to the server
// (app/api/uploads/local), which writes it here. Tested end to end with a temp folder.

export const LOCAL_UPLOAD_URL = "/api/uploads/local";

export function localFolder(dir: string): Storage {
  const pathOf = (key: string) => {
    if (!cleanKey(key)) throw new Error("Not an upload path");
    return join(dir, ...key.split("/"));
  };

  async function walk(rel: string, out: { key: string; modified: number }[]) {
    for (const e of await readdir(join(dir, rel), { withFileTypes: true }).catch(() => [])) {
      const key = `${rel}/${e.name}`;
      if (e.isDirectory()) await walk(key, out);
      else if (e.isFile()) {
        const s = await stat(join(dir, key)).catch(() => null);
        if (s) out.push({ key, modified: s.mtimeMs });
      }
    }
  }

  return {
    kind: "local",
    async target(_key, file) {
      return {
        method: "POST",
        url: LOCAL_UPLOAD_URL,
        headers: { "x-filename": encodeURIComponent(file.name || "file"), "content-type": cleanType(file.type) },
      };
    },
    async put(key, data) {
      const path = pathOf(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, data);
      return key;
    },
    async read(key) {
      try {
        return new Uint8Array(await readFile(pathOf(key)));
      } catch {
        return null;
      }
    },
    // An upload's random folder goes with it.
    async remove(keys) {
      for (const key of keys.filter(cleanKey)) {
        const parts = key.split("/");
        await rm(parts.length === 4 ? dirname(pathOf(key)) : pathOf(key), { recursive: true, force: true });
      }
    },
    async listOlderThan(prefix, before) {
      const found: { key: string; modified: number }[] = [];
      await walk(prefix.replace(/\/+$/, ""), found);
      return found.filter((f) => f.key.startsWith(prefix) && cleanKey(f.key) && f.modified < before).map((f) => f.key);
    },
  };
}
