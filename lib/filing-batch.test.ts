import { describe, expect, it } from "vitest";
import { selectFilingBatch } from "./filing-batch";
import { selectDigestItems } from "./digest";
import type { OfficialData, Transaction } from "./types";

const first = "https://oge.gov/old.pdf";
const second = "https://oge.gov/new.pdf";
const third = "https://oge.gov/same-day.pdf";
const annual = "https://oge.gov/annual.pdf";
const date = "2026-12-18";
const trade = (url: string, n: number): Transaction => ({
  description: "Stock", type: "Sale", ticker: null, date: "2026-09-24", amount: "$1,001-$15,000",
  lateFilingFlag: false, sourceUrl: url, sourceRow: n, sourcePage: 2,
});
const added = [{ ...trade(second, 1), notes: "As printed" }, trade(second, 2)];
const official: OfficialData = {
  name: "Example", slug: "example", agency: "Agency", title: "Director", level: "Cabinet",
  filingType: "278-T", mostRecentFilingDate: "2026-12-05",
  transactions: [trade(first, 1), ...added, { ...trade(annual, 1), sourceKind: "termination-278e" }],
  sourceFilings: [
    { label: "First", url: first, date: "2026-10-29" }, { label: "Second", url: second, date: "2026-12-05" },
    { label: "Annual", url: annual, date: "2026-12-12", kind: "termination-278e" },
  ],
  lastIngestedDate: date, lastIngestedTrades: added, lastIngestedNewCount: 2,
};
const entry = (day: string, url: string) => ({ date: day, items: [{ filingUrls: [url] }] });

describe("public filing batches", () => {
  it("excludes old unsent and termination PDFs and preserves repeated printed lots and endnotes", () => {
    const log = selectFilingBatch([official], [], date, date, date);
    expect(log.filingUrls).toEqual([second]);
    expect(log.items[0].newCount).toBe(2);
    expect(log.items[0].trades.map((tx) => tx.sourceRow).sort()).toEqual([1, 2]);
    expect(log.items[0].trades.find((tx) => tx.sourceRow === 1)?.notes).toBe("As printed");
    expect(log.items[0].newOfficial).toBeUndefined();
  });
  it("unions successive same-day intakes and excludes PDFs in earlier entries", () => {
    const next: OfficialData = {
      ...official, sourceFilings: [...official.sourceFilings!, { label: "Third", url: third, date }],
      transactions: [...official.transactions, trade(third, 1)], lastIngestedTrades: [trade(third, 1)], lastIngestedNewCount: 1,
    };
    const result = selectFilingBatch([next], [entry(date, second), entry("2026-10-29", first)], date, date, date);
    expect(result.items[0].newCount).toBe(3);
    expect(result.items[0].filingUrls.sort()).toEqual([second, third].sort());
    expect(selectFilingBatch([official], [entry("2026-12-12", second)], date, date, date).empty).toBe(true);
  });
  it("rejects a missing source or an inaccurate intake count", () => {
    expect(() => selectFilingBatch([{ ...official, lastIngestedNewCount: 3 }], [], date, date, date)).toThrow("count");
    expect(() => selectFilingBatch([{ ...official, sourceFilings: [] }], [], date, date, date)).toThrow("source");
    expect(() => selectFilingBatch([{ ...official, transactions: [] }], [], date, date, date)).toThrow("No periodic rows");
  });
  it("keeps the published filing set separate from the delivery ledger", () => {
    const onlyFilingUrls = new Set([second]);
    const result = selectDigestItems([official], { notifiedUrls: new Set(), onlyFilingUrls });
    expect(result.filingUrls).toEqual([second]);
    expect(result.items[0].newCount).toBe(2);
    const alreadySent = selectDigestItems([official], { notifiedUrls: new Set([second]), onlyFilingUrls });
    expect(alreadySent.filings).toEqual([]);
    expect(alreadySent.empty).toBe(true);
    expect(selectDigestItems([official], { notifiedUrls: new Set([second]) }).filingUrls).toEqual([first]);
  });
});
