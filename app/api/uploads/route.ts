import { apiError, requireEmail } from "@/lib/auth.ts";
import { MAX_ATTACH_BYTES } from "@/lib/attachments.ts";
import { deleteUploads, ownsKey, storageKind, uploadHandshake } from "@/lib/uploads.ts";
import { refuseInPublicDemo } from "@/lib/publicdemoserver.ts";

// Composer uploads (lib/uploads.ts, the storage port in lib/storage.ts). GET says where files go and
// hands out a key for each (`?name=&size=&type=`): `mode` "blob" means Vercel Blob's own client
// upload, otherwise `upload` is the one request to make (a presigned PUT for S3, signed for that key,
// size and type, 30 minutes; a POST to app/api/uploads/local for the local folder). POST is Vercel
// Blob's client-upload handshake: it only signs an upload to a key under the signed-in owner's own
// prefix, private, up to 25 MB. The file itself goes from the browser straight to Blob or S3.
// DELETE drops files removed from the composer.

export async function GET(req: Request) {
  try {
    const owner = await requireEmail();
    refuseInPublicDemo("uploads");
    const q = new URL(req.url).searchParams;
    const size = q.get("size");
    if (size !== null && !/^\d{1,12}$/.test(size)) return Response.json({ error: "size should be a number of bytes" }, { status: 400 });
    return Response.json(await uploadHandshake(owner, { name: q.get("name") || "file", size: size === null ? undefined : Number(size), type: q.get("type") || undefined }));
  } catch (e) {
    return apiError(e);
  }
}

export async function POST(req: Request) {
  try {
    const owner = await requireEmail();
    refuseInPublicDemo("uploads");
    if (storageKind() !== "vercel-blob") return Response.json({ error: "Uploads aren't set up (no Blob store)" }, { status: 503 });
    const { handleUpload } = await import("@vercel/blob/client");
    const body = await req.json();
    const out = await handleUpload({
      request: req,
      body,
      onBeforeGenerateToken: async (pathname) => {
        if (!ownsKey(owner, pathname)) throw new Error("Not your upload path");
        return { maximumSizeInBytes: MAX_ATTACH_BYTES, addRandomSuffix: false, allowOverwrite: false, validUntil: Date.now() + 30 * 60_000 };
      },
    });
    return Response.json(out);
  } catch (e) {
    return apiError(e);
  }
}

export async function DELETE(req: Request) {
  try {
    const owner = await requireEmail();
    const { keys } = (await req.json().catch(() => ({}))) as { keys?: unknown };
    await deleteUploads(owner, Array.isArray(keys) ? keys.map(String).slice(0, 50) : []);
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
