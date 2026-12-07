import { contactKeys, digest, normalizeEmail, normalizeName, verifiedConsent } from "./policy";
import type { Candidate, ConsentEvidence, Eligibility } from "./types";

export function mobileNumber(value: string): string | null {
  let phone = value.normalize("NFKC").replace(/[\s\-()（）]/g, "");
  if(phone.startsWith("+81"))phone="0"+phone.slice(3);
  else if(phone.startsWith("81"))phone="0"+phone.slice(2);
  return /^0[789]0\d{8}$/.test(phone) ? phone : null;
}
export const phoneKey=(phone:string)=>`phone:${digest(mobileNumber(phone)||"")}`;
// 既存電話ハッシュも残し、表記の正規化だけで過去の接触制限を回避させない。
export const smsContactKeys=(candidate:Candidate)=>[...new Set([...contactKeys(candidate),phoneKey(candidate.phone)])].sort();
export function smsEligibility(candidate:Candidate,all:Candidate[],evidence:ConsentEvidence[],suppressed:Set<string>,now=Date.now()):Eligibility {
  const phone=mobileNumber(candidate.phone), reasons:string[]=[];
  const related=all.filter(c=>phone && mobileNumber(c.phone)===phone);
  if(!phone)reasons.push("有効な携帯電話番号がありません");
  if(candidate.isTest)reasons.push("テストレコードです");
  if(related.some(c=>c.smsStopKnown!==true))reasons.push("SMS配信停止の状態を確認できません");
  if(related.some(c=>c.smsStopped) || suppressed.has(phoneKey(candidate.phone)))reasons.push("SMS配信停止中です");
  if(related.some(c=>normalizeName(c.name)!==normalizeName(candidate.name) || (c.email && candidate.email && normalizeEmail(c.email)!==normalizeEmail(candidate.email))))
    reasons.push("同じ電話番号に異なる登録情報があります。担当者による照合が必要です");
  if(!candidate.consentDate || !candidate.consentMethod)reasons.push("Larkの配信同意記録が未確認です");
  const match=evidence.filter(e=>phone && mobileNumber(e.phone)===phone && verifiedConsent({...e,phone}, {...candidate,phone},now,"sms"))
    .sort((a,b)=>b.recordedAt.localeCompare(a.recordedAt))[0];
  if(!match)reasons.push("この電話番号に対応するSMS配信同意の原本が未確認です");
  return {allowed:reasons.length===0,reasons,...(match?{evidence:match}:{})};
}

export function validateSmsCopy(subject:unknown,body:unknown) {
  if(typeof subject!=="string" || !subject.trim() || subject.length>120 || /[\x00-\x1f]/.test(subject))throw new Error("管理用の件名を120文字以内で入力してください");
  if(typeof body!=="string" || body.trim().length<10 || body.length>300 || /https?:|www\.|mailto:|<[^>]+>|[\x00-\x08\x0b\x0c\x0e-\x1f]/i.test(body))
    throw new Error("SMS本文はURL・HTMLを含めず10〜300文字で入力してください");
  if(/このSMSに.*返信|SMS.*返信してください|このメッセージに.*返信/.test(body))throw new Error("SMSは送信専用です。返信先はメールで案内してください");
  return {subject:subject.trim(),body:body.trim()};
}
export function smsEstimate(body:string,unitYen:number|null) {
  // 絵文字・結合文字は使わず、署名/停止URLを含む実本文のUTF-16長を上限判定する。
  if(/[\p{Extended_Pictographic}\p{Regional_Indicator}\u200d\ufe0f]/u.test(body))throw new Error("SMSでは絵文字を外してください");
  const length=body.replace(/\r?\n/g,"\r\n").length;
  if(length>660)throw new Error("署名・URLを含むSMS本文を660文字以内にしてください");
  const segments=length<=70?1:Math.ceil(length/67);
  return {length,segments,unitYen,estimatedYen:unitYen===null?null:Math.round(segments*unitYen*100)/100};
}
