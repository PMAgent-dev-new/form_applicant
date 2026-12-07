import { describe, expect, it } from 'vitest';
import { budgetNotificationParts, formatSectionedNotification, splitNotificationLines } from './lark-notify-format';

describe('formatSectionedNotification', () => {
  it('見出しごとに空行で区切り、空のセクションは出さない', () => {
    const text = formatSectionedNotification('整備士の応募がありました！', [
      { heading: '応募者', lines: ['氏名: テスト (テスト)', '年齢: 30', ''] },
      { heading: '希望・資格', lines: [''] },
      { heading: '流入元・広告', lines: ['流入元: Meta広告(paid)', '見出し: A'] },
    ]);
    expect(text).toBe([
      '整備士の応募がありました！',
      '',
      '【応募者】',
      '氏名: テスト (テスト)',
      '年齢: 30',
      '',
      '【流入元・広告】',
      '流入元: Meta広告(paid)',
      '見出し: A',
    ].join('\n'));
  });

  it('複数行の項目の前に空行を入れる', () => {
    const text = formatSectionedNotification('T', [
      { heading: '流入元・広告', lines: ['流入元: X', '本文: 1行目\n2行目'] },
    ]);
    expect(text).toBe('T\n\n【流入元・広告】\n流入元: X\n\n本文: 1行目\n2行目');
  });
});

describe('splitNotificationLines', () => {
  it('備考・1行・複数行に分け、順番は保つ', () => {
    expect(splitNotificationLines(['応募時備考: よろしく', 'Instagram投稿: https://x', '本文: a\nb', '見出し: h'])).toEqual({
      remarks: ['応募時備考: よろしく'],
      single: ['Instagram投稿: https://x', '見出し: h'],
      multi: ['本文: a\nb'],
    });
  });
});

describe('budgetNotificationParts', () => {
  const bytes = (v: string) => new TextEncoder().encode(v).length;
  it('上限内ならそのまま返す', () => {
    const parts = { remarks: ['応募時備考: a'], single: ['見出し: b'], multi: ['本文: c\nd'] };
    expect(budgetNotificationParts(parts)).toEqual(parts);
  });
  it('3つを合わせて上限に収め、備考→1行→複数行の順に残す', () => {
    const long = 'あ'.repeat(3000); // 9,000 バイト
    const parts = { remarks: [`応募時備考: ${long}`], single: [`見出し: ${long}`], multi: [`本文: ${long}\n${long}`] };
    const out = budgetNotificationParts(parts);
    expect(bytes([...out.remarks, ...out.single, ...out.multi].join('\n'))).toBeLessThanOrEqual(10000);
    expect(out.remarks).toEqual(parts.remarks);
    expect(out.single[0].startsWith('見出し: ')).toBe(true);
    expect(out.single[0].endsWith('（続きはLark応募記録を確認）')).toBe(true);
    expect(out.multi).toEqual([]);
  });
});
