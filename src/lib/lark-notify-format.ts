/**
 * Lark の応募通知（text）を、見出しと空行で区切って読みやすく並べる。
 * 2026-12-07 三木さん「LARKへの通知が見にくいので、全体的に改行増やしてフォーマット見やすいように改善して。」
 *
 * - 各行の「ラベル: 値」はそのまま使う（ラベルの文言・区切りは変えない）。並びと空行だけを整える。
 * - 空のセクションは見出しごと出さない。
 */
export type NotificationSection = { heading: string; lines: string[] };

export function formatSectionedNotification(title: string, sections: NotificationSection[]): string {
  const blocks = sections
    .map(({ heading, lines }) => ({ heading, lines: lines.map((l) => l.trimEnd()).filter(Boolean) }))
    .filter(({ lines }) => lines.length > 0)
    .map(({ heading, lines }) => [`【${heading}】`, ...joinWithGaps(lines)].join('\n'));
  return [title.trim(), ...blocks].join('\n\n');
}

/** 複数行にわたる行（広告の本文など）は前に空行を入れ、1行のものと混ざらないようにする。 */
function joinWithGaps(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (line.includes('\n') && out.length > 0 && out[out.length - 1] !== '') out.push('');
    out.push(line);
  }
  return out;
}

/**
 * 広告欄の行（applicationNotificationLines の戻り値）を分ける。
 * - 応募時備考は応募者のセクションへ
 * - 1行のもの（流入元・投稿リンク・見出し・説明など）を先に、複数行のもの（本文など）を後ろに
 */
export function splitNotificationLines(lines: string[]): { remarks: string[]; single: string[]; multi: string[] } {
  const remarks = lines.filter((l) => l.startsWith('応募時備考:'));
  const rest = lines.filter((l) => !l.startsWith('応募時備考:'));
  return {
    remarks,
    single: rest.filter((l) => !l.includes('\n')),
    multi: rest.filter((l) => l.includes('\n')),
  };
}

/**
 * 備考・1行・複数行を合わせて maxBytes に収める（従来の applicationNotificationText と同じ上限・同じ続きの注記）。
 * 備考 → 1行 → 複数行 の順に残し、はみ出した分を切る。注記は最後に残った項目の末尾に付ける（その項目のセクションに留まる）。
 */
export function budgetNotificationParts(
  parts: { remarks: string[]; single: string[]; multi: string[] },
  maxBytes = 10000,
): { remarks: string[]; single: string[]; multi: string[] } {
  const encoder = new TextEncoder();
  const bytes = (v: string) => encoder.encode(v).length;
  const all = [...parts.remarks, ...parts.single, ...parts.multi];
  if (bytes(all.join('\n')) <= maxBytes) return parts;
  const suffix = '\n（続きはLark応募記録を確認）';
  const budget = Math.max(0, maxBytes - bytes(suffix));
  const kept: string[] = [];
  let used = 0;
  for (const line of all) {
    const sep = kept.length ? 1 : 0;
    if (used + sep + bytes(line) <= budget) { kept.push(line); used += sep + bytes(line); continue; }
    let part = '', b = used + sep;
    for (const ch of line) { const n = bytes(ch); if (b + n > budget) break; b += n; part += ch; }
    if (part) kept.push(part);
    break;
  }
  if (kept.length) kept[kept.length - 1] += suffix; else kept.push(suffix.trimStart());
  const nRemarks = Math.min(kept.length, parts.remarks.length);
  const nSingle = Math.min(kept.length - nRemarks, parts.single.length);
  return {
    remarks: kept.slice(0, nRemarks),
    single: kept.slice(nRemarks, nRemarks + nSingle),
    multi: kept.slice(nRemarks + nSingle),
  };
}
