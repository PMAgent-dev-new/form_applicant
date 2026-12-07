import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { createBaseRecord, isLarkBaseConfigured } from "@/lib/larkBase";
import { joinPersonName, normalizePersonName } from "@/lib/person-name";
import { saveToSubmissionVault } from "@/lib/submissionVault";
import { neutralizeLarkTags } from '@/lib/lark-text';
import { formatSectionedNotification } from '@/lib/lark-notify-format';
import { isLarkWebhookAccepted, type LarkWebhookResult } from '@/lib/larkWebhookResult';
import { recordSubmissionAfterResponse, type SubmissionRecord } from '@/lib/submissionLedger';
import { readPrivacyConsent, PRIVACY_CONSENT_ERROR, privacyConsentMemo } from '@/lib/privacy-consent';

// 2027新卒 鈑金塗装職LP（/gulliver/newgraduate → 本番は /entry/gulliver/newgraduate）の
// 会社説明会お申し込み受付。
//   1) Lark Base(Bitable)「IDOM_新卒2027」テーブルへレコード登録（永続化／主処理。失敗時はエラー）
//   2) Lark チャットへ Webhook 通知（即時把握用／ベストエフォート。失敗しても申込は成功扱い）

// 投入先テーブル。既定は IDOM_新卒2027（tblfCA6cyDp8ZGao）。
const TABLE_ID = process.env.LARK_BASE_TABLE_ID_GULLIVER_BP || "tblfCA6cyDp8ZGao";

const isValidEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const cap = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

export async function POST(req: Request) {
  // 受付台帳。受け入れた時点で作り、応答を返したあとに finally で1回だけ記録する。
  let ledger: SubmissionRecord | null = null;
  const ledgerOutcome = (patch: Record<string, unknown>) => {
    if (ledger) ledger.outcome = { ...ledger.outcome, ...patch };
  };
  const respond = <T extends Response>(res: T): T => {
    if (ledger) ledger.outcome = { ...ledger.outcome, http_status: res.status };
    return res;
  };
  try {
    const form = await req.formData();

    // ハニーポット: 隠しフィールドに値があれば bot とみなし、黙って成功扱いで破棄。
    const honeypot = (form.get("company_url") || "").toString().trim();
    if (honeypot) {
      return NextResponse.json({ ok: true });
    }

    const privacyConsent = readPrivacyConsent({ accepted: form.get('privacyConsent') === 'true',
      policyVersion: form.get('privacyPolicyVersion'), policyUrl: form.get('privacyPolicyUrl') });
    if (!privacyConsent) return NextResponse.json({ error: `${PRIVACY_CONSENT_ERROR} 表示されない場合はページを再読み込みしてください。` }, { status: 400 });

    // 氏名は Lark の求職者名のルール「姓 名」（半角スペース1つ）にそろえる。新しい画面は姓・名の2欄、
    // 公開前に開いていた画面は1欄（name）で来るので、どちらも全角スペース・連続する空白・前後の空白を直す。
    const nameFromParts = normalizePersonName(form.get("lastName")) && normalizePersonName(form.get("firstName"))
      ? joinPersonName(form.get("lastName"), form.get("firstName"))
      : "";
    const name = cap(nameFromParts || normalizePersonName(form.get("name")), 100);
    const email = cap((form.get("email") || "").toString().trim(), 254);
    const tel = cap((form.get("tel") || "").toString().trim(), 32);
    const area = cap((form.get("area") || "").toString().trim(), 100);

    const errors: string[] = [];
    if (!name) errors.push("お名前は必須です。");
    if (!email) errors.push("メールアドレスは必須です。");
    else if (!isValidEmail(email)) errors.push("メールアドレスの形式が正しくありません。");
    if (!tel) errors.push("電話番号は必須です。");
    else if (!/^[0-9\-+() ]{10,}$/.test(tel)) errors.push("電話番号の形式が正しくありません。");

    if (errors.length > 0) {
      return NextResponse.json({ error: errors.join(" ") }, { status: 400 });
    }

    // 冪等キー。同じ人が同じ日に複数回送っても退避側の unique index で1行に畳まれる。
    // 日付は JST で取る（UTC だと 09:00 が境界になり、朝の申込が前日扱いで別キーになる）。
    // メールは大文字小文字を揃える。電話のハイフン有無は揃えない＝畳まれないだけで損失はない。
    const jstDate = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const submissionId = `entry-bp:${createHash("sha256")
      .update(`${email.toLowerCase()}|${tel}|${jstDate}`)
      .digest("hex")
      .slice(0, 32)}`;
    const vaultPayload = { name, email, tel, area, privacy_consent: privacyConsent } as Record<string, unknown>;
    // 受け入れ（検証・bot 判定を通過）。以降の戻り口は respond() で http_status を残し、finally で記録する。
    ledger = {
      source: "form_applicant/entry-bp",
      kind: "application",
      submissionId,
      profile: "mechanic",
      applicant: { name, email, tel, area },
      context: {
        privacy_consent: privacyConsent,
        // IP アドレスと Cookie の値は台帳に入れない（使い道が無く、漏れたときの害だけが増える）。
        request: {
          referer: req.headers.get("referer") || "",
          user_agent: req.headers.get("user-agent") || "",
          host: req.headers.get("x-forwarded-host") || req.headers.get("host") || "",
        },
        environment: process.env.NODE_ENV,
      },
      notification: {},
      // このルートはメール・SMS・CAPI を呼ばず、LARK_SEND_BASE_ONLY も見ない。
      outcome: { notified: false, vaulted: false, email: "skipped", sms: "skipped", meta_capi: "skipped", openai_capi: "skipped", base_only: false },
    };
    let baseSaveFailed = "";
    let vaultSaved = false;

    // --- 1) Lark Base 登録（主処理）---
    // 認証情報が未設定（本番 env 未投入など）の場合はスキップし、チャット通知だけ行う。
    // これによりフォーム自体は止まらず、env 投入後に自動で Base 登録が有効化される。
    if (isLarkBaseConfigured()) {
      try {
        await createBaseRecord(TABLE_ID, {
          求職者名: name,
          メールアドレス: email,
          電話番号: tel || undefined,
          ステータス: "リード",
          登録職種: "板金/塗装技能士",
          応募日: Date.now(),
          クリエイティブ: "BP_2027新卒LP (/entry/gulliver/newgraduate)",
          対応履歴メモ: [area ? `希望勤務エリア: ${area}` : '', privacyConsentMemo(privacyConsent)].filter(Boolean).join('\n'),
        });
      } catch (e) {
        // ⚠️ 2026-09-24: ここで 502 を返していた。通知はこの後ろなので、Base が落ちると
        // 申込内容はどこにも残らず消える（2026-09-17〜24 の障害と同じ型）。
        // Base に入らなくても通知は出して申込は通す。
        baseSaveFailed = e instanceof Error ? e.message : String(e);
        console.error("[entry-bp] Lark Base 登録失敗:", e);
      }
    } else {
      baseSaveFailed = "Lark Base 認証情報が未設定";
      console.warn("[entry-bp] Lark Base 認証情報が未設定のため Base 登録をスキップ（チャット通知のみ）");
    }
    ledgerOutcome({ base: baseSaveFailed ? { ok: false, via: "none", error: baseSaveFailed.slice(0, 200) } : { ok: true, via: "direct" } });
    if (baseSaveFailed) {
      vaultSaved = await saveToSubmissionVault({
        source: "form_applicant/entry-bp",
        kind: "application",
        submissionId,
        profile: "mechanic",
        reason: `base save failed: ${baseSaveFailed}`,
        notified: false,
        payload: vaultPayload,
      });
      if (vaultSaved) ledgerOutcome({ vaulted: true });
    }

    // --- 2) Lark チャット通知（ベストエフォート）---
    let notified = false;
    const isProd = process.env.NODE_ENV === "production";
    const webhookUrl =
      process.env.LARK_WEBHOOK_URL_GULLIVER_BP_PROD ||
      process.env.LARK_WEBHOOK_URL_GULLIVER_BP ||
      (isProd ? process.env.LARK_WEBHOOK_URL_MECHANIC_PROD : process.env.LARK_WEBHOOK_URL_MECHANIC_TEST) ||
      process.env.LARK_WEBHOOK_URL_MECHANIC ||
      process.env.LARK_WEBHOOK_URL;

    if (webhookUrl) {
      // 見出しと空行で区切る（2026-12-07）。各行の「ラベル: 値」は従来のまま。
      const text = formatSectionedNotification(
        baseSaveFailed
          ? "⚠️Base未登録（手入力が必要）【2027新卒 鈑金塗装職LP / Gulliver】会社説明会のお申し込みが届きました"
          : "【2027新卒 鈑金塗装職LP / Gulliver】会社説明会のお申し込みが届きました",
        [
          {
            heading: "申込者",
            lines: [`お名前: ${name}`, `メール: ${email}`, tel ? `電話: ${tel}` : "", area ? `希望エリア: ${area}` : ""],
          },
          { heading: "経路", lines: ["経路: /entry/gulliver/newgraduate (BP / 2027新卒)"] },
          // Base に入っていないときは、後から退避行・手入力した行と突き合わせる鍵が要る。
          {
            heading: "Base 未登録",
            lines: baseSaveFailed ? [`受付ID: ${submissionId}`, `Base 未登録の理由: ${baseSaveFailed}`] : [],
          },
        ],
      );
      const payload = { msg_type: "text", content: { text: neutralizeLarkTags(text) } };
      // 台帳に残す通知（実際に送る本文）。送れたかは下で更新する。
      const ledgerNotification = { text: payload.content.text, sent: false, via: "webhook" };
      ledger.notification = ledgerNotification;

      try {
        const larkRes = await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(5000),
        });
        const larkData = (await larkRes.json().catch(() => ({}))) as LarkWebhookResult;
        // code の無い応答（空本文・非JSON）を成功とみなさない。
        if (!larkRes.ok || !isLarkWebhookAccepted(larkData)) {
          console.error("[entry-bp] Lark チャット通知失敗:", larkData);
        } else {
          notified = true;
          ledgerNotification.sent = true;
        }
      } catch (e) {
        console.error("[entry-bp] Lark チャット通知エラー:", e);
      }
    }
    ledgerOutcome({ notified });

    // Base に入っても、通知が出ていなければ誰も気づかない。退避に残して定期の監視で拾う
    // （Base に入らなかったときは上で退避済み）。
    if (!notified && !baseSaveFailed) {
      vaultSaved = await saveToSubmissionVault({
        source: "form_applicant/entry-bp",
        kind: "application",
        submissionId,
        profile: "mechanic",
        reason: webhookUrl ? "Lark通知に失敗（Base への保存は成功）" : "Lark通知先が未設定（Base への保存は成功）",
        notified: false,
        payload: vaultPayload,
      });
      if (vaultSaved) ledgerOutcome({ vaulted: true });
    }

    // ⚠️ Base にも通知にも退避にも残らないのに 200 を返すと、申込は無音で消える。
    // ここだけは申込者に再送してもらうしかない。
    if (baseSaveFailed && !notified && !vaultSaved) {
      console.error("[entry-bp] 申込がどこにも残らなかった", { submissionId });
      return respond(NextResponse.json(
        { error: "送信に失敗しました。時間をおいて再度お試しください。" },
        { status: 502 }
      ));
    }

    return respond(NextResponse.json({ ok: true }));
  } catch (error) {
    // 台帳: 受け入れ後の想定外の例外（受け入れ前なら ledger は null で何もしない）
    if (ledger) ledger.outcome = { ...ledger.outcome, http_status: 400, error: error instanceof Error ? error.name : "unknown" };
    return NextResponse.json({ error: "不正なリクエストです。" }, { status: 400 });
  } finally {
    if (ledger) recordSubmissionAfterResponse(ledger);
  }
}
