/** Lark text fields may be plain text or rich-text segments. */
export function larkFieldText(value: unknown): string {
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? value.map(part =>
    part && typeof part === 'object' && typeof part.text === 'string' ? part.text : '',
  ).join('') : '';
}

/** Legacy notification markers are read-only during/after the field migration. */
export function larkNotificationSent(fields: Record<string, unknown>, submissionId: string, legacyMemo: boolean): boolean {
  return fields['Lark通知送信済み'] === true || (legacyMemo
    && larkFieldText(fields['対応履歴メモ']).includes(`[lark_notified:${submissionId}]`));
}

// Phase 2 (2026-12-01): every production reader uses the dedicated fields, so
// the driver memo no longer receives system markers. Legacy markers stay readable.
export const DRIVER_LEGACY_MEMO_WRITE = false;
// 整備士DB・LIFT JOB DB の同意の記録（2026-12-01）。専用の列（プライバシーポリシー同意記録・求人案内配信同意記録）に書く。
// 第1段階は対応履歴メモにも今までどおり書き、第2段階で false にしてメモへ書くのをやめる（営業が読む欄のため）。
export const NON_DRIVER_CONSENT_MEMO_WRITE = true;
export function driverSubmissionMemo(submissionId: string): string {
  return DRIVER_LEGACY_MEMO_WRITE && submissionId ? `[submission_id:${submissionId}]` : '';
}
export function larkNotificationUpdate(memo: unknown, submissionId: string, driver: boolean): Record<string, string | boolean> {
  const fields: Record<string, string | boolean> = { 'Lark通知送信済み': true };
  if (driver && DRIVER_LEGACY_MEMO_WRITE) {
    const text = larkFieldText(memo);
    const marker = `[lark_notified:${submissionId}]`;
    fields['対応履歴メモ'] = text.includes(marker) ? text : [text, marker].filter(Boolean).join('\n');
  }
  return fields;
}
