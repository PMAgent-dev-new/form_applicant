import { createHmac, randomUUID } from "node:crypto";
import { db, dbAll, rpc } from "./db";
import {
  scoutConfig,
  senderConfig,
  scoutGmailUserEmail,
  ScoutError,
  SCOUT_COOLDOWN_HOURS,
  assertScoutBatchAllowed,
} from "./config";
import { loadCandidates, loadEvidence, loadJob, syncStop, syncSmsStop } from "./sources";
import {
  contactKeys,
  digest,
  eligibility,
  emailKey,
  normalizeEmail,
  sameSnapshot,
  validateCopy,
} from "./policy";
import { sendGmailMessage } from "@/lib/email/gmail-client";
import { scoutSenderReady } from "./readiness";
import { messageJobs } from "./job-picks";
import { smsEligibility, smsContactKeys, mobileNumber, phoneKey, smsEstimate } from "./newsletter-sms-policy";
import { smsPreflight, sendNewsletterSms } from "./newsletter-sms";
import { assertDeliveryEnabled, type DeliveryKind } from "./newsletter";
import { validateContactReview, type ContactReview } from "./contact-review";
import { engagementUrl, scoutEmailHtml, TRACKING_NOTICE, TRACKING_VERSION } from "./engagement";
import type {
  Candidate,
  Eligibility,
  ScoutJob,
  ScoutMessage,
  Staff,
} from "./types";

export async function snapshot() {
  const [candidates, evidence, stops] = await Promise.all([
    loadCandidates(),
    loadEvidence(),
    dbAll<{ email_key: string }>(
      "scout_suppressions",
      new URLSearchParams({ select: "email_key", order: "email_key.asc" }),
    ),
  ]);
  return {
    candidates,
    evidence,
    suppressed: new Set(stops.map((s) => s.email_key)),
  };
}
const tokenFor = (id: string) =>
  createHmac("sha256", scoutConfig().secret)
    .update(`unsubscribe:${id}`)
    .digest("base64url");
const unsubscribeUrl = (id: string) =>
  `${scoutConfig().publicUrl}/scout/unsubscribe?token=${tokenFor(id)}`;
function ensureEligible(
  candidate: Candidate | undefined,
  s: Awaited<ReturnType<typeof snapshot>>,
  channel: "email" | "sms" = "email",
) {
  if (!candidate) throw new ScoutError("候補者が見つかりません", 404);
  const result = (channel === "sms" ? smsEligibility : eligibility)(candidate, s.candidates, s.evidence, s.suppressed);
  if (!result.allowed) throw new ScoutError(result.reasons.join("。"), 409);
  return { candidate, result };
}
export function draftRecord(
  staff: Staff,
  candidate: Candidate,
  result: Eligibility,
  job: ScoutJob | null,
  copy: { subject: string; body: string },
  expiresAt: string,
  review: ContactReview | { contactPurpose: "newsletter"; newsletterConfirmed: true; newsletterNoticeVersion?: string },
  picks?: { jobs: ScoutJob[]; reasons: string[] },
  channel: "email" | "sms" = "email",
  unitYen: number | null = null,
) {
  const sender = senderConfig();
  const id = randomUUID();
  // 確認案内には給与保障等を含む求人タイトルを自動で付け足さない。
  const newsletter = review.contactPurpose === "newsletter";
  if (!newsletter && !job) throw new ScoutError("求人を選択してください", 400);
  const jobHeading = !job ? "" : review.contactPurpose === "condition_inquiry"
    ? `【確認対象の求人】\n${job.company}`
    : `【ご紹介する求人】\n${job.company}\n${job.title}`;
  const jobDetails = newsletter ? (picks?.jobs.length ? "【公開求人のご案内】\n" + picks.jobs.map((j,i) => `${i+1}. ${j.company}\n勤務地：${j.region || "求人詳細をご確認ください"}\n${engagementUrl(id,"click",j.id,"newsletter")}`).join("\n\n") : "") : picks
    ? `【${picks.jobs.length===3?"おすすめ求人3選":`おすすめ求人（${picks.jobs.length}件）`}】\n` + picks.jobs.map((j,i) =>
      `${i+1}. ${j.company}\n勤務地：${j.region || "求人詳細をご確認ください"}\n${picks.reasons[i]}\n${engagementUrl(id,"click",j.id)}`).join("\n\n")
    : `${jobHeading}\n勤務地：${job!.region || "求人詳細をご確認ください"}\n${engagementUrl(id,"click",job!.id)}`;
  const responseLine = newsletter ? (picks?.jobs.length ? "ご興味のある求人がありましたら、ご返信ください。応募条件や現在のご希望を担当者が確認したうえでご案内します。" : "") : picks ? "ご興味のある求人の番号や、ご希望の勤務地をこのメールにご返信ください。応募条件・通勤可否を担当者が確認したうえでご案内します。" : "ご興味・ご質問がありましたら、このメールにご返信ください。";
  let body = `${candidate.name}様\n\n${copy.body}\n\n${jobDetails}\n\n${responseLine}\n\nRIDE JOB（株式会社PM Agent）\n担当：${staff.display_name}\n${sender.address}\n返信先：${sender.replyTo}\n\n${newsletter ? "求人案内・メルマガ（スカウトを含む）" : "スカウトメール"}の配信停止：\n${unsubscribeUrl(id)}\n※配信停止後も、お申し込み済みの応募・選考に必要なご連絡は継続します。\n${TRACKING_NOTICE}`;
  if (channel === "sms") {
    if (!newsletter) throw new ScoutError("SMSはメルマガの送信確認から操作してください",400);
    const jobLine = job ? `\n求人：${job.company}（${job.region}）\n${engagementUrl(id,"click",job.id,"newsletter","sms")}` : "";
    body = `${candidate.name}様\nRIDE JOBです。\n${copy.body}${jobLine}\nご相談：${sender.replyTo}\nSMS配信停止：${unsubscribeUrl(id)}\n計測・個人情報：https://ridejob.jp/entry/privacy\n株式会社PM Agent ※送信専用`;
    try { smsEstimate(body,unitYen); } catch(e) { throw new ScoutError((e as Error).message,400); }
  }
  const row: ScoutMessage = {
    id,
    staff_id: staff.id,
    candidate_id: candidate.id,
    candidate_name: candidate.name,
    candidate_snapshot: candidate,
    email: normalizeEmail(candidate.email),
    delivery_channel: channel,
    phone: channel === "sms" ? mobileNumber(candidate.phone) : null,
    recipient_key: channel === "sms" ? phoneKey(candidate.phone) : emailKey(candidate.email),
    sms_estimate: channel === "sms" ? smsEstimate(body,unitYen) : null,
    contact_keys: channel === "sms" ? smsContactKeys(candidate) : contactKeys(candidate),
    delivery_kind: newsletter ? "newsletter" : "scout",
    job_id: job?.id ?? null,
    job_snapshot: job,
    ...(picks ? { job_picks: picks.jobs } : {}),
    subject: copy.subject,
    body,
    from_email: sender.from,
    reply_to: sender.replyTo,
    consent_snapshot: {
      evidence: result.evidence,
      larkConsentDate: candidate.consentDate,
      larkConsentMethod: candidate.consentMethod,
      checkedAt: new Date().toISOString(),
      ...review,
      checkedBy: staff.id,
    },
    expires_at: expiresAt,
    created_at: new Date().toISOString(),
    status: "draft",
    provider_id: null,
    sent_at: null,
    outcome: "none",
    tracking_version: TRACKING_VERSION,
  };
  return {
    message: row,
    token: {
      token_hash: digest(tokenFor(id)),
      email_key: channel === "sms" ? phoneKey(candidate.phone) : emailKey(candidate.email),
      delivery_channel: channel,
      phone: channel === "sms" ? mobileNumber(candidate.phone) : null,
      email: candidate.email,
      message_id: id,
    },
  };
}

export async function createDraft(
  staff: Staff,
  input: Record<string, unknown>,
) {
  const review = validateContactReview(input);
  let copy: { subject: string; body: string };
  try {
    copy = validateCopy(input.subject, input.body);
  } catch (e) {
    throw new ScoutError((e as Error).message, 400);
  }
  if (typeof input.candidateId !== "string" || typeof input.jobId !== "string")
    throw new ScoutError("候補者と求人を選択してください", 400);
  const [s, job] = await Promise.all([snapshot(), loadJob(input.jobId)]);
  const { candidate, result } = ensureEligible(
    s.candidates.find((c) => c.id === input.candidateId),
    s,
  );
  const { message: row, token } = draftRecord(
    staff,
    candidate,
    result,
    job,
    copy,
    new Date(Date.now() + 15 * 60_000).toISOString(),
    review,
  );
  const id = row.id;
  const saved = await db<ScoutMessage[]>("scout_messages", {
    method: "POST",
    body: JSON.stringify(row),
  });
  await db("scout_unsubscribe_tokens", {
    method: "POST",
    body: JSON.stringify(token),
  });
  await db("scout_audit", {
    method: "POST",
    body: JSON.stringify({
      staff_id: staff.id,
      message_id: id,
      event: "draft_confirmed",
    }),
  });
  return saved[0];
}

export async function sendDraft(staff: Staff, id: string, batchId?: string, delivery: DeliveryKind = "scout") {
  const config = scoutConfig();
  assertDeliveryEnabled(delivery);
  assertScoutBatchAllowed(batchId, delivery);
  const cooldown = SCOUT_COOLDOWN_HOURS;
  if (!/^[0-9a-f-]{36}$/i.test(id))
    throw new ScoutError("送信IDが正しくありません", 400);
  const rows = await db<ScoutMessage[]>(
    `scout_messages?${new URLSearchParams({ id: `eq.${id}`, staff_id: `eq.${staff.id}`, delivery_kind: `eq.${delivery}`, limit: "1" })}`,
  );
  const m = rows[0];
  if (!m || (m.delivery_kind ?? "scout") !== delivery) throw new ScoutError("下書きが見つかりません", 404);
  if (delivery === "newsletter" && (!batchId || !m.batch_id)) throw new ScoutError("配信の最終確認から送信してください", 409);
  if (m.batch_id && m.batch_id !== batchId)
    throw new ScoutError("グループの最終確認から送信してください", 409);
  if (m.status !== "draft")
    return { id, status: m.status, providerId: m.provider_id };
  if (Date.parse(m.expires_at) <= Date.now())
    throw new ScoutError(
      "確認画面の有効期限が切れました。文面を確認し直してください",
      409,
    );
  const channel = m.delivery_channel ?? "email";
  if (channel === "sms" && process.env.NEWSLETTER_SMS_ENABLED !== "true") throw new ScoutError("SMS送信は準備中です",409);
  const sender = senderConfig();
  if (channel === "email" && !await scoutSenderReady())
    throw new ScoutError("送信元メールの接続を確認してください", 503);
  const authUser = channel === "email" ? scoutGmailUserEmail() : "";
  if (
    sender.from !== m.from_email ||
    sender.replyTo !== m.reply_to ||
    !config.publicUrl.startsWith("https:") ||
    !m.body.includes(unsubscribeUrl(id)) ||
    (channel === "email" && !m.body.includes(sender.address))
  )
    throw new ScoutError(
      "送信設定が変わりました。文面を確認し直してください",
      409,
    );
  const storedJobs = messageJobs(m);
  const [s, jobs] = await Promise.all([snapshot(), Promise.all(storedJobs.map(j => loadJob(j.id)))]);
  const { candidate, result } = ensureEligible(
    s.candidates.find((c) => c.id === m.candidate_id),
    s, channel,
  );
  if (channel === "sms") {
    const check = await smsPreflight([candidate]);
    if (check.blocked.length || !check.ready || !m.sms_estimate || check.unitYen !== m.sms_estimate.unitYen || !m.phone || m.phone !== mobileNumber(candidate.phone)) throw new ScoutError("SMSの停止・料金・接続状態が変わりました。確認し直してください",409);
  }
  if (
    !sameSnapshot(candidate, m.candidate_snapshot) ||
    normalizeEmail(candidate.email) !== m.email ||
    JSON.stringify(channel === "sms" ? smsContactKeys(candidate) : contactKeys(candidate)) !== JSON.stringify(m.contact_keys) ||
    !sameSnapshot(jobs, storedJobs)
  )
    throw new ScoutError(
      "候補者または求人が更新されました。文面を確認し直してください",
      409,
    );
  // 原本再確認の時刻を残してから、DBトランザクションで接触制限と二重送信を判定。
  await db("scout_audit", {
    method: "POST",
    body: JSON.stringify({
      staff_id: staff.id,
      message_id: id,
      event: "eligibility_rechecked",
      detail: {
        consentSource: result.evidence!.source,
        consentSubmissionId: result.evidence!.submissionId,
      },
    }),
  });
  const claim = await rpc<string>("scout_claim", {
    p_id: id,
    p_staff: staff.id,
    p_cooldown_hours: cooldown,
  });
  if (claim !== "claimed") {
    if (["accepted", "sending", "unknown"].includes(claim))
      return { id, status: claim };
    const labels: Record<string, string> = {
      cooldown: "同じ連絡先への送信間隔が空いていません",
      unresolved:
        "前回の送信結果が未確認です。再送せず管理者に確認してください",
      suppressed: "この連絡先は配信停止中です",
      expired: "確認画面の有効期限が切れました",
    };
    throw new ScoutError(labels[claim] || "送信を開始できません", 409);
  }
  // これ以降、例外でも自動再送しない。送信結果の保存に失敗した場合もsendingが接触を止める。
  let status: "accepted" | "unknown" = "unknown";
  let providerId: string | null = null;
  try {
    const stopped = await db<{ email_key: string }[]>(
      `scout_suppressions?${new URLSearchParams({ select: "email_key", email_key: `eq.${channel === "sms" ? phoneKey(candidate.phone) : emailKey(candidate.email)}` })}`,
    );
    if (stopped.length) throw new Error("suppressed");
    if (channel === "sms") {
      const receipt=await sendNewsletterSms(m);
      status="accepted"; providerId=receipt.providerId;
    } else {
    const result = await sendGmailMessage({
      from: m.from_email,
      authUser,
      fromName: sender.name,
      replyTo: m.reply_to,
      to: m.email,
      subject: m.subject,
      textBody: m.body,
      htmlBody: scoutEmailHtml(m.body, m.id, m.tracking_version === TRACKING_VERSION),
      unsubscribeUrl: `${config.publicUrl}/api/scout/unsubscribe?token=${tokenFor(id)}`,
    });
    status = "accepted";
    providerId = result.messageId ?? null;
    }
  } catch {
    /* 受理された可能性を除外できないためunknown。メール本文・エラー詳細はログに出さない。 */
  }
  await rpc("scout_finish", {
    p_id: id,
    p_staff: staff.id,
    p_status: status,
    p_provider: providerId,
  });
  return { id, status, providerId };
}

export async function unsubscribe(token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token))
    throw new ScoutError("配信停止リンクを確認してください", 400);
  const key = await rpc<string | null>("scout_unsubscribe", {
    p_token_hash: digest(token),
  });
  if (!key) throw new ScoutError("配信停止リンクを確認してください", 400);
  try {
    const rows = await db<{ email: string; delivery_channel?: string; phone?: string }[]>(
      `scout_unsubscribe_tokens?${new URLSearchParams({ select: "email,delivery_channel,phone", token_hash: `eq.${digest(token)}`, limit: "1" })}`,
    );
    const all = await loadCandidates();
    if (rows[0].delivery_channel === "sms") await syncSmsStop(rows[0].phone ?? "", all);
    else await syncStop(rows[0].email, all);
    await db(
      `scout_suppressions?${new URLSearchParams({ email_key: `eq.${key}` })}`,
      {
        method: "PATCH",
        body: JSON.stringify({ lark_synced_at: new Date().toISOString() }),
      },
    );
  } catch {
    /* 自社の停止は保存済み。Lark反映保留を管理画面に表示し、担当者が再実行する。 */
  }
  return { stopped: true };
}
