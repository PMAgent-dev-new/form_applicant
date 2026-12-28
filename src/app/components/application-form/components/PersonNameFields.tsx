'use client';

import { KANA_NAME_WARNING_MESSAGES, personNameWarnings } from '@/lib/person-name';

import FingerHint, { FINGER_HINT_RIGHT_OF_TARGET } from './FingerHint';
import type { FormData, FormErrors } from '../types';

export type PersonNameFieldKey = 'lastName' | 'firstName' | 'lastNameKana' | 'firstNameKana';

type PersonNameFieldsProps = {
  formData: FormData;
  errors: FormErrors;
  /** 漢字（姓・名）か、ふりがな（せい・めい）か */
  kind?: 'kanji' | 'kana';
  /** 指アイコンを出す欄（未入力の最初の欄） */
  hintTarget: PersonNameFieldKey | null;
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onBlur?: (event: React.FocusEvent<HTMLInputElement>) => void;
  /** 小さい画面で詰める余白（氏名カード用） */
  compact?: boolean;
};

const FIELD_SETS = {
  kanji: {
    title: 'お名前(漢字)',
    fields: [
      { name: 'lastName', label: '姓', placeholder: '例：田中', autoComplete: 'family-name' },
      { name: 'firstName', label: '名', placeholder: '例：順', autoComplete: 'given-name' },
    ],
  },
  kana: {
    title: 'お名前(ふりがな)',
    fields: [
      { name: 'lastNameKana', label: 'せい', placeholder: '例：たなか', autoComplete: undefined },
      { name: 'firstNameKana', label: 'めい', placeholder: '例：じゅん', autoComplete: undefined },
    ],
  },
} as const;

/**
 * 「お名前(漢字)」を姓・名、「お名前(ふりがな)」をせい・めいの2欄で受ける。
 * 送る値は「姓 名」「せい めい」（半角スペース1つ）。スマホでも横並び。
 * 取り違え（名の欄に姓から入れる等）は注意だけ出し、先へは進める。
 */
export default function PersonNameFields({ formData, errors, kind = 'kanji', hintTarget, onChange, onBlur, compact = false }: PersonNameFieldsProps) {
  const { title, fields } = FIELD_SETS[kind];
  const [lastField, firstField] = fields;
  const rawWarnings = kind === 'kana'
    ? personNameWarnings(formData.lastNameKana, formData.firstNameKana, KANA_NAME_WARNING_MESSAGES)
    : personNameWarnings(formData.lastName, formData.firstName);
  const warnings: Partial<Record<PersonNameFieldKey, string>> = {
    [lastField.name]: rawWarnings.lastName,
    [firstField.name]: rawWarnings.firstName,
  };

  return (
    <div className={`mb-6 text-left ${compact ? 'compact:mb-4 tight:mb-2' : ''}`}>
      <p className={`font-bold mb-2.5 block text-gray-900 ${compact ? 'tight:mb-1' : ''}`}>{title}</p>
      <div className="flex items-start gap-2">
        {fields.map((field) => {
          const error = errors[field.name];
          const warning = warnings[field.name];
          return (
            <div key={field.name} className="min-w-0 flex-1">
              <label htmlFor={field.name} className="mb-1 block text-xs font-bold text-gray-700">
                {field.label}
              </label>
              <div className="relative flex items-center">
                <input
                  type="text"
                  id={field.name}
                  name={field.name}
                  maxLength={50}
                  autoComplete={field.autoComplete}
                  placeholder={field.placeholder}
                  aria-invalid={Boolean(error)}
                  className={`w-full min-w-0 rounded border p-3 pr-8 text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent ${compact ? 'tight:py-2' : ''} ${error ? 'border-red-500' : warning ? 'border-amber-500' : 'border-gray-300'}`}
                  value={formData[field.name]}
                  onChange={onChange}
                  onBlur={onBlur}
                />
                <FingerHint isVisible={hintTarget === field.name} size={40} className={FINGER_HINT_RIGHT_OF_TARGET} />
              </div>
              {error ? (
                <p className="text-red-500 text-xs mt-1">{error}</p>
              ) : warning ? (
                <p className="text-amber-700 text-xs mt-1" role="status">{warning}</p>
              ) : null}
            </div>
          );
        })}
      </div>
      {/* まとめた値（せい めい）だけに付いた誤りは、2欄の下に1つだけ出す（欄ごとの誤りと重ねない） */}
      {kind === 'kana' && errors.fullNameKana && !errors.lastNameKana && !errors.firstNameKana && (
        <p className="text-red-500 text-xs mt-1">{errors.fullNameKana}</p>
      )}
    </div>
  );
}
