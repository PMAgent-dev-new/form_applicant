import { NextRequest } from "next/server";
import { engagementMessage, includesJob, visitCookieName, visitToken, verifyVisitToken, recordEngagement, trackedDestination, verifyClickToken, verifyEngagementToken } from "@/lib/scout/engagement";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = {"Cache-Control":"private, no-store, max-age=0", "X-Robots-Tag":"noindex, nofollow", "Referrer-Policy":"no-referrer"};
const pixel = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7","base64");
const image = () => new Response(pixel,{headers:{...headers,"Content-Type":"image/gif"}});
const empty = () => new Response(null,{status:204,headers});
type Context = {params: Promise<{kind:string}>};
export async function HEAD(_req: NextRequest, context: Context) {
  const {kind}=await context.params;
  return new Response(null,{status:kind==="open"?200:204,headers:{...headers,...(kind==="open"?{"Content-Type":"image/gif"}:{})}});
}
export async function GET(req: NextRequest, context: Context) {
  const {kind}=await context.params;
  if (kind!=="open" && kind!=="click") return new Response(null,{status:404,headers});
  let destination="https://ridejob.jp/";
  let visitCookie="";
  try {
    const token=req.nextUrl.searchParams.get("token")||"";
    const click=kind==="click"?verifyClickToken(token):null;
    const id=kind==="click"?click?.id:verifyEngagementToken(token,"open");
    // 署名済みの固定求人だけへ遷移。計測DBが停止しても応募導線を維持する。
    if(click) {
      destination=trackedDestination(click.id,click.jobId,click.delivery,click.channel);
      // 計測用署名をURLへ載せず、同一サイトのHttpOnly Cookieに短時間だけ保存。
      visitCookie=`${visitCookieName(click.id,click.jobId)}=${visitToken(click.id,click.jobId)}; Path=/; Max-Age=1800; Secure; HttpOnly; SameSite=Lax`;
    }
    if(id) {
      const m=await engagementMessage(id);
      if(m && (!click || (includesJob(m,click.jobId) && (m.delivery_kind ?? "scout") === (click.delivery ?? "scout") && (m.delivery_channel ?? "email") === (click.channel ?? "email")))) {
        try { await recordEngagement(id,kind,req.headers.get("user-agent")||"",click?.jobId); } catch { console.error("[scout] engagement_record_failed"); }
      }
    }
  } catch { console.error("[scout] engagement_unavailable"); }
  return kind==="open"?image():new Response(null,{status:302,headers:{...headers,Location:destination,...(visitCookie?{"Set-Cookie":visitCookie}:{})}});
}
export async function POST(req: NextRequest, context: Context) {
  const {kind}=await context.params;
  if(kind!=="visit" || req.headers.get("origin")!=="https://ridejob.jp" || !req.headers.get("content-type")?.startsWith("application/json")) return new Response(null,{status:400,headers});
  if(Number(req.headers.get("content-length")||0)>1000)return new Response(null,{status:400,headers});
  let input: {messageId:string;jobId:string};
  let cookieName: string;
  try {
    const raw=await req.text();if(raw.length>1000)return new Response(null,{status:400,headers});
    input=JSON.parse(raw);
    if(!input || typeof input.messageId!=="string" || typeof input.jobId!=="string") return new Response(null,{status:400,headers});
    cookieName=visitCookieName(input.messageId,input.jobId);
  } catch { return new Response(null,{status:400,headers}); }
  try {
    const visit=verifyVisitToken(req.cookies.get(cookieName)?.value||req.cookies.get("__Host-rj_scout")?.value||"");
    if(!visit || input.messageId!==visit.id) return new Response(null,{status:403,headers});
    const m=await engagementMessage(visit.id);
    const boundJob=visit.jobId ?? m?.job_id;
    if(!m || input.jobId!==boundJob || !includesJob(m,input.jobId)) return new Response(null,{status:403,headers});
    const recorded=await recordEngagement(visit.id,"visit",req.headers.get("user-agent")||"",input.jobId);
    return recorded===true ? empty() : new Response(null,{status:409,headers});
  } catch {
    console.error("[scout] engagement_record_failed");
    return new Response(null,{status:503,headers});
  }
}
