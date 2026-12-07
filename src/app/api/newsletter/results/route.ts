import { NextRequest } from "next/server";
import { json, protectedHandler, readInput } from "@/lib/scout/auth";
import { db, rpc } from "@/lib/scout/db";
import { ScoutError } from "@/lib/scout/config";
import { validScoutId } from "@/lib/scout/analytics";
import { smsContentHash, smsDeliveryResults } from "@/lib/scout/newsletter-sms";
import type { ScoutMessage } from "@/lib/scout/types";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function POST(req: NextRequest) {
  return protectedHandler(req, async (staff) => {
    const input = await readInput(req);
    if (!Array.isArray(input.ids) || !input.ids.length || input.ids.length > 50 || input.ids.some(id => !validScoutId(id)))
      throw new ScoutError("更新するSMS履歴を確認してください", 400);
    const ids = [...new Set(input.ids as string[])];
    const rows = await db<ScoutMessage[]>(`scout_messages?${new URLSearchParams({ select: "id,candidate_id,phone,body,status", id: `in.(${ids.join(",")})`, delivery_kind: "eq.newsletter", delivery_channel: "eq.sms", status: "in.(accepted,unknown,sending)" })}`);
    if (rows.length !== ids.length) throw new ScoutError("SMS履歴を確認してください", 409);
    const result = await smsDeliveryResults(rows);
    if (!Array.isArray(result.results) || !Array.isArray(result.unresolved))
      throw new ScoutError("SMS到達結果を確認できません", 503);
    const returned = [...result.results.map(r => r.id), ...result.unresolved];
    if (returned.length !== ids.length || new Set(returned).size !== ids.length || returned.some(id => !ids.includes(id)))
      throw new ScoutError("SMS到達結果を確認できません", 503);
    for (const r of result.results) {
      const message=rows.find(m=>m.id===r.id);
      if (!message || r.contentHash !== smsContentHash(message) || !/^\d+$/.test(r.providerId) ||
          !Number.isFinite(Date.parse(r.acceptedAt)) || Date.parse(r.acceptedAt)>Date.now()+300000 ||
          typeof r.refreshed !== "boolean" || typeof r.status !== "string" || !/^[a-z_]{1,40}$/.test(r.status) ||
          (r.deliveredAt !== null && !Number.isFinite(Date.parse(r.deliveredAt))) ||
          (r.usageCount !== null && (!Number.isSafeInteger(r.usageCount) || r.usageCount < 0)) ||
          (r.checkedAt !== null && !Number.isFinite(Date.parse(r.checkedAt))) || (r.refreshed && !r.checkedAt))
        throw new ScoutError("SMS到達結果の形式を確認できません", 503);
    }
    let reconciled=0;
    for (const r of result.results) {
      const message=rows.find(m=>m.id===r.id)!;
      const ok=await rpc<boolean>("newsletter_sms_reconcile",{p_id:r.id,p_staff:staff.id,p_phone:message.phone,p_body:message.body,p_provider:r.providerId,p_result:{status:r.status,deliveredAt:r.deliveredAt,usageCount:r.usageCount,checkedAt:r.checkedAt,refreshed:r.refreshed,acceptedAt:r.acceptedAt}});
      if(!ok)throw new ScoutError("SMS受付記録の照合を確認してください",409);
      if(message.status!=="accepted")reconciled++;
    }
    return json({ updated: result.results.filter(r=>r.refreshed).length, reconciled, unrefreshed:result.results.filter(r=>!r.refreshed).length, unresolved:result.unresolved.length });
  });
}
