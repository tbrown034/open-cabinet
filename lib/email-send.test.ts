import { beforeEach, describe, expect, it, vi } from "vitest";

const batchSend = vi.fn();

vi.mock("resend", () => ({
  Resend: class {
    batch = { send: batchSend };
    emails = { send: vi.fn() };
  },
}));

import { confirmBatchIds, sendDigestBatch, type DigestRecipient } from "./email-send";
import type { DigestItem } from "./digest";

const group: DigestRecipient[] = [
  { id: 1, email: "a@example.com" },
  { id: 2, email: "b@example.com" },
  { id: 3, email: "c@example.com" },
];

const items: DigestItem[] = [
  {
    slug: "trump-donald-j",
    name: "Donald J. Trump",
    title: "President",
    agency: "The White House",
    newCount: 1,
    primaryFilingUrl: "https://example.gov/f.pdf",
    postedDate: "2026-09-17",
    filingUrls: ["https://example.gov/f.pdf"],
    trades: [
      {
        description: "Apple Inc. (AAPL)",
        ticker: "AAPL",
        type: "Sale",
        amount: "$1,001-$15,000",
        date: "2026-09-02",
        lateFilingFlag: false,
      },
    ],
  } as DigestItem,
];

describe("confirming a batch response", () => {
  it("accepts one non-empty id per recipient, in order", () => {
    const r = confirmBatchIds(group, [{ id: "id-1" }, { id: "id-2" }, { id: "id-3" }]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.sent).toEqual([
        { email: "a@example.com", messageId: "id-1" },
        { email: "b@example.com", messageId: "id-2" },
        { email: "c@example.com", messageId: "id-3" },
      ]);
    }
  });

  it("fails the chunk when Resend truncates the batch at a cap", () => {
    // The silent partial send: no error field, two ids for three
    // recipients. Positional mapping used to record c@example.com as
    // mailed with an empty message id.
    const r = confirmBatchIds(group, [{ id: "id-1" }, { id: "id-2" }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/returned 2 message id\(s\) for 3 recipient\(s\)/);
  });

  it("fails the chunk on an empty, null or missing id", () => {
    for (const bad of [[{ id: "id-1" }, { id: "" }, { id: "id-3" }], [{ id: "id-1" }, { id: null }, { id: "id-3" }], [{ id: "id-1" }, {}, { id: "id-3" }]]) {
      const r = confirmBatchIds(group, bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/no message id for recipient 2 of 3/);
    }
  });

  it("fails the chunk when the response carries no id list at all", () => {
    for (const bad of [null, undefined]) {
      const r = confirmBatchIds(group, bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/returned no message ids/);
    }
  });

  it("never reports more recipients sent than were asked for", () => {
    const r = confirmBatchIds(group, [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }]);
    expect(r.ok).toBe(false);
  });
});

describe("sendDigestBatch against a mocked Resend", () => {
  beforeEach(() => {
    batchSend.mockReset();
    process.env.RESEND_API_KEY = "re_test_key";
    process.env.ALERT_TOKEN_SECRET = "test-secret-for-unsubscribe-tokens";
  });

  it("reports the send confirmed when every recipient gets an id", async () => {
    batchSend.mockResolvedValue({ data: { data: [{ id: "x1" }, { id: "x2" }, { id: "x3" }] }, error: null });
    const r = await sendDigestBatch(group, items, "sendkey");
    expect(r.ok).toBe(true);
    expect(r.sent.map((s) => s.messageId)).toEqual(["x1", "x2", "x3"]);
    expect(r.chunks).toHaveLength(1);
    expect(r.chunks[0].ok).toBe(true);
  });

  it("fails the chunk on a silent partial send, so the ledger is not written", async () => {
    batchSend.mockResolvedValue({ data: { data: [{ id: "x1" }] }, error: null });
    const r = await sendDigestBatch(group, items, "sendkey");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/treating the chunk as failed/);
    // Nothing is reported sent, so the caller records no recipient as
    // mailed and the resume path re-sends under the same chunk key.
    expect(r.sent).toEqual([]);
    expect(r.chunks[0]).toMatchObject({ n: 0, ok: false, sent: [] });
    expect(r.chunks[0].idempotencyKey).toBeTruthy();
  });

  it("still fails the chunk when Resend returns an explicit error", async () => {
    batchSend.mockResolvedValue({ data: null, error: { message: "daily limit reached" } });
    const r = await sendDigestBatch(group, items, "sendkey");
    expect(r.ok).toBe(false);
    expect(r.error).toBe("daily limit reached");
    expect(r.sent).toEqual([]);
  });
});
