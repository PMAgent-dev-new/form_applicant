'use client';

import { useEffect, useRef } from 'react';

import type { FormData } from '../types';
import { trackEvent } from '../utils/trackEvent';

type NameCardFields = Pick<FormData, 'lastName' | 'firstName' | 'fullNameKana'>;

const NAME_CARD_FIELDS = ['lastName', 'firstName', 'fullNameKana'] as const;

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
 * どの欄が空だったかを `name_card_leave` で1回だけ送る。
 *
 * 名前のカードは姓・名・ふりがなが全部埋まるまで「次へ」を押せず、
 * 入力エラーが画面に出ない。このため止まった人がどの欄で止まったかは、
 * 離れた時点の空の欄でしか分からない。送るのは欄の名前だけで、入力された値は送らない。
 *
 * 一時的にアプリを切り替えて戻った人も1回数えるので、進んだかどうかは
 * 同じカードの step_complete と合わせて読む。
 */
export function useNameCardLeaveTracking(isActive: boolean, fields: NameCardFields) {
  const { lastName, firstName, fullNameKana } = fields;
  // 離れた時点の値を読むため、入力のたびに購読し直さず ref で持つ。
  const fieldsRef = useRef<NameCardFields>({ lastName, firstName, fullNameKana });
  useEffect(() => {
    fieldsRef.current = { lastName, firstName, fullNameKana };
  }, [lastName, firstName, fullNameKana]);

  useEffect(() => {
    if (!isActive || typeof document === 'undefined') return;
    let sent = false;
    const handleVisibilityChange = () => {
      if (sent || document.visibilityState !== 'hidden') return;
      sent = true;
      trackEvent('name_card_leave', { empty_fields: emptyNameFields(fieldsRef.current) });
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [isActive]);
}
