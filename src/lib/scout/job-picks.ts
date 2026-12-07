import { ScoutError } from "./config";
import type { ScoutJob, ScoutMessage } from "./types";

export function pickJobIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3 ||
      value.some(id => typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) ||
      new Set(value).size !== value.length)
    throw new ScoutError("重複のない公開求人を1〜3件選択してください", 400);
  return value;
}
export function messageJobs(m: Pick<ScoutMessage, "job_id" | "job_snapshot" | "job_picks" | "delivery_kind">): ScoutJob[] {
  const jobs = m.job_picks ?? (m.job_snapshot ? [m.job_snapshot] : []);
  if (m.delivery_kind === "newsletter" && !jobs.length && m.job_id === null) return [];
  pickJobIds(jobs.map(j => j.id));
  if (jobs[0].id !== m.job_id) throw new ScoutError("求人の記録を確認できません", 409);
  return jobs;
}
export function pickReasons(value: unknown, count: number): string[] {
  if (!Array.isArray(value) || value.length !== count || value.some(v =>
    typeof v !== "string" || !v.trim() || v.length > 240 || /[\x00-\x1f]|https?:|www\.|mailto:|<[^>]+>/i.test(v)))
    throw new ScoutError("各求人の紹介理由をURLなしの240文字以内で入力してください", 400);
  return value.map(v => v.trim());
}
