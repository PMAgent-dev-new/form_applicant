import { describe, expect, it } from 'vitest';

import { KANA_NAME_WARNING_MESSAGES, joinPersonName, normalizePersonName, personNameWarnings } from './person-name';

describe('normalizePersonName', () => {
  it.each([
    ['田中　順', '田中 順'],
    ['  田中 順  ', '田中 順'],
    ['田中 　 順', '田中 順'],
    ['　田中\t順　', '田中 順'],
    ['田中 順', '田中 順'],
    ['田中順', '田中順'],
  ])('%j → %j', (input, expected) => {
    expect(normalizePersonName(input)).toBe(expected);
  });

  it('文字列以外は空文字', () => {
    expect(normalizePersonName(undefined)).toBe('');
    expect(normalizePersonName(null)).toBe('');
    expect(normalizePersonName(123)).toBe('');
  });
});

describe('joinPersonName', () => {
  it('姓と名を半角スペース1つでつなぐ', () => {
    expect(joinPersonName('田中', '順')).toBe('田中 順');
  });

  it('各欄の前後の空白・全角スペースを除いてからつなぐ', () => {
    expect(joinPersonName(' 田中　', '　順 ')).toBe('田中 順');
  });

  it('片方が空ならもう片方だけ（途中入力）', () => {
    expect(joinPersonName('田中', '')).toBe('田中');
    expect(joinPersonName('', '順')).toBe('順');
    expect(joinPersonName('', '')).toBe('');
  });
});

describe('personNameWarnings', () => {
  it('名の欄が姓で始まると注意する（苗字の重複）', () => {
    expect(personNameWarnings('田中', '田中順').firstName).toBeDefined();
    expect(personNameWarnings('田中', '田中 順').firstName).toBeDefined();
    expect(personNameWarnings('田中', '田中　順').firstName).toBeDefined();
  });

  it('姓の欄に空白があると注意する（氏名をまとめて入れている）', () => {
    expect(personNameWarnings('田中 順', '順').lastName).toBeDefined();
    expect(personNameWarnings('田中　順', '').lastName).toBeDefined();
  });

  it('ふりがなの2欄にも同じ判定を使い、ふりがなの文言で注意する', () => {
    const dup = personNameWarnings('たなか', 'たなかじゅん', KANA_NAME_WARNING_MESSAGES);
    expect(dup.firstName).toBe(KANA_NAME_WARNING_MESSAGES.firstName);
    const joined = personNameWarnings('たなか じゅん', '', KANA_NAME_WARNING_MESSAGES);
    expect(joined.lastName).toBe(KANA_NAME_WARNING_MESSAGES.lastName);
    expect(personNameWarnings('たなか', 'じゅん', KANA_NAME_WARNING_MESSAGES)).toEqual({});
  });

  it('正しい入力・途中入力では注意しない', () => {
    expect(personNameWarnings('田中', '順')).toEqual({});
    expect(personNameWarnings('田中', '')).toEqual({});
    expect(personNameWarnings('', '田中順')).toEqual({});
    expect(personNameWarnings(' 田中 ', ' 順 ')).toEqual({});
  });
});
