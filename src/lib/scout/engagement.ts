import { createHmac, timingSafeEqual } from "node:crypto";
import { scoutConfig } from "./config";
import { db, rpc } from "./db";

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
export function clickToken(id:string, jobId:string) {
  if(!uuid.test(id) || !/^[a-zA-Z0-9_-]{1,100}$/.test(jobId)) throw new Error("invalid_link");
  const payload=`${id}.${jobId}`;
  return `${payload}.${createHmac("sha256",scoutConfig().secret).update(`scout-click-v1:${payload}`).digest("base64url")}`;
}
export function verifyClickToken(value:string) {
  const [id,jobId,signature,extra]=value.split(".");
  if(extra!==undefined || !uuid.test(id||"") || !/^[a-zA-Z0-9_-]{1,100}$/.test(jobId||"") || !/^[A-Za-z0-9_-]{43}$/.test(signature||""))return null;
  const expected=clickToken(id,jobId).split(".")[2];
  return timingSafeEqual(Buffer.from(signature),Buffer.from(expected))?{id,jobId}:null;
}
export const engagementUrl = (id: string, kind: "open" | "click", jobId?:string) => `${scoutConfig().publicUrl}/api/scout/engagement/${kind}?token=${kind==="click"?clickToken(id,jobId||""):engagementToken(id,kind)}`;
export function automatedAgent(agent: string) {
  return /bot\b|crawler|spider|headless|urlscan|safelinks|proofpoint|mimecast|barracuda|securityscan/i.test(agent);
}
export async function engagementMessage(id: string) {
  const rows = await db<Array<{ id: string; job_id: string; status: string; sent_at: string; tracking_version: string | null }>>(`scout_messages?${new URLSearchParams({select:"id,job_id,status,sent_at,tracking_version",id:`eq.${id}`,limit:"1"})}`);
  const m = rows[0];
  if (!m || m.tracking_version !== TRACKING_VERSION || !["accepted","sending","unknown"].includes(m.status) || !m.sent_at || Date.now()-Date.parse(m.sent_at) > 90*86400000) return null;
  return m;
}
export async function recordEngagement(id: string, kind: EngagementKind, agent: string) {
  return rpc<boolean>("scout_record_engagement",{p_message:id,p_kind:kind,p_automated:automatedAgent(agent)});
}
export function trackedDestination(id: string, jobId: string) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(jobId)) throw new Error("invalid_job");
  const url = new URL(`https://ridejob.jp/job/${encodeURIComponent(jobId)}`);
  url.search = new URLSearchParams({utm_source:"ridejob_scout",utm_medium:"email",utm_campaign:"pma_scout",utm_content:id}).toString();
  return url.toString();
}
const escapeHtml = (s: string) => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
export function scoutEmailHtml(body: string, id: string, tracked: boolean) {
  const escaped = escapeHtml(body).replace(/https?:\/\/[^\s<>]+/g, url=>`<a href="${url}">${url}</a>`);
  const pixel = tracked ? `<img src="${escapeHtml(engagementUrl(id,"open"))}" width="1" height="1" alt="" style="border:0" />` : "";
  return `<div style="white-space:pre-wrap;font:16px/1.8 sans-serif">${escaped}</div>${pixel}`;
}
