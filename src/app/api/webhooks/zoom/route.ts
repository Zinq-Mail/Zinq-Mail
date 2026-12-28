import crypto from "node:crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { removeZoomUser } from "@/lib/calendar/meeting-links";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

interface ZoomEvent {
  event?: string;
  event_ts?: number;
  payload?: { plainToken?: string; user_id?: string; client_id?: string; deauthorization_time?: string };
}

/** Zoom calls this when someone removes Zinq in their Zoom account, and once to check the address is ours. */
export async function POST(req: NextRequest) {
  const secret = (process.env.ZOOM_WEBHOOK_SECRET || "").trim();
  if (!secret) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const hmac = (value: string) => crypto.createHmac("sha256", secret).update(value).digest("hex");

  const raw = await req.text();
  const expected = Buffer.from(`v0=${hmac(`v0:${req.headers.get("x-zm-request-timestamp") || ""}:${raw}`)}`);
  const given = Buffer.from(req.headers.get("x-zm-signature") || "");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let body: ZoomEvent | null = null;
  try {
    body = JSON.parse(raw) as ZoomEvent | null;
  } catch {
    // Answered below.
  }
  if (!body?.payload) return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });

  if (body.event === "endpoint.url_validation" && body.payload.plainToken) {
    return NextResponse.json({ plainToken: body.payload.plainToken, encryptedToken: hmac(body.payload.plainToken) });
  }
  const { user_id: zoomUserId, client_id: clientId } = body.payload;
  if (body.event === "app_deauthorized" && zoomUserId && (!clientId || clientId === (process.env.ZOOM_CLIENT_ID || "").trim())) {
    const at = [body.payload.deauthorization_time, body.event_ts].map((v) => new Date(v ?? NaN)).find((d) => !Number.isNaN(d.getTime()));
    // Zoom wants its answer within three seconds.
    after(async () => {
      try {
        const removed = await removeZoomUser(getDb(), zoomUserId, at ?? new Date());
        console.log(`[Zinq Booking] Zinq was removed in Zoom; connections deleted: ${removed}`);
      } catch (e) {
        console.error("[Zinq Booking] could not delete a removed Zoom connection:", e);
      }
    });
  }
  return NextResponse.json({ ok: true });
}
