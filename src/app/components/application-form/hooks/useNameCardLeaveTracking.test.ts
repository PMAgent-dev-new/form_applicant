import { describe, expect, it } from 'vitest';

import { emptyNameFields } from './useNameCardLeaveTracking';

describe('emptyNameFields', () => {
  it('全部空なら3欄の名前を決まった順で返す', () => {
    expect(emptyNameFields({ lastName: '', firstName: ' ', fullNameKana: '' })).toBe('lastName,firstName,fullNameKana');
  });

  it('ふりがなだけ空なら fullNameKana だけ', () => {
    expect(emptyNameFields({ lastName: '田中', firstName: '太郎', fullNameKana: '  ' })).toBe('fullNameKana');
  });

  it('全部埋まっていれば none', () => {
    expect(emptyNameFields({ lastName: '田中', firstName: '太郎', fullNameKana: 'たなか たろう' })).toBe('none');
  });

  it('入力された値は返さない', () => {
    const result = emptyNameFields({ lastName: '田中', firstName: '', fullNameKana: '' });
    expect(result).toBe('firstName,fullNameKana');
    expect(result).not.toContain('田中');
  });
});
