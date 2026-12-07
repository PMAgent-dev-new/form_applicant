/**
 * 応募者の氏名を Lark の求職者レコードのルール「姓 半角スペース 名」（例: 田中 順）にそろえる。
 *
 * Lark では氏名検索でヒットさせるためにこの形で管理している。全角スペース・スペースなし・
 * 苗字の重複・姓名の逆が届くと手で直すことになるため、フォームは姓・名の2欄で受け、
 * 送るときにここで半角スペース1つでつなぐ。受け付ける側でも同じ正規化をかける
 * （公開前に開いていた古い画面からの送信への備え）。
 */

/** 全角スペースを含む空白を半角スペース1つにまとめ、前後の空白を除く。文字列以外は空文字。 */
export function normalizePersonName(value: unknown): string {
  if (typeof value !== 'string') return '';
  // JS の \s は全角スペース（U+3000）も含む
  return value.replace(/\s+/g, ' ').trim();
}

/** 姓・名を「姓 名」（半角スペース1つ）でつなぐ。片方が空ならもう片方だけを返す。 */
export function joinPersonName(lastName: unknown, firstName: unknown): string {
  return [normalizePersonName(lastName), normalizePersonName(firstName)].filter(Boolean).join(' ');
}

export type PersonNameWarnings = {
  lastName?: string;
  firstName?: string;
};

/**
 * 入力の取り違えへの注意（応募は止めない）。
 * - 名の欄が姓で始まる（例: 姓=田中・名=田中順）→ 苗字の重複になる
 * - 姓の欄に空白が入っている（例: 姓=田中 順）→ 氏名をまとめて入れている
 */
export function personNameWarnings(lastName: unknown, firstName: unknown): PersonNameWarnings {
  const last = normalizePersonName(lastName);
  const first = normalizePersonName(firstName);
  const warnings: PersonNameWarnings = {};
  if (last.includes(' ')) {
    warnings.lastName = '姓の欄には苗字だけを入れてください。';
  }
  if (last && first && first.replace(/ /g, '').startsWith(last.replace(/ /g, ''))) {
    warnings.firstName = '名の欄には名前だけを入れてください。';
  }
  return warnings;
}
