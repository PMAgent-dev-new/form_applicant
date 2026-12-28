import { describe, expect, it } from 'vitest';

import type { FormData } from '../types';
import {
  isValidEmail,
  isValidPhoneNumber,
  validateBirthDateCard,
  validateCard2,
  validateFinalStep,
  validateNameFields,
} from './validators';

const emptyForm: FormData = {
  jobIntent: '',
  jobTiming: '',
  desiredIncome: '',
  birthDate: '',
  lastName: '',
  firstName: '',
  fullName: '',
  lastNameKana: '',
  firstNameKana: '',
  fullNameKana: '',
  postalCode: '',
  prefectureId: '',
  municipalityId: '',
  phoneNumber: '',
  email: '',
  mechanicQualification: '',
  truckLicenses: [],
};

const form = (overrides: Partial<FormData>): FormData => ({ ...emptyForm, ...overrides });

describe('isValidPhoneNumber', () => {
  it.each(['07031415926', '09011223344', '08055667788'])('accepts %s', (phoneNumber) => {
    expect(isValidPhoneNumber(phoneNumber)).toBe(true);
  });

  it.each(['06012345678', '05031415926', '00031415926'])('rejects prefix %s', (phoneNumber) => {
    expect(isValidPhoneNumber(phoneNumber)).toBe(false);
  });

  it.each(['0903141592', '090314159267', '', '090-3141-5926'])(
    'rejects malformed %s',
    (phoneNumber) => {
      expect(isValidPhoneNumber(phoneNumber)).toBe(false);
    },
  );

  // 実在する番号にも連番や同じ数字の並びは含まれるので、それだけでは弾かない。
  it.each(['09012347788', '09000000678', '08011111926', '07098765432', '08023456789'])(
    'accepts numbers that contain runs or repeated digits: %s',
    (phoneNumber) => {
      expect(isValidPhoneNumber(phoneNumber)).toBe(true);
    },
  );

  it.each(['09012345678', '08012345678'])('rejects known invalid number %s', (phoneNumber) => {
    expect(isValidPhoneNumber(phoneNumber)).toBe(false);
  });

  it.each(['09000000000', '08011111111', '07099999999'])(
    'rejects numbers whose last 8 digits are all the same: %s',
    (phoneNumber) => {
      expect(isValidPhoneNumber(phoneNumber)).toBe(false);
    },
  );
});

describe('isValidEmail', () => {
  it.each(['a@b.co', 'user.name+tag@example.co.jp', '  padded@example.com  '])(
    'accepts %s',
    (email) => {
      expect(isValidEmail(email)).toBe(true);
    },
  );

  it.each(['', 'no-at-sign.example.com', 'missing@domain', 'two spaces@example.com'])(
    'rejects %s',
    (email) => {
      expect(isValidEmail(email)).toBe(false);
    },
  );
});

describe('validateNameFields', () => {
  it('accepts a hiragana reading', () => {
    const result = validateNameFields(form({ lastName: '田中', firstName: '太郎', fullName: '田中 太郎', lastNameKana: 'たなか', firstNameKana: 'たろう', fullNameKana: 'たなか たろう' }));
    expect(result.isValid).toBe(true);
    expect(result.errors).toEqual({});
  });

  it('rejects a katakana reading', () => {
    const result = validateNameFields(form({ lastName: '田中', firstName: '太郎', fullName: '田中 太郎', lastNameKana: 'タナカ', firstNameKana: 'タロウ', fullNameKana: 'タナカ タロウ' }));
    expect(result.isValid).toBe(false);
    expect(result.errors.fullNameKana).toBeDefined();
    expect(result.errors.lastNameKana).toBeDefined();
    expect(result.errors.firstNameKana).toBeDefined();
  });

  it('rejects a blank name', () => {
    const result = validateNameFields(form({ lastName: '   ', firstName: '', fullName: '', fullNameKana: 'たなか' }));
    expect(result.isValid).toBe(false);
    expect(result.errors.lastName).toBeDefined();
    expect(result.errors.firstName).toBeDefined();
  });

  it('姓・名のどちらかが空なら止める', () => {
    const noFirst = validateNameFields(form({ lastName: '田中', firstName: ' ', fullName: '田中', fullNameKana: 'たなか' }));
    expect(noFirst.isValid).toBe(false);
    expect(noFirst.errors.firstName).toBeDefined();
    expect(noFirst.errors.lastName).toBeUndefined();
  });

  it('せい・めいのどちらかが空なら止める', () => {
    const noFirstKana = validateNameFields(form({ lastName: '田中', firstName: '太郎', fullName: '田中 太郎', lastNameKana: 'たなか', firstNameKana: ' ', fullNameKana: 'たなか' }));
    expect(noFirstKana.isValid).toBe(false);
    expect(noFirstKana.errors.firstNameKana).toBeDefined();
    expect(noFirstKana.errors.lastNameKana).toBeUndefined();
  });

  it('せいにひらがな以外があれば、その欄だけ止める', () => {
    const result = validateNameFields(form({ lastName: '田中', firstName: '太郎', fullName: '田中 太郎', lastNameKana: 'タナカ', firstNameKana: 'たろう', fullNameKana: 'タナカ たろう' }));
    expect(result.isValid).toBe(false);
    expect(result.errors.lastNameKana).toBeDefined();
    expect(result.errors.firstNameKana).toBeUndefined();
  });

  it('姓・名の無い送信（公開前の画面・サーバーでの再検証）は fullName で判定する', () => {
    const legacy = { fullName: '田中 太郎', fullNameKana: 'たなか たろう' };
    expect(validateNameFields(legacy).isValid).toBe(true);
    const blank = validateNameFields({ fullName: '   ', fullNameKana: 'たなか' });
    expect(blank.isValid).toBe(false);
    expect(blank.errors.fullName).toBeDefined();
  });
});

describe('validateCard2', () => {
  it('accepts a seven digit postal code', () => {
    expect(validateCard2(form({ postalCode: '1234567' })).isValid).toBe(true);
  });

  it('rejects a hyphenated postal code', () => {
    expect(validateCard2(form({ postalCode: '123-4567' })).isValid).toBe(false);
  });

  it('accepts a prefecture and municipality pair without a postal code', () => {
    expect(validateCard2(form({ prefectureId: '13', municipalityId: '13101' })).isValid).toBe(true);
  });

  it('rejects a prefecture without a municipality', () => {
    expect(validateCard2(form({ prefectureId: '13' })).isValid).toBe(false);
  });

  it('rejects an empty location', () => {
    expect(validateCard2(emptyForm).isValid).toBe(false);
  });
});

describe('validateFinalStep', () => {
  it('ignores email when it is not required', () => {
    const result = validateFinalStep(form({ phoneNumber: '07031415926' }), false);
    expect(result.isValid).toBe(true);
  });

  it('requires email when the form asks for it', () => {
    const result = validateFinalStep(form({ phoneNumber: '07031415926' }), true);
    expect(result.isValid).toBe(false);
    expect(result.errors.email).toBeDefined();
  });

  it('trims surrounding whitespace before validating the phone number', () => {
    const result = validateFinalStep(form({ phoneNumber: '  07031415926  ' }), false);
    expect(result.isValid).toBe(true);
  });
});

describe('validateBirthDateCard', () => {
  it('rejects a date that does not exist on the calendar', () => {
    const result = validateBirthDateCard('19919999');
    expect(result.isValid).toBe(false);
    expect(result.errors.birthDate).toBe('有効な日付を入力してください。');
  });

  it('rejects input shorter than 8 digits', () => {
    expect(validateBirthDateCard('1991011').isValid).toBe(false);
  });

  it('rejects applicants under 18', () => {
    const year = new Date().getFullYear() - 10;
    expect(validateBirthDateCard(`${year}0101`).isValid).toBe(false);
  });

  it('rejects applicants over 84', () => {
    expect(validateBirthDateCard('19200101').isValid).toBe(false);
  });

  it('accepts a valid birth date', () => {
    expect(validateBirthDateCard('19910111').isValid).toBe(true);
  });
});
