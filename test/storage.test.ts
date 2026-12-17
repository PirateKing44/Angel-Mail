import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PRESIGN_SECONDS,
  bucketUrl,
  cleanKey,
  cleanType,
  newKey,
  objectUrl,
  ownerPrefix,
  ownsKey,
  parseList,
  pickStorage,
  presignPut,
  presignUrl,
  readS3Env,
  s3Bucket,
  s3ErrorCode,
  type S3Settings,
} from "../lib/storage.ts";
import { LOCAL_UPLOAD_URL, localFolder } from "../lib/localstore.ts";

const S3_ENV = { S3_BUCKET: "uploads", S3_ACCESS_KEY_ID: "AKIDEXAMPLE", S3_SECRET_ACCESS_KEY: "do-not-print-this-secret" };
const R2_ENV = { ...S3_ENV, S3_ENDPOINT: "https://acct.r2.cloudflarestorage.com/", S3_REGION: "auto" };
const NOW = Date.UTC(2026, 10, 1, 12, 0, 0);

// ---------------------------------------------------------------------------------------------
// Choosing a store

test("automatic order: Blob token, then S3 env, then the local folder", () => {
  assert.equal(pickStorage(null, {}, true).kind, "local");
  assert.equal(pickStorage(null, {}, false).kind, "local");
  assert.equal(pickStorage(null, S3_ENV, false).kind, "s3");
  assert.equal(pickStorage(null, { BLOB_READ_WRITE_TOKEN: "x" }, false).kind, "vercel-blob");
  const both = pickStorage(null, { BLOB_READ_WRITE_TOKEN: "x", ...S3_ENV }, false);
  assert.equal(both.kind, "vercel-blob");
  assert.match(both.notes[0].message, /uploads use Vercel Blob/);
});

test("Alex's production (Vercel + Blob token) stays on Vercel Blob with nothing to report", () => {
  const env = { VERCEL: "1", VERCEL_ENV: "production", BLOB_READ_WRITE_TOKEN: "x" };
  assert.deepEqual(pickStorage(null, env, false), { kind: "vercel-blob", notes: [] });
});

test("Vercel without a store: none, except a demo preview keeps the local folder (today's rule)", () => {
  const vercel = { VERCEL: "1", VERCEL_ENV: "production" };
  const none = pickStorage(null, vercel, false);
  assert.equal(none.kind, "none");
  assert.equal(none.notes[0].key, "BLOB_READ_WRITE_TOKEN");
  assert.equal(none.notes[0].level, "warn");
  assert.equal(pickStorage(null, { VERCEL: "1", VERCEL_ENV: "preview", DEMO_MODE: "1" }, true).kind, "local");
  assert.equal(pickStorage(null, { ...vercel, ...S3_ENV }, false).kind, "s3");
});

test("an explicit choice wins, and says what it is missing instead of falling back", () => {
  assert.equal(pickStorage("local", { BLOB_READ_WRITE_TOKEN: "x" }, false).kind, "local");
  assert.equal(pickStorage("s3", { BLOB_READ_WRITE_TOKEN: "x", ...S3_ENV }, false).kind, "s3");

  const blob = pickStorage("vercel-blob", S3_ENV, false);
  assert.equal(blob.kind, "none");
  assert.equal(blob.notes[0].level, "error");
  assert.equal(blob.notes[0].key, "BLOB_READ_WRITE_TOKEN");

  const s3 = pickStorage("s3", { S3_BUCKET: "uploads" }, false);
  assert.equal(s3.kind, "none");
  assert.match(s3.notes[0].message, /storage\.uploads is s3, but S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY missing/);

  const local = pickStorage("local", { VERCEL: "1", VERCEL_ENV: "production" }, false);
  assert.equal(local.kind, "none");
  assert.equal(local.notes[0].key, "storage.uploads");
});

test("half an S3 setup is an error, not a quiet fallback to the local folder", () => {
  const half = pickStorage(null, { S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" }, false);
  assert.equal(half.kind, "none");
  assert.match(half.notes[0].message, /^S3_BUCKET missing/);
  const bad = pickStorage(null, { ...S3_ENV, S3_ENDPOINT: "ftp://x" }, false);
  assert.equal(bad.kind, "none");
  assert.match(bad.notes[0].message, /S3_ENDPOINT should be an http\(s\) address/);
  assert.equal(pickStorage(null, { ...S3_ENV, S3_BUCKET: "Bad_Bucket" }, false).kind, "none");
});

test("notes never carry a key's value", () => {
  for (const env of [S3_ENV, R2_ENV, { ...S3_ENV, S3_BUCKET: "" }, { ...S3_ENV, BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_secret" }]) {
    const text = JSON.stringify(pickStorage(null, env, false).notes) + JSON.stringify(pickStorage("vercel-blob", env, false).notes);
    assert.doesNotMatch(text, /do-not-print-this-secret|AKIDEXAMPLE|vercel_blob_rw_secret/);
  }
  assert.match(pickStorage(null, R2_ENV, false).notes[0].message, /bucket uploads at acct\.r2\.cloudflarestorage\.com.*CORS/);
});

test("S3 env: region defaults to us-east-1, the endpoint loses its trailing slash", () => {
  assert.deepEqual(readS3Env(S3_ENV).settings, { bucket: "uploads", endpoint: null, region: "us-east-1", accessKeyId: "AKIDEXAMPLE", secretAccessKey: "do-not-print-this-secret" });
  const r2 = readS3Env(R2_ENV).settings!;
  assert.equal(r2.endpoint, "https://acct.r2.cloudflarestorage.com");
  assert.equal(r2.region, "auto");
  assert.equal(readS3Env({}).named, false);
});

// ---------------------------------------------------------------------------------------------
// Keys

test("keys stay under the owner's own prefix", () => {
  const k = newKey("Owner@Example.com", "../../Q3 report (final).pdf");
  assert.ok(k.startsWith(ownerPrefix("owner@example.com")));
  assert.match(k, /^compose\/[0-9a-f]{20}\/[A-Za-z0-9]{12}\/Q3 report _final_\.pdf$/);
  assert.equal(ownsKey("owner@example.com", k), true);
  assert.equal(ownsKey("someone@example.com", k), false);
  assert.equal(ownsKey("owner@example.com", `${ownerPrefix("owner@example.com")}../x/y`), false);
  assert.equal(cleanKey("compose/a//b"), false);
  assert.equal(cleanKey("other/a/b/c"), false);
  assert.equal(cleanKey("compose/a/b/c?x=1"), false);
  assert.match(newKey("o@x.com", ""), /\/attachment$/);
});

test("types are a plain type/subtype or bytes", () => {
  assert.equal(cleanType("Application/PDF"), "application/pdf");
  assert.equal(cleanType("application/vnd.openxmlformats-officedocument.wordprocessingml.document"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(cleanType(""), "application/octet-stream");
  assert.equal(cleanType("text/html\r\nx-amz-acl: public-read"), "application/octet-stream");
  assert.equal(cleanType("text/plain; charset=utf-8"), "application/octet-stream");
});

// ---------------------------------------------------------------------------------------------
// S3 signing

test("presigned URLs match AWS's published Signature V4 example", async () => {
  const url = await presignUrl(
    "https://examplebucket.s3.amazonaws.com/test.txt",
    { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1" },
    { method: "GET", headers: {}, expires: 86400, now: Date.UTC(2013, 4, 24) },
  );
  const q = new URL(url).searchParams;
  assert.equal(q.get("X-Amz-Signature"), "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
  assert.equal(q.get("X-Amz-SignedHeaders"), "host");
});

test("URLs: virtual-hosted on AWS, path-style with an endpoint or a dotted bucket", () => {
  const aws = readS3Env(S3_ENV).settings!;
  assert.equal(bucketUrl(aws), "https://uploads.s3.us-east-1.amazonaws.com");
  assert.equal(bucketUrl({ ...aws, bucket: "my.uploads" }), "https://s3.us-east-1.amazonaws.com/my.uploads");
  const r2 = readS3Env(R2_ENV).settings!;
  assert.equal(objectUrl(r2, "compose/a/b/Q3 report.pdf"), "https://acct.r2.cloudflarestorage.com/uploads/compose/a/b/Q3%20report.pdf");
  assert.equal(objectUrl({ ...r2, endpoint: "http://localhost:9000" }, "compose/a/b/c"), "http://localhost:9000/uploads/compose/a/b/c");
});

test("the browser's PUT is signed for one key, its size and its type, for 30 minutes, with a fixed clock", async () => {
  const s = readS3Env(R2_ENV).settings!;
  const t = await presignPut(s, "compose/abc/def/Q3 report.pdf", { size: 1234, type: "application/pdf" }, NOW);
  assert.equal(t.method, "PUT");
  assert.deepEqual(t.headers, { "content-type": "application/pdf" });
  const u = new URL(t.url);
  assert.equal(`${u.origin}${u.pathname}`, "https://acct.r2.cloudflarestorage.com/uploads/compose/abc/def/Q3%20report.pdf");
  const q = u.searchParams;
  assert.equal(q.get("X-Amz-Algorithm"), "AWS4-HMAC-SHA256");
  assert.equal(q.get("X-Amz-Credential"), "AKIDEXAMPLE/20261101/auto/s3/aws4_request");
  assert.equal(q.get("X-Amz-Date"), "20261101T120000Z");
  assert.equal(q.get("X-Amz-Expires"), String(PRESIGN_SECONDS));
  assert.equal(PRESIGN_SECONDS, 1800);
  assert.equal(q.get("X-Amz-SignedHeaders"), "content-length;content-type;host");
  assert.match(q.get("X-Amz-Signature")!, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(t.url, /do-not-print-this-secret/);
  // Same inputs, same signature; a different size is a different signature.
  assert.equal((await presignPut(s, "compose/abc/def/Q3 report.pdf", { size: 1234, type: "application/pdf" }, NOW)).url, t.url);
  assert.notEqual((await presignPut(s, "compose/abc/def/Q3 report.pdf", { size: 1235, type: "application/pdf" }, NOW)).url, t.url);
});

test("ListObjectsV2 pages and S3 error codes are read", () => {
  const xml = `<?xml version="1.0"?><ListBucketResult><IsTruncated>true</IsTruncated>
    <Contents><Key>compose/a/b/Tom &amp; Jerry.pdf</Key><LastModified>2026-10-20T10:00:00.000Z</LastModified><Size>3</Size></Contents>
    <Contents><Key>compose/a/c/x.png</Key><LastModified>2026-10-31T10:00:00.000Z</LastModified></Contents>
    <NextContinuationToken>1ueGcxLPRx1Tr/XYExHnhbYLgveDs2J/wm36Hy4vbOwM=</NextContinuationToken></ListBucketResult>`;
  const page = parseList(xml);
  assert.deepEqual(page.items, [
    { key: "compose/a/b/Tom & Jerry.pdf", modified: Date.UTC(2026, 9, 20, 10) },
    { key: "compose/a/c/x.png", modified: Date.UTC(2026, 9, 31, 10) },
  ]);
  assert.equal(page.next, "1ueGcxLPRx1Tr/XYExHnhbYLgveDs2J/wm36Hy4vbOwM=");
  assert.equal(parseList("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>").next, null);
  assert.equal(s3ErrorCode("<Error><Code>NoSuchKey</Code><Message>x</Message></Error>"), "NoSuchKey");
  assert.equal(s3ErrorCode("<html>"), null);
});

// ---------------------------------------------------------------------------------------------
// The S3 adapter against a fake bucket (no real S3). The fake checks every request is signed: header
// signatures for the server, and for a presigned PUT it recomputes the signature from what actually
// arrived, so a different size, type or key is refused as S3 would.

function fakeS3(s: S3Settings, clock: () => number) {
  const objects = new Map<string, { data: Uint8Array; type: string; modified: number }>();
  const seen: { method: string; url: string; auth: string | null }[] = [];
  const base = bucketUrl(s);
  const fetch = async (url: string, init: { method: string; headers: Headers; body?: Uint8Array }): Promise<Response> => {
    seen.push({ method: init.method, url, auth: init.headers.get("authorization") });
    const u = new URL(url);
    const presigned = u.searchParams.has("X-Amz-Signature");
    if (presigned) {
      const q = u.searchParams;
      const at = q.get("X-Amz-Date")!;
      const signedAt = Date.UTC(+at.slice(0, 4), +at.slice(4, 6) - 1, +at.slice(6, 8), +at.slice(9, 11), +at.slice(11, 13), +at.slice(13, 15));
      if (clock() > signedAt + Number(q.get("X-Amz-Expires")) * 1000) return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
      const headers: Record<string, string> = {};
      for (const h of q.get("X-Amz-SignedHeaders")!.split(";")) {
        if (h === "content-length") headers[h] = String(init.body?.byteLength ?? 0);
        else if (h !== "host") headers[h] = init.headers.get(h) ?? "";
      }
      const bare = new URL(url);
      for (const k of [...bare.searchParams.keys()]) if (k.startsWith("X-Amz-")) bare.searchParams.delete(k);
      const again = new URL(await presignUrl(bare.toString(), s, { method: init.method, headers, expires: Number(q.get("X-Amz-Expires")), now: signedAt }));
      if (again.searchParams.get("X-Amz-Signature") !== q.get("X-Amz-Signature")) {
        return new Response("<Error><Code>SignatureDoesNotMatch</Code></Error>", { status: 403 });
      }
    } else if (!init.headers.get("authorization")?.startsWith(`AWS4-HMAC-SHA256 Credential=${s.accessKeyId}/`)) {
      return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
    }
    const path = decodeURIComponent(`${u.origin}${u.pathname}`.slice(base.length + 1));
    if (init.method === "GET" && path === "" && u.searchParams.get("list-type") === "2") {
      const prefix = u.searchParams.get("prefix") || "";
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = Number(u.searchParams.get("continuation-token") || 0);
      const page = keys.slice(start, start + 2); // tiny pages, to test paging
      const more = start + 2 < keys.length;
      const body = `<ListBucketResult><IsTruncated>${more}</IsTruncated>${page
        .map((k) => `<Contents><Key>${k.replace(/&/g, "&amp;")}</Key><LastModified>${new Date(objects.get(k)!.modified).toISOString()}</LastModified></Contents>`)
        .join("")}${more ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ""}</ListBucketResult>`;
      return new Response(body, { status: 200 });
    }
    if (init.method === "PUT") {
      objects.set(path, { data: new Uint8Array(init.body ?? []), type: init.headers.get("content-type") || "", modified: clock() });
      return new Response(null, { status: 200 });
    }
    if (init.method === "GET") {
      const o = objects.get(path);
      return o ? new Response(new Uint8Array(o.data), { status: 200 }) : new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
    }
    if (init.method === "DELETE") {
      objects.delete(path);
      return new Response(null, { status: 204 });
    }
    return new Response("", { status: 405 });
  };
  return { fetch, objects, seen };
}

test("S3 adapter: browser PUT, server read, list older than, delete", async () => {
  let clock = NOW;
  const s = readS3Env(R2_ENV).settings!;
  const fake = fakeS3(s, () => clock);
  const store = s3Bucket(s, { fetch: fake.fetch, now: () => clock });
  const key = newKey("owner@example.com", "Q3 report.pdf");
  const body = new TextEncoder().encode("%PDF-1.7 hello");

  // The browser: exactly the target the handshake gives it.
  const t = (await store.target(key, { name: "Q3 report.pdf", size: body.byteLength, type: "application/pdf" }))!;
  const browserPut = (b: Uint8Array, headers = t.headers, url = t.url) => fake.fetch(url, { method: t.method, headers: new Headers(headers), body: b });
  assert.equal((await browserPut(body)).status, 200);
  assert.equal(fake.objects.get(key)?.type, "application/pdf");

  // Anything other than what was signed is refused.
  assert.equal((await browserPut(new Uint8Array(body.byteLength + 1))).status, 403);
  assert.equal((await browserPut(body, { "content-type": "text/html" })).status, 403);
  assert.equal((await browserPut(body, t.headers, t.url.replace("Q3%20report.pdf", "other.pdf"))).status, 403);
  clock += 31 * 60_000;
  assert.equal((await browserPut(body)).status, 403);

  // The server reads it back with a signed request.
  assert.deepEqual(await store.read(key), body);
  assert.equal(await store.read(`${key}.gone`), null);
  assert.equal(await store.read("../etc/passwd"), null);

  // Server-side writes (MCP attachments), then the sweep across pages.
  clock = NOW + 8 * 24 * 3600_000;
  const fresh = await store.put(newKey("owner@example.com", "new.png"), new Uint8Array([1, 2, 3]), "image/png");
  await store.put("compose/x/y/Tom and Jerry.txt", new Uint8Array([4]), "text/plain");
  const old = await store.listOlderThan("compose/", NOW + 7 * 24 * 3600_000);
  assert.deepEqual(old, [key]);
  await store.remove(old);
  assert.equal(fake.objects.has(key), false);
  assert.equal(fake.objects.has(fresh), true);
  const listed = await store.listOlderThan("compose/", clock + 1);
  assert.equal(listed.length, 2);
  assert.ok(listed.includes("compose/x/y/Tom and Jerry.txt"));

  // Every server request was signed in the header; no secret in any URL.
  for (const r of fake.seen) {
    assert.doesNotMatch(r.url, /do-not-print-this-secret/);
    assert.ok(r.auth || r.url.includes("X-Amz-Signature"));
  }
});

test("S3 errors name the status and S3's code, never the URL or keys", async () => {
  const s = readS3Env(S3_ENV).settings!;
  const store = s3Bucket(s, { fetch: async () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }) });
  await assert.rejects(store.read("compose/a/b/c"), (e: Error) => {
    assert.equal(e.message, "Upload storage couldn't read the file (S3 403 AccessDenied).");
    return true;
  });
  await assert.rejects(store.put("compose/a/b/c", new Uint8Array(1), "x/y"), /couldn't save the file \(S3 403 AccessDenied\)/);
  await assert.rejects(store.put("../a", new Uint8Array(1), "x/y"), /Not an upload path/);
});

// ---------------------------------------------------------------------------------------------
// The local folder, end to end in a temp folder.

test("local folder: target, put, read, list older than, delete", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sm-uploads-"));
  try {
    const store = localFolder(dir);
    const key = newKey("owner@example.com", "Q3 report.pdf");
    assert.deepEqual(await store.target(key, { name: "Q3 report.pdf", size: 5, type: "application/pdf" }), {
      method: "POST",
      url: LOCAL_UPLOAD_URL,
      headers: { "x-filename": "Q3%20report.pdf", "content-type": "application/pdf" },
    });

    assert.equal(await store.put(key, new Uint8Array([1, 2, 3]), "application/pdf"), key);
    assert.deepEqual(await store.read(key), new Uint8Array([1, 2, 3]));
    assert.equal(await store.read(`${key}x`), null);
    await assert.rejects(store.put("compose/../../escape", new Uint8Array(1), "x/y"), /Not an upload path/);

    const other = newKey("owner@example.com", "new.png");
    await store.put(other, new Uint8Array([9]), "image/png");
    const weekAgo = new Date(Date.now() - 8 * 24 * 3600_000);
    await utimes(join(dir, ...key.split("/")), weekAgo, weekAgo);

    const old = await store.listOlderThan("compose/", Date.now() - 7 * 24 * 3600_000);
    assert.deepEqual(old, [key]);
    await store.remove(old);
    assert.equal(await store.read(key), null);
    // The upload's random folder went with it; the other upload stays.
    const ownerDir = join(dir, ...ownerPrefix("owner@example.com").split("/").filter(Boolean));
    assert.deepEqual(await readdir(ownerDir), [other.split("/")[2]]);
    assert.deepEqual(await store.read(other), new Uint8Array([9]));
    assert.deepEqual(await store.listOlderThan("compose/", Date.now() + 1000), [other]);
    assert.deepEqual(await localFolder(join(dir, "missing")).listOlderThan("compose/", Date.now()), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
