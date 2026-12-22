import { createHash } from 'node:crypto';
import type { NextRequest } from "next/server";
import { sendGmailMessage } from "@/lib/email/gmail-client";
import { json, protectedHandler, readInput } from "@/lib/scout/auth";
import { db } from "@/lib/scout/db";
import { validEmail } from "@/lib/scout/policy";

export const runtime = "nodejs";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Message = { email: string; subject: string; body: string; html: string };

export async function POST(req: NextRequest) {
  return protectedHandler(req, async (staff) => {
    // Deployment-only sender and five fixed CCs. Only the first two are operators.
    const [from,...cc]=(process.env.INTERVIEW_MAIL_ADDRESSES || '').split(',');
    if(cc.length!==5 || new Set([from,...cc]).size!==6 || ![from,...cc].every(validEmail))
      return json({error:'unconfigured'},503);
    if (!cc.slice(0,2).includes(staff.email)) return json({ error: "forbidden" }, 403);
    const input = await readInput(req, 256);
    const { id } = input;
    if (Object.keys(input).length !== 2 || input.envelope!==createHash("sha256").update(JSON.stringify([from,...cc])).digest("hex") || typeof id !== "string" || !uuid.test(id))
      return json({ error: "invalid_request" }, 400);

    const scope = { id: `eq.${id}`, staff_email: `eq.${staff.email}` };
    // The conditional UPDATE is the only way to acquire a send. Never retry Gmail.
    const claim = new URLSearchParams({
      ...scope, status: "eq.reserved", expires_at: "gt.now", select: "email,subject,body,html",
    });
    const rows = await db<Message[]>(`interview_queue?${claim}`, {
      method: "PATCH", body: JSON.stringify({ status: "sending" }),
    });
    if (rows.length !== 1) return json({ error: "unavailable" }, 409);

    const finish = async (status: "sent" | "unknown", providerId?: string) => {
      const query = new URLSearchParams({ ...scope, status: "eq.sending", select: "id" });
      const changed = await db<{ id: string }[]>(`interview_queue?${query}`, {
        method: "PATCH",
        body: JSON.stringify({
          status, email: null, subject: null, body: null, html: null,
          ...(status === "sent" && { provider_id: providerId ?? null, sent_at: new Date().toISOString() }),
        }),
      });
      return changed.length === 1;
    };

    try {
      const { email, subject, body, html } = rows[0];
      if (![email, subject, body, html].every(v => typeof v === "string" && v.trim()) ||
          !validEmail(email) || [from, ...cc].includes(email.toLowerCase()) ||
          /[\r\n]/.test(subject)) throw new Error("invalid_message");
      const result = await sendGmailMessage({
        from, replyTo: from, cc, to: email, subject, textBody: body, htmlBody: html,
      });
      if (await finish("sent", result.messageId)) return json({ ok: true });
    } catch {
      // Do not expose provider details or overwrite a previously committed sent row.
    }
    await finish("unknown").catch(() => false);
    return json({ error: "unknown" }, 503);
  }, "interview");
}
