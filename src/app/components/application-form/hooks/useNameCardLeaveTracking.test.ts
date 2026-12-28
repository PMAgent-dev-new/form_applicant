import { describe, expect, it } from 'vitest';

import { emptyNameFields } from './useNameCardLeaveTracking';

describe('emptyNameFields', () => {
  it('全部空なら4欄の名前を決まった順で返す', () => {
    expect(emptyNameFields({ lastName: '', firstName: ' ', lastNameKana: '', firstNameKana: '' }))
      .toBe('lastName,firstName,lastNameKana,firstNameKana');
  });

  it('ふりがなのめいだけ空なら firstNameKana だけ', () => {
    expect(emptyNameFields({ lastName: '田中', firstName: '太郎', lastNameKana: 'たなか', firstNameKana: '  ' })).toBe('firstNameKana');
  });

  it('全部埋まっていれば none', () => {
    expect(emptyNameFields({ lastName: '田中', firstName: '太郎', lastNameKana: 'たなか', firstNameKana: 'たろう' })).toBe('none');
  });

  it('入力された値は返さない', () => {
    const result = emptyNameFields({ lastName: '田中', firstName: '', lastNameKana: 'たなか', firstNameKana: '' });
    expect(result).toBe('firstName,firstNameKana');
    expect(result).not.toContain('田中');
    expect(result).not.toContain('たなか');
  });
});
