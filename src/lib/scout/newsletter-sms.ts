import { ScoutError } from "./config";
import { mobileNumber } from "./newsletter-sms-policy";
import type { Candidate, ScoutMessage } from "./types";
import { createHash } from "node:crypto";

function endpoint() {
  const source=process.env.EEASY_SMS_SEND_URL;
  const secret=process.env.SMS_SEND_SECRET;
  if(!source || !secret)throw new ScoutError("既存SMS基盤の接続設定が必要です",503);
  const url=new URL(source);
  if(url.origin!=="https://leomeet.pmagent.jp" || url.pathname.replace(/\/$/,"")!=="/api/sms/send" || url.username || url.password || url.search || url.hash)
    throw new ScoutError("SMS接続先を確認してください",503);
  url.pathname="/api/sms/newsletter";
  return {url,secret};
}
async function request<T>(input:Record<string,unknown>):Promise<T> {
  const {url,secret}=endpoint();
  let response;
  try {response=await fetch(url,{method:"POST",headers:{Authorization:`Bearer ${secret}`,"Content-Type":"application/json"},body:JSON.stringify(input),cache:"no-store",redirect:"error",signal:AbortSignal.timeout(20000)});}
  catch {throw new ScoutError("SMS基盤の応答を確認できません。自動再試行していません",503);}
  if(!response.ok)throw new ScoutError("SMS基盤の停止・料金・接続状態を確認してください",503);
  return response.json();
}
export type SmsPreflight = {ready:boolean;unitYen:number|null;blocked:string[]};
export async function smsPreflight(candidates:Candidate[]):Promise<SmsPreflight> {
  if(candidates.length>300)throw new ScoutError("SMS候補は300人までです",400);
  const contacts=candidates.map(c=>({id:c.id,phone:mobileNumber(c.phone)}));
  const result=await request<SmsPreflight>({action:"check",contacts});
  if(typeof result.ready!=="boolean" || !Array.isArray(result.blocked) || result.blocked.some(x=>typeof x!=="string") || (result.unitYen!==null && (!Number.isFinite(result.unitYen) || result.unitYen<=0)))
    throw new ScoutError("SMS確認結果を読み取れません",503);
  return result;
}
export async function sendNewsletterSms(message:ScoutMessage) {
  if(message.delivery_kind!=="newsletter" || message.delivery_channel!=="sms" || !message.phone || !message.sms_estimate?.estimatedYen)
    throw new ScoutError("SMSの送信確認が必要です",409);
  const result=await request<{accepted:boolean;providerId:string}>({action:"send",id:message.id,candidateId:message.candidate_id,phone:message.phone,body:message.body,unitYen:message.sms_estimate.unitYen,maxYen:message.sms_estimate.estimatedYen});
  if(result.accepted!==true || !/^\d+$/.test(result.providerId||""))throw new ScoutError("SMS送信結果が未確認です",503);
  return result;
}
export type SmsDeliveryResult = {id:string;status:string;deliveredAt:string|null;usageCount:number|null;checkedAt:string|null;refreshed:boolean;providerId:string;acceptedAt:string;contentHash:string};
export function smsContentHash(message: Pick<ScoutMessage,"phone"|"body">) {
  return createHash("sha256").update(JSON.stringify({phone:message.phone,body:message.body.replace(/\r?\n/g,"\r\n")})).digest("hex");
}
export async function smsDeliveryResults(messages:Pick<ScoutMessage,"id"|"candidate_id"|"phone"|"body">[]) {
  return request<{results:SmsDeliveryResult[];unresolved:string[]}>({action:"results",messages:messages.map(m=>({id:m.id,candidateId:m.candidate_id,phone:m.phone,contentHash:smsContentHash(m)}))});
}
