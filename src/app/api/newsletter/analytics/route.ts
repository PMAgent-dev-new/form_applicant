import { NextRequest } from "next/server";
import { json, protectedHandler } from "@/lib/scout/auth";
import { rpc } from "@/lib/scout/db";
import { analyticsFilter } from "@/lib/scout/analytics";
export const dynamic="force-dynamic";
export async function GET(req:NextRequest) {
 return protectedHandler(req,async()=>{
  const f=analyticsFilter(req.nextUrl.searchParams);
  const report=await rpc<Record<string,unknown>>("newsletter_analytics",{p_from:f.start,p_until:f.until,p_job:f.job,p_staff:f.staff,p_batch:f.batch});
  return json({...report,period:{from:f.from,to:f.to,timezone:"Asia/Tokyo"},definitions:{time:"送信開始日（未送信は作成日）",recipient:"メールアドレスまたは電話番号単位の送信先数",engagement:"反応のある配信の数。既知の自動アクセスは除外。人による操作を保証する値ではありません",application:"送信から30日以内・同じ送信先と案内求人・UTM一致の応募受付件数。テストと受付エラーは除外",failure:"メールの到達は未計測。SMSは媒体の到達・失敗を取得。結果不明と処理中を別表示",outcome:"返信・面談・辞退は担当者による最新状況の記録（累積ではありません）"}});
 });
}
