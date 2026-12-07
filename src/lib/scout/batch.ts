import { randomUUID } from "node:crypto";
import { db, dbAll, rpc } from "./db";
import { SCOUT_BATCH_LIMIT, ScoutError, assertScoutBatchAllowed } from "./config";
import { generatePlan } from "./ai";
import { groupCandidates, groupPickCandidates, SCOUT_ROLES, type ContactState, type Proposal } from "./groups";
import { contactKeys, eligibility, sameSnapshot, validateCopy } from "./policy";
import { draftRecord, sendDraft, snapshot } from "./service";
import { pickJobIds, pickReasons } from "./job-picks";
import { smsEligibility, smsContactKeys, validateSmsCopy } from "./newsletter-sms-policy";
import { smsPreflight } from "./newsletter-sms";
import { assertDeliveryEnabled, groupNewsletterCandidates, type DeliveryKind } from "./newsletter";
import { loadJob } from "./sources";
import { validateContactReview } from "./contact-review";
import type { ScoutMessage, ScoutMessageView, Staff } from "./types";

export type ScoutBatch = {
  delivery_kind?: DeliveryKind;
  label?: string | null;
  delivery_channel?: "email" | "sms";
  id: string;
  staff_id: string;
  proposal_id: string;
  status: "prepared" | "approved" | "paused" | "completed";
  created_at: string;
  expires_at: string;
  approved_at: string | null;
  send_until: string | null;
  total: number;
  active_message: string | null;
  last_error: string | null;
};
const uuid = (id: unknown): id is string =>
  typeof id === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
export async function proposalById(staff: Staff, id: unknown, delivery: DeliveryKind = "scout") {
  if (!uuid(id)) throw new ScoutError("提案を選択してください", 400);
  const rows = await db<Proposal[]>(
    `scout_proposals?${new URLSearchParams({ id: `eq.${id}`, staff_id: `eq.${staff.id}`, delivery_kind: `eq.${delivery}`, limit: "1" })}`,
  );
  if (!rows[0] || (rows[0].delivery_kind ?? "scout") !== delivery || Date.parse(rows[0].expires_at) <= Date.now())
    throw new ScoutError("提案の有効期限が切れました。作り直してください", 409);
  return rows[0];
}
async function groupSnapshot(proposal: Proposal) {
  const jobs = proposal.job_picks ?? (proposal.job_snapshot ? [proposal.job_snapshot] : []);
  if (proposal.delivery_kind !== "newsletter" && !jobs.length) throw new ScoutError("求人の記録を確認できません",409);
  const [data, locks, currentJob] = await Promise.all([
    snapshot(),
    dbAll<ContactState>(
      "scout_contact_locks",
      new URLSearchParams({
        select: "contact_key,last_sent_at,message:scout_messages(status)",
        order: "contact_key.asc",
      }),
    ),
    Promise.all(jobs.map(j => loadJob(j.id))),
  ]);
  if (!sameSnapshot(currentJob, jobs))
    throw new ScoutError(
      "求人が更新されました。AI提案から作り直してください",
      409,
    );
  if (proposal.delivery_kind === "newsletter") {
    if (!proposal.newsletter_config) throw new ScoutError("配信内容を確認できません",409);
    return { data, ...groupNewsletterCandidates(proposal.newsletter_config, data, locks) };
  }
  return { data, ...(proposal.job_picks ? groupPickCandidates(data, locks) : groupCandidates(proposal.plan, currentJob[0], data, locks)) };
}
export async function createProposal(
  staff: Staff,
  input: Record<string, unknown>,
) {
  if (input.kind === "picks") {
    const ids = pickJobIds(input.jobIds);
    const jobs = await Promise.all(ids.map(id => loadJob(id)));
    const rows = await db<Proposal[]>("scout_proposals", {method:"POST",body:JSON.stringify({
      id:randomUUID(),staff_id:staff.id,job_snapshot:jobs[0],job_picks:jobs,
      plan:{roles:[...SCOUT_ROLES],qualificationTerms:[],subject:jobs.length===3?"【RIDE JOB】ご登録情報を参考に選んだ求人3選":`【RIDE JOB】ご登録情報を参考にした求人のご案内（${jobs.length}件）`,
        body:"RIDE JOBにご登録いただきありがとうございます。\nご登録の職種・地域などを参考に、求人をピックアップしました。近隣エリアの求人も含まれるため、勤務地と仕事内容をご確認ください。",
        rationale:"登録内容を参考に担当者が候補者を選定します。求人への適合・通勤可否は未確認です。",checks:[]},
      model:"staff-picks-v1",provenance:{kind:"picks",candidateDataSent:false},
      expires_at:new Date(Date.now()+24*3600000).toISOString(),
    })});
    return readProposal(staff, rows[0].id);
  }
  if (typeof input.jobId !== "string")
    throw new ScoutError("求人を選択してください", 400);
  const job = await loadJob(input.jobId);
  const ai = await generatePlan(staff, job);
  const rows = await db<Proposal[]>("scout_proposals", {
    method: "POST",
    body: JSON.stringify({
      id: randomUUID(),
      staff_id: staff.id,
      job_snapshot: job,
      plan: ai.plan,
      model: ai.model,
      provenance: {
        inputHash: ai.inputHash,
        promptVersion: ai.promptVersion,
        usage: ai.usage,
        provider: "anthropic",
        candidateDataSent: false,
      },
      expires_at: new Date(Date.now() + 24 * 3600000).toISOString(),
    }),
  });
  return readProposal(staff, rows[0].id);
}
export async function readProposal(staff: Staff, id: unknown, delivery: DeliveryKind = "scout") {
  const proposal = await proposalById(staff, id, delivery);
  const { groups, excluded } = await groupSnapshot(proposal);
  await db("scout_audit", {
    method: "POST",
    body: JSON.stringify({
      staff_id: staff.id,
      event: "group_candidates_viewed",
      detail: {
        proposalId: proposal.id,
        delivery,
        count: groups.reduce((n, g) => n + g.candidates.length, 0),
      },
    }),
  });
  return { proposal, groups, excluded, maxRecipients: SCOUT_BATCH_LIMIT };
}

type Selection = {
  groupId: string;
  candidateIds: string[];
  subject: string;
  body: string;
};
export function validateSelections(value: unknown, channel: "email" | "sms" = "email"): Selection[] {
  if (!Array.isArray(value) || !value.length || value.length > 300)
    throw new ScoutError("送信するグループを選択してください", 400);
  const seen = new Set<string>();
  const groups = new Set<string>();
  return value.map((v) => {
    if (
      !v ||
      typeof v.groupId !== "string" ||
      groups.has(v.groupId) ||
      !Array.isArray(v.candidateIds) ||
      !v.candidateIds.length
    )
      throw new ScoutError("グループの選択を確認してください", 400);
    groups.add(v.groupId);
    for (const id of v.candidateIds) {
      if (typeof id !== "string" || id.length > 150 || seen.has(id))
        throw new ScoutError("対象者が重複しているか選択が不正です", 400);
      seen.add(id);
    }
    if (seen.size > SCOUT_BATCH_LIMIT)
      throw new ScoutError(`1回の送信は${SCOUT_BATCH_LIMIT}人までです`, 400);
    try {
      return {
        groupId: v.groupId,
        candidateIds: v.candidateIds,
        ...(channel === "sms" ? validateSmsCopy : validateCopy)(v.subject, v.body),
      };
    } catch (e) {
      throw new ScoutError((e as Error).message, 400);
    }
  });
}

export async function prepareBatch(
  staff: Staff,
  input: Record<string, unknown>,
  delivery: DeliveryKind = "scout",
) {
  if (delivery === "newsletter" && input.newsletterConfirmed !== true)
    throw new ScoutError("配信対象と本文・他担当の対応状況を確認してください",400);
  const review = delivery === "newsletter" ? {contactPurpose:"newsletter" as const, newsletterConfirmed:true as const,newsletterNoticeVersion:"2026-12-07-newsletter-v1"} : validateContactReview(input);
  const proposal = await proposalById(staff, input.proposalId, delivery);
  const channel = proposal.newsletter_config?.channel ?? "email";
  const selections = validateSelections(input.selections, channel);
  if (delivery === "scout" && proposal.job_picks && review.contactPurpose !== "condition_inquiry")
    throw new ScoutError("ピックアップは条件未確認の案内として記録します", 400);
  const reasons = delivery === "scout" && proposal.job_picks ? pickReasons(input.pickReasons, proposal.job_picks.length) : [];
  const { data, groups } = await groupSnapshot(proposal);
  const selectedIds = new Set(selections.flatMap(s=>s.candidateIds));
  const sms = channel === "sms" ? await smsPreflight(data.candidates.filter(c=>selectedIds.has(c.id))) : null;
  if (sms?.blocked.length) throw new ScoutError("既存SMSの停止・送信履歴で除外された方がいます。対象を再確認してください",409);
  const id = randomUUID(),
    expiresAt = new Date(Date.now() + 15 * 60000).toISOString();
  const messages: ScoutMessage[] = [],
    tokens: ReturnType<typeof draftRecord>["token"][] = [];
  const contacts = new Set<string>();
  for (const selection of selections) {
    const group = groups.find((g) => g.id === selection.groupId);
    for (const candidateId of selection.candidateIds) {
      if (!group?.candidates.some((c) => c.id === candidateId))
        throw new ScoutError(
          "対象者の同意・停止・登録内容が変わりました。候補を再確認してください",
          409,
        );
      const candidate = data.candidates.find((c) => c.id === candidateId)!;
      const keys = channel === "sms" ? smsContactKeys(candidate) : contactKeys(candidate);
      if (keys.some((k) => contacts.has(k)))
        throw new ScoutError("同一連絡先が複数含まれています", 409);
      keys.forEach((k) => contacts.add(k));
      const e = (channel === "sms" ? smsEligibility : eligibility)(
        candidate,
        data.candidates,
        data.evidence,
        data.suppressed,
      );
      if (!e.allowed)
        throw new ScoutError("送信できない対象者が含まれています", 409);
      const draft = draftRecord(
        staff,
        candidate,
        e,
        proposal.job_snapshot,
        selection,
        expiresAt,
        review,
        proposal.job_picks ? { jobs: proposal.job_picks, reasons } : undefined,
        channel, sms?.unitYen ?? null,
      );
      messages.push({
        ...draft.message,
        batch_id: id,
        batch_index: messages.length,
      });
      tokens.push(draft.token);
    }
  }
  await rpc("scout_prepare_batch", {
    p_batch: {
      id,
      staff_id: staff.id,
      proposal_id: proposal.id,
      delivery_kind: delivery,
      delivery_channel: channel,
      label: proposal.newsletter_config?.title ?? null,
      total: messages.length,
      expires_at: expiresAt,
    },
    p_messages: messages,
    p_tokens: tokens,
  });
  return readBatch(staff, id, delivery);
}
async function ownedBatch(staff: Staff, id: unknown, delivery: DeliveryKind = "scout") {
  if (!uuid(id)) throw new ScoutError("送信グループを選択してください", 400);
  const batches = await db<ScoutBatch[]>(
    `scout_batches?${new URLSearchParams({ id: `eq.${id}`, staff_id: `eq.${staff.id}`, delivery_kind: `eq.${delivery}`, limit: "1" })}`,
  );
  if (!batches[0] || (batches[0].delivery_kind ?? "scout") !== delivery) throw new ScoutError("送信グループが見つかりません", 404);
  return batches[0];
}
const displayColumns =
  "id,delivery_channel,phone,sms_estimate,delivery_result,candidate_name,email,subject,from_email,reply_to,status,provider_id,created_at,sent_at,outcome,batch_index";
export async function readBatchMessage(
  staff: Staff,
  batchId: unknown,
  messageId: unknown,
  delivery: DeliveryKind = "scout",
) {
  const batch = await ownedBatch(staff, batchId, delivery);
  if (!uuid(messageId)) throw new ScoutError("文面を選択してください", 400);
  const rows = await db<ScoutMessageView[]>(
    `scout_messages?${new URLSearchParams({ select: displayColumns + ",body", id: `eq.${messageId}`, batch_id: `eq.${batch.id}`, staff_id: `eq.${staff.id}`, limit: "1" })}`,
  );
  if (!rows[0]) throw new ScoutError("文面が見つかりません", 404);
  return rows[0];
}
export async function readBatch(staff: Staff, id: unknown, delivery: DeliveryKind = "scout") {
  const batch = await ownedBatch(staff, id, delivery);
  const messages = await dbAll<ScoutMessageView>(
    "scout_messages",
    new URLSearchParams({
      select: displayColumns,
      batch_id: `eq.${batch.id}`,
      staff_id: `eq.${staff.id}`,
      order: "batch_index.asc",
    }),
  );
  const first = messages.find((m) => m.status === "draft") || messages[0];
  if (first)
    Object.assign(first, await readBatchMessage(staff, batch.id, first.id, delivery));
  return { batch, messages };
}
// 配送のたびに300人分の本文・同意原本をブラウザーへ再送しない。
async function batchProgress(staff: Staff, id: string, messageId?: string, delivery: DeliveryKind = "scout") {
  const batch = await ownedBatch(staff, id, delivery);
  const messages = messageId
    ? await db<ScoutMessageView[]>(
        `scout_messages?${new URLSearchParams({ select: displayColumns, id: `eq.${messageId}`, batch_id: `eq.${id}`, staff_id: `eq.${staff.id}`, limit: "1" })}`,
      )
    : [];
  return { batch, messages, partial: true as const };
}
export async function recentBatches(staff: Staff, delivery: DeliveryKind = "scout") {
  return db<ScoutBatch[]>(
    `scout_batches?${new URLSearchParams({ staff_id: `eq.${staff.id}`, delivery_kind: `eq.${delivery}`, order: "created_at.desc", limit: "30" })}`,
  );
}
export async function batchAction(
  staff: Staff,
  input: Record<string, unknown>,
  delivery: DeliveryKind = "scout",
) {
  if (!uuid(input.batchId))
    throw new ScoutError("送信グループを選択してください", 400);
  const id = input.batchId;
  await ownedBatch(staff, id, delivery);
  if (
    ["approve", "resume"].includes(String(input.action)) &&
    input.confirmed !== true
  )
    throw new ScoutError("対象者と最終文面を確認してください", 400);
  if (["approve", "resume", "pause"].includes(String(input.action))) {
    const result = await rpc<string>("scout_batch_action", {
      p_id: id,
      p_staff: staff.id,
      p_action: input.action,
    });
    if (result !== "ok")
      throw new ScoutError(
        result === "unresolved"
          ? "処理中の結果を確認できません。再送せず管理者に確認してください"
          : "期限・状態が変わりました。送信一覧を確認してください",
        409,
      );
    return readBatch(staff, id, delivery);
  }
  if (input.action !== "next")
    throw new ScoutError("操作を確認してください", 400);
  assertDeliveryEnabled(delivery);
  assertScoutBatchAllowed(id, delivery);
  const reserve = await rpc<{ status: string; messageId?: string }>(
    "scout_batch_reserve",
    { p_id: id, p_staff: staff.id },
  );
  if (reserve.status !== "reserved" || !reserve.messageId)
    return { ...(await batchProgress(staff, id, undefined, delivery)), step: reserve.status };
  try {
    const result = await sendDraft(staff, reserve.messageId, id, delivery);
    await rpc("scout_batch_finish_step", {
      p_id: id,
      p_staff: staff.id,
      p_message: reserve.messageId,
      p_error:
        result.status === "accepted"
          ? null
          : "送信結果が未確認のため中断しました",
    });
  } catch (e) {
    await rpc("scout_batch_finish_step", {
      p_id: id,
      p_staff: staff.id,
      p_message: reserve.messageId,
      p_error:
        e instanceof ScoutError
          ? e.code
          : "処理結果を確認できないため中断しました",
    });
  }
  return {
    ...(await batchProgress(staff, id, reserve.messageId, delivery)),
    step: "processed",
  };
}
