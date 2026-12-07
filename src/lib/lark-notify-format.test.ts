import { describe, expect, it } from 'vitest';
import { formatSectionedNotification, splitNotificationLines } from './lark-notify-format';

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
