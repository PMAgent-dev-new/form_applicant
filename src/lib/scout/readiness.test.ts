import {afterEach,beforeEach,expect,test,vi} from "vitest";
vi.mock("@/lib/email/gmail-client",()=>({checkGmailSender:vi.fn()}));
import {checkGmailSender} from "@/lib/email/gmail-client";
import {scoutSenderReady} from "./readiness";
beforeEach(()=>{vi.clearAllMocks();vi.stubEnv("SCOUT_REPLY_TO","ridejob@pmagent.jp");vi.stubEnv("SCOUT_SENDER_POSTAL_ADDRESS","テスト住所");vi.stubEnv("SCOUT_GMAIL_USER_EMAIL","mailbox@pmagent.jp");});
afterEach(()=>vi.unstubAllEnvs());
test("authenticates the configured mailbox instead of the group From",async()=>{
  vi.stubEnv("GMAIL_SENDER_EMAIL","unrelated@example.com");
  vi.mocked(checkGmailSender).mockResolvedValue(true);
  await expect(scoutSenderReady()).resolves.toBe(true);
  expect(checkGmailSender).toHaveBeenCalledWith("mailbox@pmagent.jp");
});
test.each(["", "ridejob@pmagent.jp", "RIDEJOB@pmagent.jp", "staff@example.com", "staff@pmagent.jp.attacker.com", "bad\r\n@pmagent.jp"])("rejects missing or invalid mailbox %j without authenticating",async(email)=>{
  vi.stubEnv("SCOUT_GMAIL_USER_EMAIL",email);
  await expect(scoutSenderReady()).resolves.toBe(false);
  expect(checkGmailSender).not.toHaveBeenCalled();
});
test("missing settings and authentication errors fail closed",async()=>{
  vi.stubEnv("SCOUT_REPLY_TO","");
  await expect(scoutSenderReady()).resolves.toBe(false);
  expect(checkGmailSender).not.toHaveBeenCalled();
  vi.stubEnv("SCOUT_REPLY_TO","ridejob@pmagent.jp");
  vi.mocked(checkGmailSender).mockRejectedValue(new Error("provider-secret"));
  await expect(scoutSenderReady()).resolves.toBe(false);
});
