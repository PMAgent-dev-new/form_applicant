import { ScoutError } from "./config";
import { groupPickCandidates, SCOUT_ROLES, type ContactState, type ScoutRole } from "./groups";
import { matchesRole, validateCopy } from "./policy";
import { pickJobIds } from "./job-picks";
import { smsEligibility, smsContactKeys, validateSmsCopy } from "./newsletter-sms-policy";
import type { Candidate, ConsentEvidence } from "./types";

export type DeliveryKind = "scout" | "newsletter";
export const NEWSLETTER_THEMES = {
  preparation: "転職活動の準備",
  priorities: "仕事選びの条件整理",
  jobs: "公開求人のご案内",
} as const;
export type NewsletterConfig = {
  channel: "email" | "sms";
  title: string;
  theme: keyof typeof NEWSLETTER_THEMES;
  roles: ScoutRole[];
  regions: string[];
};
export const PREFECTURES = "北海道 青森県 岩手県 宮城県 秋田県 山形県 福島県 茨城県 栃木県 群馬県 埼玉県 千葉県 東京都 神奈川県 新潟県 富山県 石川県 福井県 山梨県 長野県 岐阜県 静岡県 愛知県 三重県 滋賀県 京都府 大阪府 兵庫県 奈良県 和歌山県 鳥取県 島根県 岡山県 広島県 山口県 徳島県 香川県 愛媛県 高知県 福岡県 佐賀県 長崎県 熊本県 大分県 宮崎県 鹿児島県 沖縄県".split(" ");

export function newsletterInput(input: Record<string, unknown>) {
  if (input.channel !== "email" && input.channel !== "sms") throw new ScoutError("メールかSMSを選択してください",400);
  const channel: "email" | "sms" = input.channel;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title || title.length > 100 || /[\x00-\x1f<>]/.test(title))
    throw new ScoutError("管理用の配信名を100文字以内で入力してください", 400);
  if (typeof input.theme !== "string" || !Object.hasOwn(NEWSLETTER_THEMES, input.theme))
    throw new ScoutError("配信テーマを選択してください", 400);
  const choices = (value: unknown, allowed: readonly string[]): string[] => {
    if (!Array.isArray(value) || value.length > allowed.length || value.some(v => typeof v !== "string" || !allowed.includes(v)) || new Set(value).size !== value.length)
      throw new ScoutError("対象の職種・地域を確認してください", 400);
    return value;
  };
  const roles = choices(input.roles, SCOUT_ROLES) as ScoutRole[];
  if (!roles.length) throw new ScoutError("対象職種を1つ以上選択してください", 400);
  const regions = choices(input.regions, PREFECTURES);
  const ids = Array.isArray(input.jobIds) && input.jobIds.length === 0 ? [] : pickJobIds(input.jobIds);
  if (channel === "sms" && ids.length > 1) throw new ScoutError("SMSに載せる求人は1件までです",400);
  if (input.theme === "jobs" && !ids.length) throw new ScoutError("求人案内には公開求人を1件以上選択してください", 400);
  return { config: { channel, title, theme: input.theme as NewsletterConfig["theme"], roles, regions } as NewsletterConfig, ids };
}

export function newsletterTemplate(theme: NewsletterConfig["theme"], channel: "email" | "sms" = "email") {
  if (channel === "sms") return validateSmsCopy("【RIDE JOB】" + NEWSLETTER_THEMES[theme], {preparation:"転職を考え始めたら、これまでのお仕事や希望条件を整理してみませんか。すぐの転職が決まっていない方も、担当者へメールでご相談いただけます。",priorities:"勤務地・仕事内容・勤務時間など、次のお仕事で大切にしたい条件はありますか。ご希望の変更やご相談は、担当者へメールでお知らせください。",jobs:"公開求人をご案内します。勤務地や仕事内容をご確認いただき、ご関心があれば担当者へメールでご相談ください。応募条件は確認のうえご案内します。"}[theme]);
  const copy = {
    preparation: {
      subject: "【RIDE JOB】転職を考え始めたときの準備について",
      body: "RIDE JOBにご登録いただきありがとうございます。\n\n転職を考え始めたら、これまでのお仕事・お持ちの免許や資格・希望する働き方を整理しておくと、求人を比較しやすくなります。すぐに転職するか決まっていなくても、ご希望を整理するところからご相談いただけます。\n\n今のお仕事探しの状況や、気になることがありましたら、このメールにご返信ください。",
    },
    priorities: {
      subject: "【RIDE JOB】次のお仕事で大切にしたい条件はありますか",
      body: "RIDE JOBにご登録いただきありがとうございます。\n\n勤務地、仕事内容、勤務時間など、次のお仕事で大切にしたい条件を書き出してみませんか。「必ず満たしたいこと」と「相談できること」を分けておくと、求人を比べるときの目安になります。\n\nご希望が変わった場合や、ご相談したいことがありましたら、このメールにご返信ください。担当者が内容を確認してご案内します。",
    },
    jobs: {
      subject: "【RIDE JOB】公開求人のご案内",
      body: "RIDE JOBにご登録いただきありがとうございます。\n\n現在公開されている求人をご案内します。勤務地や仕事内容をご確認いただき、気になる求人がありましたら、このメールにご返信ください。\n\n応募条件や現在のご希望を担当者が確認したうえで、詳しくご案内します。",
    },
  }[theme];
  return validateCopy(copy.subject, copy.body);
}

export function groupNewsletterCandidates(
  config: NewsletterConfig,
  data: { candidates: Candidate[]; evidence: ConsentEvidence[]; suppressed: Set<string> },
  locks: ContactState[], now = Date.now(),
) {
  return groupPickCandidates(data, locks, now, candidate =>
    config.roles.some(role => role === "製造・組立" ? /製造|組立/.test(candidate.role) : matchesRole(candidate.role, role)) &&
    (!config.regions.length || config.regions.some(region => candidate.region.startsWith(region))),
    config.channel === "sms" ? smsEligibility : undefined,
    config.channel === "sms" ? smsContactKeys : undefined,
  );
}

export function assertDeliveryEnabled(kind: DeliveryKind) {
  if (process.env.SCOUT_SEND_ENABLED !== "true" || (kind === "newsletter" && process.env.NEWSLETTER_SEND_ENABLED !== "true"))
    throw new ScoutError("実送信はまだ有効になっていません", 409);
}
