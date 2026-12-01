import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hangingFetch, shortenAbortSignalTimeout, stalledBodyFetch } from '../testing/fetch-timeout';

/**
 * 応募受付メール（Gmail API）が応答しないときの振る舞い。
 *
 * 応募APIは全タスクを await してからレスポンスを返すので、ここが返らないと Promise.allSettled が張り付き、
 * サマリ行も出ないまま関数が実行上限で打ち切られる。トークン取得・送信のどちらで止まっても
 * reason: 'error' で返ることを、呼び出し口の sendApplicationConfirmationEmail で固定する。
 *
 * google-auth-library は差し替える。トークン取得は内部の gaxios が node-fetch で行い、global.fetch を通らない。
 * gaxios の timeout の効き方（無応答は1回で打ち切り、再試行しない）は 2026-09-10 に手元で実測した。
 * ここでは、その timeout を渡していることと、失敗したときの返り値を確かめる。
 */

const jwt = vi.hoisted(() => ({
  options: [] as Array<Record<string, unknown>>,
  getAccessToken: vi.fn<() => Promise<{ token?: string | null }>>(),
}));

vi.mock('google-auth-library', () => ({
  JWT: class {
    constructor(options: Record<string, unknown>) {
      jwt.options.push(options);
    }
    getAccessToken() {
      return jwt.getAccessToken();
    }
  },
}));

const INPUT = {
  to: 'applicant@example.com',
  applicantName: 'テスト 太郎',
  email: 'applicant@example.com',
  formOrigin: 'default',
} as const;

/** gmail-client は鍵と JWT クライアントをモジュール内にキャッシュするので、毎回読み込み直す。 */
async function loadEmail() {
  vi.resetModules();
  vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_KEY_BASE64', '');
  vi.stubEnv(
    'GOOGLE_SERVICE_ACCOUNT_KEY',
    JSON.stringify({ client_email: 'sender@example.iam.gserviceaccount.com', private_key: 'test-key' }),
  );
  vi.stubEnv('GMAIL_SENDER_EMAIL', 'support_team@example.com');
  vi.stubEnv('ENABLE_EMAIL_NOTIFICATION', '');
  vi.stubEnv('EMAIL_DRY_RUN', '');
  vi.stubEnv('GMAIL_CC', '');
  vi.stubEnv('GMAIL_BCC', '');
  return await import('./send-application-confirmation');
}

describe('応募受付メール（Gmail API）のタイムアウト', () => {
  beforeEach(() => {
    jwt.options.length = 0;
    jwt.getAccessToken.mockReset();
    jwt.getAccessToken.mockResolvedValue({ token: 'test-access-token' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  it('送信元の疎通はトークンだけを検証し、メールを作成・送信しない', async () => {
    const network = vi.fn(); vi.stubGlobal('fetch', network);
    await loadEmail();
    const { checkGmailSender } = await import('./gmail-client');
    await expect(checkGmailSender('ridejob@pmagent.jp')).resolves.toBe(true);
    expect(jwt.options[0]).toMatchObject({subject:'ridejob@pmagent.jp',scopes:['https://www.googleapis.com/auth/gmail.send']});
    jwt.getAccessToken.mockResolvedValueOnce({token:null});
    await expect(checkGmailSender('ridejob@pmagent.jp')).resolves.toBe(false);
    jwt.getAccessToken.mockRejectedValueOnce(new Error('private-provider-details'));
    await expect(checkGmailSender('ridejob@pmagent.jp')).resolves.toBe(false);
    expect(network).not.toHaveBeenCalled();
  });

  it('送信元認証の失敗ログに外部応答・秘密情報を含めない', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await loadEmail();
    const { checkGmailSender } = await import('./gmail-client');
    for (const [error, expected] of [
      [{ response: { data: { error: 'invalid_grant', error_description: 'Invalid email or User ID', token: 'private-token' } } }, 'invalid_sender'],
      [{ response: { data: { error: 'unauthorized_client', error_description: 'private-details' } } }, 'delegation_not_authorized'],
      [new Error('private-provider-details'), 'unavailable'],
    ] as const) {
      jwt.getAccessToken.mockRejectedValueOnce(error);
      await expect(checkGmailSender('ridejob@pmagent.jp')).resolves.toBe(false);
      expect(log).toHaveBeenLastCalledWith('scout_sender_auth_failed', expected);
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-');
  });

  it('グループのFrom/Reply-Toを保持し、通常ユーザーで認証・送信する', async () => {
    const network = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'group-msg' }));
    vi.stubGlobal('fetch', network);
    await loadEmail();
    const { sendGmailMessage } = await import('./gmail-client');
    await expect(sendGmailMessage({
      from: 'ridejob@pmagent.jp',
      authUser: 'mailbox@pmagent.jp',
      replyTo: 'ridejob@pmagent.jp',
      to: 'recipient@example.com',
      subject: 'test', textBody: 'test', htmlBody: '<p>test</p>',
    })).resolves.toEqual({ messageId: 'group-msg' });
    expect(jwt.options[0]).toMatchObject({ subject: 'mailbox@pmagent.jp', scopes: ['https://www.googleapis.com/auth/gmail.send'] });
    const [url, init] = network.mock.calls[0];
    expect(url).toBe('https://gmail.googleapis.com/gmail/v1/users/mailbox%40pmagent.jp/messages/send');
    const mime = Buffer.from(JSON.parse(String(init?.body)).raw, 'base64url').toString('utf8');
    expect(mime).toContain('From: ridejob@pmagent.jp\r\n');
    expect(mime).toContain('Reply-To: ridejob@pmagent.jp\r\n');
    expect(mime).not.toContain('mailbox@pmagent.jp');
  });

  it('スカウト用の認証先設定は既存の応募受付メールへ影響しない', async () => {
    const network = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'legacy-msg' }));
    vi.stubGlobal('fetch', network);
    const { sendApplicationConfirmationEmail } = await loadEmail();
    vi.stubEnv('SCOUT_GMAIL_USER_EMAIL', 'mailbox@pmagent.jp');
    await expect(sendApplicationConfirmationEmail(INPUT)).resolves.toEqual({ sent: true, messageId: 'legacy-msg' });
    expect(jwt.options[0]).toMatchObject({ subject: 'support_team@example.com' });
    const [url, init] = network.mock.calls[0];
    expect(url).toBe('https://gmail.googleapis.com/gmail/v1/users/support_team%40example.com/messages/send');
    const mime = Buffer.from(JSON.parse(String(init?.body)).raw, 'base64url').toString('utf8');
    expect(mime).toContain('<support_team@example.com>');
    expect(mime).not.toContain('mailbox@pmagent.jp');
  });

  it('Gmail API が応答しないとき、5秒のタイムアウトで打ち切って reason: error を返す', async () => {
    const timeoutSpy = shortenAbortSignalTimeout();
    const fetchSpy = hangingFetch();
    vi.stubGlobal('fetch', fetchSpy);
    const { sendApplicationConfirmationEmail } = await loadEmail();

    const result = await sendApplicationConfirmationEmail(INPUT);

    expect(result).toEqual({ sent: false, reason: 'error', error: expect.stringContaining('TimeoutError') });
    expect(timeoutSpy).toHaveBeenCalledWith(5000);
    expect(fetchSpy.mock.calls[0]?.[1]?.signal).toBe(timeoutSpy.mock.results[0]?.value);
  });

  it('トークン取得（google-auth-library）にも5秒のタイムアウトを渡す（ライブラリの既定はタイムアウト無し）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 'msg-1' })));
    const { sendApplicationConfirmationEmail } = await loadEmail();

    await expect(sendApplicationConfirmationEmail(INPUT)).resolves.toEqual({ sent: true, messageId: 'msg-1' });
    expect(jwt.options).toHaveLength(1);
    expect(jwt.options[0]).toMatchObject({ transporterOptions: { timeout: 5000 } });
  });

  it('トークン取得が打ち切られたら送信せずに reason: error を返し、トークン取得の失敗だと分かる', async () => {
    // gaxios は無応答を timeout で打ち切ると、この文言のエラーで reject する（実測）
    jwt.getAccessToken.mockRejectedValue(new Error('The operation was aborted.'));
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { sendApplicationConfirmationEmail } = await loadEmail();

    const result = await sendApplicationConfirmationEmail(INPUT);

    expect(result).toEqual({ sent: false, reason: 'error', error: expect.stringContaining('access token') });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('送信が 2xx なら、messageId の読み取り中にタイムアウトしても送信済みとして返す', async () => {
    shortenAbortSignalTimeout();
    vi.stubGlobal('fetch', stalledBodyFetch(200));
    const { sendApplicationConfirmationEmail } = await loadEmail();

    await expect(sendApplicationConfirmationEmail(INPUT)).resolves.toEqual({ sent: true, messageId: undefined });
  });

  it('エラー応答の本文の読み取り中にタイムアウトしても、HTTP ステータスを残して reason: error を返す', async () => {
    shortenAbortSignalTimeout();
    vi.stubGlobal('fetch', stalledBodyFetch(503));
    const { sendApplicationConfirmationEmail } = await loadEmail();

    const result = await sendApplicationConfirmationEmail(INPUT);

    expect(result).toEqual({ sent: false, reason: 'error', error: expect.stringContaining('(503)') });
  });
});
