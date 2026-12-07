import { NextRequest } from "next/server";
import { json, protectedHandler, readInput } from "@/lib/scout/auth";
import { db, rpc } from "@/lib/scout/db";
import { ScoutError } from "@/lib/scout/config";
import { analyticsFilter, validScoutId } from "@/lib/scout/analytics";
import type { ScoutMessage } from "@/lib/scout/types";
export const dynamic = "force-dynamic";
export async function GET(req: NextRequest) {
 return protectedHandler(req, async () => {
  const f=analyticsFilter(req.nextUrl.searchParams);
  const q=new URLSearchParams({select:"id,candidate_id,candidate_name,job_id,job_picks,subject,status,provider_id,created_at,sent_at,outcome,staff_id,batch_id,tracking_version,delivery_channel,delivery_result,sms_estimate",delivery_kind:"eq.newsletter",order:"created_at.desc,id.desc",limit:"51",offset:String(f.offset)});
  // 同じ期間内で送信されたものと、その期間に作成された未送信を列挙する。
  q.set("or",`(and(sent_at.gte.${f.start},sent_at.lt.${f.until}),and(sent_at.is.null,created_at.gte.${f.start},created_at.lt.${f.until}))`);
  if(f.job)q.append("and",`(or(job_id.eq.${f.job},job_picks->0->>id.eq.${f.job},job_picks->1->>id.eq.${f.job},job_picks->2->>id.eq.${f.job}))`);if(f.staff)q.set("staff_id",`eq.${f.staff}`);if(f.batch)q.set("batch_id",`eq.${f.batch}`);
  const rows=await db<ScoutMessage[]>(`scout_messages?${q}`);
  return json({messages:rows.slice(0,50).map(m=>({...m,job_picks:m.job_picks?.map(j=>({id:j.id,company:j.company}))??null})),hasMore:rows.length>50,offset:f.offset});
 });
}
export async function PATCH(req: NextRequest) {
 return protectedHandler(req, async (staff) => {
  const input=await readInput(req);
  if(!validScoutId(input.id)||!["none","replied","meeting","declined"].includes(String(input.outcome)))throw new ScoutError("更新内容を確認してください",400);
  const own=await db<ScoutMessage[]>(`scout_messages?${new URLSearchParams({select:"id",id:`eq.${input.id}`,delivery_kind:"eq.newsletter",limit:"1"})}`);
  if(!own.length)throw new ScoutError("送信履歴を確認してください",404);
  const ok=await rpc<boolean>("scout_update_outcome",{p_id:input.id,p_staff:staff.id,p_outcome:input.outcome});
  if(!ok)throw new ScoutError("送信履歴を確認してください",409);
  return json({updated:true});
 });
}
