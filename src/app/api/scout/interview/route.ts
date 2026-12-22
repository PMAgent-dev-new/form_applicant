import { createHash } from 'node:crypto';
import type { NextRequest } from "next/server";
import { sendGmailMessage } from "@/lib/email/gmail-client";
import { json, protectedHandler, readInput } from "@/lib/scout/auth";
import { db } from "@/lib/scout/db";
import { digest, validEmail } from "@/lib/scout/policy";

export const runtime = "nodejs";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Message = { email: string; subject: string; body: string; html: string };

// Only the approved recipient and CC pair may extend the fixed envelope.
const requiredTo = "be1c122eec16802ea631dfb91e076885e07c90167c390f9727c0d7b2039bf2dd";
const allowedPair = "4b5c019e10d56d4a97d2c6e477df29862348013de117c846d0927b1231c369be";
function matchesCc(email: string, extraCc?: string) {
  if (typeof email !== "string" || !validEmail(email)) return false;
  if (digest(email.toLowerCase()) !== requiredTo) return extraCc === undefined;
  return extraCc !== undefined && digest(JSON.stringify([email, extraCc])) === allowedPair;
}

export async function POST(req: NextRequest) {
  return protectedHandler(req, async (staff) => {
    // Deployment-only sender and five fixed CCs. Operator access is checked by interview_portal_auth.
    const [from,...cc]=(process.env.INTERVIEW_MAIL_ADDRESSES || '').split(',');
    if(cc.length!==5 || new Set([from,...cc]).size!==6 || ![from,...cc].every(validEmail))
      return json({error:'unconfigured'},503);
    const input = await readInput(req, 512);
    const { id, extraCc } = input;
    if (Object.keys(input).length !== (extraCc === undefined ? 2 : 3) ||
        typeof id !== "string" || !uuid.test(id) ||
        (extraCc !== undefined && (typeof extraCc !== "string" || !validEmail(extraCc))))
      return json({ error: "invalid_request" }, 400);
    if (extraCc) cc.push(extraCc);
    const addresses = [from, ...cc];
    if (new Set(addresses.map(v => v.toLowerCase())).size !== addresses.length ||
        input.envelope !== createHash("sha256").update(JSON.stringify(addresses)).digest("hex"))
      return json({ error: "invalid_request" }, 400);

    const scope = { id: `eq.${id}`, staff_email: `eq.${staff.email}` };
    const reserved = { ...scope, status: "eq.reserved", expires_at: "gt.now" };
    const check = new URLSearchParams({ ...reserved, select: "email" });
    const preview = await db<{ email: string }[]>(`interview_queue?${check}`);
    if (preview.length !== 1) return json({ error: "unavailable" }, 409);
    if (!matchesCc(preview[0].email, extraCc)) return json({ error: "invalid_request" }, 400);
    // The conditional UPDATE is the only way to acquire a send. Never retry Gmail.
    const claim = new URLSearchParams({
      ...reserved, select: "email,subject,body,html",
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
          email !== preview[0].email || !matchesCc(email, extraCc) ||
          addresses.some(v => v.toLowerCase() === email.toLowerCase()) ||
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
