import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { processDueScheduledMessages } from "@/lib/mail/scheduler";
import { getErrorT } from "@/lib/i18n-errors";

export async function GET() {
  const tErr = await getErrorT();
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: tErr("unauthorized") }, { status: 401 });
  }

  await processDueScheduledMessages();
  const db = getDb();

  const items = db
    .prepare(
      `SELECT id, from_email, from_name, to_emails, cc_emails, bcc_emails, subject, text_body, html_body, attachments_json, send_at, kind, status, created_at, protected_token
       FROM scheduled_messages
       WHERE user_id = ? AND status = 'pending'
       ORDER BY send_at ASC`
    )
    .all(user.id) as Array<Record<string, unknown>>;

  return NextResponse.json({
    scheduled: items.map((item) => {
      const rawAttachments = JSON.parse((item.attachments_json as string) || "[]") as Array<{
        filename?: string;
        contentType?: string;
        size?: number;
      }>;
      return {
        id: item.id,
        from_email: item.from_email,
        from_name: item.from_name,
        to_emails: JSON.parse((item.to_emails as string) || "[]"),
        cc_emails: JSON.parse((item.cc_emails as string) || "[]"),
        bcc_emails: JSON.parse((item.bcc_emails as string) || "[]"),
        subject: item.subject,
        text_body: item.text_body || "",
        html_body: item.html_body || "",
        send_at: item.send_at,
        kind: item.kind,
        status: item.status,
        created_at: item.created_at,
        protected: Boolean(item.protected_token),
        attachments: rawAttachments.map((a) => ({
          filename: a.filename || "attachment",
          contentType: a.contentType || "application/octet-stream",
          size: Number(a.size || 0),
        })),
      };
    }),
  });
}
