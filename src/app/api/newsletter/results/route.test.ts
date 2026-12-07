import { beforeEach, expect, test, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
vi.mock("@/lib/scout/db", () => ({ db: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/scout/auth", () => ({ protectedHandler: vi.fn(), readInput: vi.fn(), json: (body: unknown) => NextResponse.json(body) }));
vi.mock("@/lib/scout/newsletter-sms", async importOriginal => ({ ...await importOriginal<object>(), smsDeliveryResults: vi.fn() }));
import { db, rpc } from "@/lib/scout/db";
import { protectedHandler, readInput } from "@/lib/scout/auth";
import { smsContentHash, smsDeliveryResults } from "@/lib/scout/newsletter-sms";
import { POST } from "./route";
const staff = { id: "10000000-0000-4000-8000-000000000001", email: "staff@example.test", display_name: "見本担当" };
const row = { id: "10000000-0000-4000-8000-000000000002", candidate_id: "driver:recExample", phone: "09012345678", body: "見本文\n送信専用", status: "unknown" };
const receipt = { id: row.id, status: "accepted", deliveredAt: null, usageCount: null, checkedAt: null, refreshed: false, providerId: "12345", acceptedAt: "2026-12-01T00:00:00Z", contentHash: smsContentHash(row) };
const req = () => new NextRequest("https://example.test/entry/api/newsletter/results");
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(protectedHandler).mockImplementation((_req, fn) => fn(staff));
  vi.mocked(readInput).mockResolvedValue({ ids: [row.id] });
  vi.mocked(db).mockResolvedValue([row]);
  vi.mocked(rpc).mockResolvedValue(true);
  vi.mocked(smsDeliveryResults).mockResolvedValue({ results: [receipt], unresolved: [] });
});
test("unknown SMS can reconcile an exact gateway receipt without sending or pretending delivery was refreshed", async () => {
  expect(await (await POST(req())).json()).toEqual({ updated: 0, reconciled: 1, unrefreshed: 1, unresolved: 0 });
  expect(vi.mocked(db).mock.calls[0][0]).toContain("status=in.%28accepted%2Cunknown%2Csending%29");
  expect(rpc).toHaveBeenCalledWith("newsletter_sms_reconcile", expect.objectContaining({ p_id: row.id, p_phone: row.phone, p_body: row.body, p_provider: "12345" }));
});
test("a missing gateway receipt stays unknown, with no mutation", async () => {
  vi.mocked(smsDeliveryResults).mockResolvedValue({ results: [], unresolved: [row.id] });
  expect(await (await POST(req())).json()).toMatchObject({ updated: 0, reconciled: 0, unresolved: 1 });
  expect(rpc).not.toHaveBeenCalled();
});
test("mismatched body or incomplete result set cannot resolve the contact lock", async () => {
  vi.mocked(smsDeliveryResults).mockResolvedValue({ results: [{ ...receipt, contentHash: "f".repeat(64) }], unresolved: [] });
  await expect(POST(req())).rejects.toThrow();
  expect(rpc).not.toHaveBeenCalled();
  vi.mocked(smsDeliveryResults).mockResolvedValue({ results: [], unresolved: [] });
  await expect(POST(req())).rejects.toThrow();
  expect(rpc).not.toHaveBeenCalled();
});
test("fresh delivery result is counted separately from recovery and requires a timestamp", async () => {
  vi.mocked(db).mockResolvedValue([{ ...row, status: "accepted" }]);
  vi.mocked(smsDeliveryResults).mockResolvedValue({ results: [{ ...receipt, status: "delivered", refreshed: true, checkedAt: null }], unresolved: [] });
  await expect(POST(req())).rejects.toThrow();
  vi.mocked(smsDeliveryResults).mockResolvedValue({ results: [{ ...receipt, status: "delivered", refreshed: true, checkedAt: "2026-12-07T00:00:00Z" }], unresolved: [] });
  expect(await (await POST(req())).json()).toEqual({ updated: 1, reconciled: 0, unrefreshed: 0, unresolved: 0 });
});
