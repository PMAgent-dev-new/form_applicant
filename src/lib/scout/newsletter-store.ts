import { randomUUID } from "node:crypto";
import { db } from "./db";
import { loadJob } from "./sources";
import { newsletterInput, newsletterTemplate } from "./newsletter";
import { generateNewsletter } from "./newsletter-ai";
import { readProposal } from "./batch";
import { ScoutError } from "./config";
import type { Proposal } from "./groups";
import type { Staff } from "./types";

export async function createNewsletter(staff:Staff,input:Record<string,unknown>) {
  const {config,ids}=newsletterInput(input);
  const jobs=await Promise.all(ids.map(loadJob));
  const rows=await db<Proposal[]>("scout_proposals",{method:"POST",body:JSON.stringify({
    id:randomUUID(),staff_id:staff.id,delivery_kind:"newsletter",newsletter_config:config,
    job_snapshot:jobs[0]??null,job_picks:jobs.length?jobs:null,
    plan:{roles:config.roles,qualificationTerms:[],...newsletterTemplate(config.theme,config.channel),rationale:"登録職種・地域をもとに担当者が対象を選びます。現在の転職意向は未確認です。",checks:[]},
    model:"newsletter-template-v1",provenance:{candidateDataSent:false},
    expires_at:new Date(Date.now()+24*3600000).toISOString(),
  })});
  return readProposal(staff,rows[0].id,"newsletter");
}
export async function generateNewsletterCopy(staff:Staff,id:unknown) {
  // 公開状態と候補を再確認。AIに候補者や下書きの自由入力は渡さない。
  const view=await readProposal(staff,id,"newsletter");
  const proposal=view.proposal;
  if(!proposal.newsletter_config)throw new ScoutError("配信設定を確認できません",409);
  const jobs=proposal.job_picks??(proposal.job_snapshot?[proposal.job_snapshot]:[]);
  const ai=await generateNewsletter(staff,proposal.newsletter_config.theme,jobs,proposal.newsletter_config.channel);
  const q=new URLSearchParams({id:`eq.${proposal.id}`,staff_id:`eq.${staff.id}`,delivery_kind:"eq.newsletter"});
  await db(`scout_proposals?${q}`,{method:"PATCH",body:JSON.stringify({plan:{...proposal.plan,...ai.copy},model:ai.model,provenance:ai.provenance})});
  return {copy:ai.copy,model:ai.model};
}
export async function newsletterList(staff:Staff) {
  // 個人情報を持たない配信企画だけを返す。送信確認は所有者に限定する。
  return db<Proposal[]>(`scout_proposals?${new URLSearchParams({select:"id,newsletter_config,created_at,expires_at,model",staff_id:`eq.${staff.id}`,delivery_kind:"eq.newsletter",order:"created_at.desc",limit:"30"})}`);
}
