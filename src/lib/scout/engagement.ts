import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { scoutConfig } from "./config";
import { db, rpc } from "./db";
import type { DeliveryKind } from "./newsletter";

export const TRACKING_VERSION = "scout-engagement-v1";
export const TRACKING_NOTICE = "ご案内の改善のため、メールの画像読込・リンク利用・求人ページ閲覧・応募経路を記録します。詳細：https://ridejob.jp/entry/privacy";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type EngagementKind = "open" | "click" | "visit";
export function engagementToken(id: string, kind: EngagementKind) {
  const signature = createHmac("sha256", scoutConfig().secret).update(`scout-engagement-v1:${kind}:${id}`).digest("base64url");
  return `${id}.${signature}`;
}
export function verifyEngagementToken(value: string, kind: EngagementKind): string | null {
  const [id, signature, extra] = value.split(".");
  if (extra !== undefined || !uuid.test(id || "") || !/^[A-Za-z0-9_-]{43}$/.test(signature || "")) return null;
  const expected = engagementToken(id, kind).split(".")[1];
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? id : null;
}
export function clickToken(id:string, jobId:string, delivery:DeliveryKind="scout", channel:"email"|"sms"="email") {
  if(!uuid.test(id) || !/^[a-zA-Z0-9_-]{1,100}$/.test(jobId)) throw new Error("invalid_link");
  const payload=`${id}.${jobId}${delivery === "newsletter" ? (channel === "sms" ? ".newsletter-sms" : ".newsletter") : ""}`;
  return `${payload}.${createHmac("sha256",scoutConfig().secret).update(`scout-click-v1:${payload}`).digest("base64url")}`;
}
export function verifyClickToken(value:string) {
  const parts=value.split(".");
  const newsletter=parts.length===4 && ["newsletter","newsletter-sms"].includes(parts[2]);
  if(parts.length!==3 && !newsletter)return null;
  const [id,jobId]=parts, signature=parts.at(-1)!;
  if(!uuid.test(id||"") || !/^[a-zA-Z0-9_-]{1,100}$/.test(jobId||"") || !/^[A-Za-z0-9_-]{43}$/.test(signature))return null;
  const sms=parts[2]==="newsletter-sms";
  const expected=clickToken(id,jobId,newsletter?"newsletter":"scout",sms?"sms":"email").split(".").at(-1)!;
  return timingSafeEqual(Buffer.from(signature),Buffer.from(expected))?{id,jobId,...(newsletter?{delivery:"newsletter" as const,...(sms?{channel:"sms" as const}:{})}:{})}:null;
}
export const engagementUrl = (id: string, kind: "open" | "click", jobId?:string, delivery:DeliveryKind="scout", channel:"email"|"sms"="email") => `${scoutConfig().publicUrl}/api/scout/engagement/${kind}?token=${kind==="click"?clickToken(id,jobId||"",delivery,channel):engagementToken(id,kind)}`;
export function automatedAgent(agent: string) {
  return /bot\b|crawler|spider|headless|urlscan|safelinks|proofpoint|mimecast|barracuda|securityscan/i.test(agent);
}
export async function engagementMessage(id: string) {
  const rows = await db<Array<{ id: string; job_id: string | null; delivery_kind?:DeliveryKind; delivery_channel?:"email"|"sms"; job_picks: Array<{id:string}> | null; status: string; sent_at: string; tracking_version: string | null }>>(`scout_messages?${new URLSearchParams({select:"id,job_id,delivery_kind,delivery_channel,job_picks,status,sent_at,tracking_version",id:`eq.${id}`,limit:"1"})}`);
  const m = rows[0];
  if (!m || m.tracking_version !== TRACKING_VERSION || !["accepted","sending","unknown"].includes(m.status) || !m.sent_at || Date.now()-Date.parse(m.sent_at) > 90*86400000) return null;
  return m;
}
export function includesJob(m:{job_id:string|null;job_picks?:Array<{id:string}>|null}, jobId:string) {
  return (m.job_picks ?? [{id:m.job_id}]).some(j=>j.id===jobId);
}
export async function recordEngagement(id: string, kind: EngagementKind, agent: string, jobId?:string) {
  return jobId ? rpc<boolean>("scout_record_job_engagement",{p_message:id,p_kind:kind,p_automated:automatedAgent(agent),p_job:jobId})
    : rpc<boolean>("scout_record_engagement",{p_message:id,p_kind:kind,p_automated:automatedAgent(agent)});
}
// 求人別に署名を結び付ける。単一求人メールの旧Cookieも読み取り可能。
export function visitCookieName(id:string,jobId:string) {
  if(!uuid.test(id) || !/^[a-zA-Z0-9_-]{1,100}$/.test(jobId)) throw new Error("invalid_link");
  // 別タブ・別メールのクリックで、先に開いた求人の署名を上書きしない。
  return `__Host-rj_scout_${createHash("sha256").update(`${id}.${jobId}`).digest("hex").slice(0,24)}`;
}
export function visitToken(id:string,jobId:string) {
  return clickToken(id,jobId).split(".").slice(0,2).join(".")+"."+
    createHmac("sha256",scoutConfig().secret).update(`scout-visit-job-v1:${id}.${jobId}`).digest("base64url");
}
export function verifyVisitToken(value:string): {id:string;jobId:string|null}|null {
  const legacy=verifyEngagementToken(value,"visit");if(legacy)return {id:legacy,jobId:null};
  const [id,jobId,sig,extra]=value.split(".");
  if(extra!==undefined||!uuid.test(id||"")||!/^[a-zA-Z0-9_-]{1,100}$/.test(jobId||"")||!/^[A-Za-z0-9_-]{43}$/.test(sig||""))return null;
  const expected=visitToken(id,jobId).split(".")[2];
  return timingSafeEqual(Buffer.from(sig),Buffer.from(expected))?{id,jobId}:null;
}
export function trackedDestination(id: string, jobId: string, delivery:DeliveryKind="scout", channel:"email"|"sms"="email") {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(jobId)) throw new Error("invalid_job");
  const url = new URL(`https://ridejob.jp/job/${encodeURIComponent(jobId)}`);
  url.search = new URLSearchParams({utm_source:delivery==="newsletter"?"ridejob_newsletter":"ridejob_scout",utm_medium:channel,utm_campaign:delivery==="newsletter"?"pma_newsletter":"pma_scout",utm_content:id}).toString();
  return url.toString();
}
const escapeHtml = (s: string) => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
export function scoutEmailHtml(body: string, id: string, tracked: boolean) {
  const escaped = escapeHtml(body).replace(/https?:\/\/[^\s<>]+/g, url=>`<a href="${url}">${url}</a>`);
  const pixel = tracked ? `<img src="${escapeHtml(engagementUrl(id,"open"))}" width="1" height="1" alt="" style="border:0" />` : "";
  return `<div style="white-space:pre-wrap;font:16px/1.8 sans-serif">${escaped}</div>${pixel}`;
}
