import { describe, expect, it } from 'vitest';
import { NON_DRIVER_CONSENT_MEMO_WRITE } from '@/lib/larkSubmissionState';
import { readPrivacyConsent, privacyConsentPayload, privacyConsentMemo } from '@/lib/privacy-consent';
import { buildLiftJobDirectBaseFields } from './route';

describe('buildLiftJobDirectBaseFields', () => {
  it('LIFT JOB DB ではプライバシーポリシーの同意を専用の列に書き、メモへは移行中だけ書く（2026-12-01）', () => {
    const privacyConsent = readPrivacyConsent(privacyConsentPayload(), '2026-12-01T05:00:00.000Z')!;
    const fields = buildLiftJobDirectBaseFields({ submission_id: 'liftjob-1' }, privacyConsent);
    expect(fields['プライバシーポリシー同意記録']).toBe(privacyConsentMemo(privacyConsent));
    expect(fields['対応履歴メモ']).toBe(NON_DRIVER_CONSENT_MEMO_WRITE ? privacyConsentMemo(privacyConsent) : undefined);
    expect(fields).not.toHaveProperty('求人案内配信同意記録');
  });

  it('同意が無いときは専用の列もメモも書かない', () => {
    const fields = buildLiftJobDirectBaseFields({ submission_id: 'liftjob-2' });
    expect(fields['プライバシーポリシー同意記録']).toBeUndefined();
    expect(fields['対応履歴メモ']).toBeUndefined();
  });
});
