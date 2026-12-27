import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getBlobStorage } from "@/lib/storage/blob";
import { deleteBigFile, getBigFileByToken, partKey } from "@/lib/mail/big-files";
import { getErrorT } from "@/lib/i18n-errors";

// Fixed text only: nothing from the link or the file goes into this page.
function messagePage(status: number, title: string, text: string) {
  return new NextResponse(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title} | Zinq Mail</title><style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#f3f4f7;color:#111827}main{max-width:24rem;margin:1rem;padding:2rem;border-radius:16px;background:#fff}h1{margin:0 0 .5rem;font-size:1.25rem}p{margin:0}@media(prefers-color-scheme:dark){body{background:#0d1014;color:#eef1ea}main{background:#17191e}}</style></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }
  );
}

// Public download for a big-file link sent in an email. Anyone with the link
// can download until it expires; the file streams part by part.
export async function GET(_req: NextRequest, context: { params: Promise<{ token: string }> }) {
  const tErr = await getErrorT();
  const { token } = await context.params;
  const db = getDb();
  const file = getBigFileByToken(db, token);
  if (!file) {
    return messagePage(404, tErr("fileLinkNotFoundTitle"), tErr("fileLinkNotFoundBody"));
  }
  const blob = getBlobStorage();
  if (file.expires_at < new Date().toISOString()) {
    await deleteBigFile(db, blob, file).catch(() => undefined);
    return messagePage(410, tErr("fileLinkExpiredTitle"), tErr("fileLinkExpiredBody"));
  }
  let part = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (part >= file.parts) {
        controller.close();
        return;
      }
      const data = await blob.get(partKey(file, part)).catch(() => null);
      part++;
      if (!data) {
        controller.error(new Error("File part missing"));
        return;
      }
      controller.enqueue(new Uint8Array(data));
    },
  });
  const encodedName = encodeURIComponent(file.filename);
  return new NextResponse(stream, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(file.size),
      "Content-Disposition": `attachment; filename="${encodedName}"; filename*=UTF-8''${encodedName}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
