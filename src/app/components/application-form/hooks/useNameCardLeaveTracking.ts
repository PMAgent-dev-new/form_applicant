'use client';

import { useEffect, useRef } from 'react';

import type { FormData } from '../types';
import { trackEvent } from '../utils/trackEvent';

type NameCardFields = Pick<FormData, 'lastName' | 'firstName' | 'lastNameKana' | 'firstNameKana'>;

// 2026-12-28 にふりがなを2欄に分けた。それまでの値は 'fullNameKana' 1つ
// （前後を比べるときは、旧 fullNameKana ≒ 新 lastNameKana か firstNameKana のどちらか）。
const NAME_CARD_FIELDS = ['lastName', 'firstName', 'lastNameKana', 'firstNameKana'] as const;

/**
 * 名前のカードで空のままの欄の名前を、決まった順にカンマでつなぐ（値は入れない）。
 * 全部埋まっていれば 'none'（GA4 で空文字は「(not set)」になり、未送信と区別できないため）。
 */
export function emptyNameFields(fields: NameCardFields): string {
  const empty = NAME_CARD_FIELDS.filter((key) => !fields[key].trim());
  return empty.length ? empty.join(',') : 'none';
}

/**
 * 名前のカードを開いたままページを離れた（閉じた・別のアプリへ移った）とき、
 * どの欄が空だったかを `name_card_leave` で送る。
 *
 * 名前のカードは姓・名・せい・めいが全部埋まるまで「次へ」を押せないので、
 * 入力エラーはほとんど出ない。このため止まった人がどの欄で止まったかは、
 * 離れた時点の空の欄で測る。送るのは欄の名前だけで、入力された値は送らない。
 *
 * 離れるたびに見て、前に送った値と違うときだけ送り直す（同じ値は重ねない）。
 * 1つの訪問で複数出たときは、イベントの時刻が遅い方を最後の状態として読む。
 * 一時的にアプリを切り替えて戻った人も数えるので、進んだかどうかは
 * 同じページの次のカードの step_N_view と合わせて読む（GA4 の step_complete には
 * カードの番号が付かないため使えない）。
 */
export function useNameCardLeaveTracking(isActive: boolean, fields: NameCardFields) {
  const { lastName, firstName, lastNameKana, firstNameKana } = fields;
  // 離れた時点の値を読むため、入力のたびに購読し直さず ref で持つ。
  const fieldsRef = useRef<NameCardFields>({ lastName, firstName, lastNameKana, firstNameKana });
  useEffect(() => {
    fieldsRef.current = { lastName, firstName, lastNameKana, firstNameKana };
  }, [lastName, firstName, lastNameKana, firstNameKana]);

  useEffect(() => {
    if (!isActive || typeof document === 'undefined') return;
    let lastSent: string | null = null;
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') return;
      const emptyFields = emptyNameFields(fieldsRef.current);
      if (emptyFields === lastSent) return;
      lastSent = emptyFields;
      trackEvent('name_card_leave', { empty_fields: emptyFields });
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [isActive]);
}
