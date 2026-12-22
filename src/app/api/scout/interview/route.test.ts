import { createHash, createHmac, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { db, rpc } from "@/lib/scout/db";
import { sendGmailMessage } from "@/lib/email/gmail-client";
import { POST } from "./route";

vi.mock("@/lib/scout/db", () => ({ db: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/email/gmail-client", () => ({ sendGmailMessage: vi.fn() }));
const id = randomUUID();
const staff = { id: randomUUID(), email: "user1@example.test" };
const msg = { email: "recipient@example.test", subject: "取材", body: "本文", html: "<p>本文</p>" };
const origin = "https://example.test";
const key = "x".repeat(48);
const envelope=createHash("sha256").update(JSON.stringify(Array.from({length:6},(_,i)=>"user"+i+"@example.test"))).digest("hex");
function request(input: unknown = { id, envelope }, overrides = {}) {
  const body = JSON.stringify(input);
  const target = "/entry/api/scout/interview";
  const encoded = Buffer.from(JSON.stringify({
    ...staff, v: 1, session: "a".repeat(64), nonce: randomUUID(), at: Date.now(),
    method: "POST", target, body: createHash("sha256").update(body).digest("hex"),
    purpose: "interview", ...overrides,
  })).toString("base64url");
  return new NextRequest(origin + target, { method: "POST", body, headers: {
    origin, "content-type": "application/json", "x-pma-scout-claim": encoded,
    "x-pma-scout-signature": createHmac("sha256", key).update(encoded).digest("hex"),
  }});
}
beforeEach(() => {
  vi.resetAllMocks();
  Object.entries({
    INTERVIEW_MAIL_ADDRESSES: Array.from({length:6},(_,i)=>'user'+i+'@example.test').join(','),
    SCOUT_ENABLED: "true", SCOUT_AUTH_MODE: "pma_google", SCOUT_PORTAL_KEY: key,
    SCOUT_PUBLIC_URL: origin, SUBMISSION_VAULT_URL: origin, SCOUT_TOKEN_SECRET: key,
    SUBMISSION_VAULT_SERVICE_KEY: key, SCOUT_SUPABASE_ANON_KEY: key,
  }).forEach(([k,v]) => vi.stubEnv(k,v));
  vi.mocked(rpc).mockResolvedValue(staff);
  vi.mocked(sendGmailMessage).mockResolvedValue({ messageId: "provider" });
});
afterEach(() => { vi.unstubAllEnvs(); });

test("only the signed dedicated route, live staff and Google auth are allowed", async () => {
  expect((await POST(request(undefined, { purpose: undefined }))).status).toBe(403);
  const bad = request();
  bad.headers.delete("x-pma-scout-signature");
  expect((await POST(bad)).status).toBe(401);
  vi.mocked(rpc).mockResolvedValueOnce(null).mockResolvedValueOnce({ ...staff, email: "other@example.test" });
  expect((await POST(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  vi.stubEnv("SCOUT_AUTH_MODE", "cookie");
  expect((await POST(request())).status).toBe(403);
  expect(db).not.toHaveBeenCalled();
});
test("authorized interview-only staff can send without changing the CC list", async () => {
  const editor = { ...staff, email: "editor@example.test" };
  vi.mocked(rpc).mockResolvedValueOnce(editor);
  vi.mocked(db).mockResolvedValueOnce([msg]).mockResolvedValueOnce([{ id }]);
  expect((await POST(request(undefined, editor))).status).toBe(200);
  expect(rpc).toHaveBeenCalledWith("interview_portal_auth", expect.objectContaining({ p_email: editor.email }));
  expect(db).toHaveBeenCalledWith(expect.stringContaining("staff_email=eq.editor%40example.test"), expect.anything());
  expect(sendGmailMessage).toHaveBeenCalledWith(expect.objectContaining({
    from: "user0@example.test", replyTo: "user0@example.test",
    cc: ["user1@example.test", "user2@example.test", "user3@example.test", "user4@example.test", "user5@example.test"],
  }));
});
test.each([{id,envelope:"mismatch"},{ id: "bad" }, { id, email: "other@example.test" }])("rejects invalid payload", async input => {
  expect((await POST(request(input))).status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

const cleared = { email: null, subject: null, body: null, html: null };
test("atomic claim has expiry and staff filters, only one concurrent request sends", async () => {
  let claimed = false;
  vi.mocked(db).mockImplementation(async (path, init) => {
    const q = new URLSearchParams(path.split("?")[1]);
    expect(path.startsWith("interview_queue?")).toBe(true);
    expect(init?.method).toBe("PATCH");
    expect(q.get("staff_email")).toBe("eq." + staff.email);
    expect(q.get("id")).toBe("eq." + id);
    const patch = JSON.parse(String(init?.body));
    if (q.get("status") === "eq.reserved") {
      expect(q.get("expires_at")).toBe("gt.now");
      expect(patch).toEqual({ status: "sending" });
      if (claimed) return [];
      claimed = true;
      return [msg];
    }
    expect(q.get("status")).toBe("eq.sending");
    expect(patch).toEqual({ ...cleared, status: "sent", provider_id: "provider", sent_at: expect.any(String) });
    return [{ id }];
  });
  const results = await Promise.all([POST(request()), POST(request())]);
  expect(results.map(r => r.status).sort()).toEqual([200,409]);
  expect(await results.find(r => r.ok)?.json()).toEqual({ ok: true });
  expect(sendGmailMessage).toHaveBeenCalledTimes(1);
  expect(sendGmailMessage).toHaveBeenCalledWith({
    from: "user0@example.test", replyTo: "user0@example.test",
    cc: ["user1@example.test", "user2@example.test", "user3@example.test", "user4@example.test", "user5@example.test"],
    to: msg.email, subject: msg.subject, textBody: msg.body, htmlBody: msg.html,
  });
});
test.each([{ email: "a@example.test,b@example.test" }, { email: "USER5@example.test" },
  { subject: "text\r\nBcc: a@example.test" }, { email: "a@example.test\n" }])("rejects unsafe mail", async fields => {
  vi.mocked(db).mockResolvedValueOnce([{ ...msg, ...fields }]).mockResolvedValueOnce([{ id }]);
  expect((await POST(request())).status).toBe(503);
  expect(sendGmailMessage).not.toHaveBeenCalled();
});
test.each(["gmail", "db"])("fail closed after %s uncertainty", async failure => {
  vi.mocked(db).mockResolvedValueOnce([msg]);
  if (failure === "gmail") vi.mocked(sendGmailMessage).mockRejectedValueOnce(new Error("private"));
  else vi.mocked(db).mockRejectedValueOnce(new Error("private"));
  vi.mocked(db).mockResolvedValueOnce([{ id }]).mockResolvedValueOnce([]);
  const result = await POST(request());
  expect(result.status).toBe(503);
  expect(await result.json()).toEqual({ error: "unknown" });
  expect(JSON.parse(String(vi.mocked(db).mock.calls.at(-1)?.[1]?.body))).toEqual({ ...cleared, status: "unknown" });
  expect((await POST(request())).status).toBe(409);
  expect(sendGmailMessage).toHaveBeenCalledTimes(1);
});
