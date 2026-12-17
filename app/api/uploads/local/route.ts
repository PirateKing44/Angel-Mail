import { apiError, requireEmail } from "@/lib/auth.ts";
import { MAX_ATTACH_BYTES } from "@/lib/attachments.ts";
import { putUpload, storageKind } from "@/lib/uploads.ts";
import { refuseInPublicDemo } from "@/lib/publicdemoserver.ts";

// The local folder store only (lib/localstore.ts): the composer posts the file here and it is kept in
// a folder next to the local database. With Blob or S3 the browser uploads straight to the store
// (app/api/uploads) and this route refuses.
export async function POST(req: Request) {
  try {
    const owner = await requireEmail();
    refuseInPublicDemo("uploads");
    if (storageKind() !== "local") return Response.json({ error: "Not available here" }, { status: 404 });
    const name = decodeURIComponent(req.headers.get("x-filename") || "file");
    const length = Number(req.headers.get("content-length") || 0);
    if (length > MAX_ATTACH_BYTES) return Response.json({ error: "File is over 25 MB" }, { status: 413 });
    const data = new Uint8Array(await req.arrayBuffer());
    const key = await putUpload(owner, name, req.headers.get("content-type") || "application/octet-stream", data);
    return Response.json({ key });
  } catch (e) {
    return apiError(e);
  }
}
