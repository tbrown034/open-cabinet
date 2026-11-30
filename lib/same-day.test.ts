import { describe, expect, it } from "vitest";
import { filingsToRun, openAutoPr, recordAttempts, shouldReportCheckFailure } from "./same-day.mjs";

const a = { pdfUrl: "a" };
const b = { pdfUrl: "b" };

describe("same-day ingest decisions", () => {
  it("runs a filing it has never seen", () => {
    expect(filingsToRun([a], {})).toEqual([a]);
  });
  it("does not pay again for a processed filing that is still not on main", () => {
    const attempts = recordAttempts({}, [a], true, true);
    expect(filingsToRun([a, b], attempts)).toEqual([b]);
  });
  it("retries a broken run once, then leaves it", () => {
    let attempts = recordAttempts({}, [a], false, true);
    expect(filingsToRun([a], attempts)).toEqual([a]);
    attempts = recordAttempts(attempts, [a], false, true);
    expect(filingsToRun([a], attempts)).toEqual([]);
  });
  it("marking a run done does not count another try", () => {
    const attempts = recordAttempts(recordAttempts({}, [a], false, true), [a], true, false);
    expect(attempts.a).toEqual({ tries: 1, done: true });
  });
  it("reports a failing check once per streak", () => {
    expect([1, 2, 3, 4].filter(shouldReportCheckFailure)).toEqual([3]);
  });
  it("stacks only on its own pull requests", () => {
    const own = { headRefName: "auto/ingest-x", isCrossRepository: false };
    expect(openAutoPr([{ headRefName: "automation/oge-filing-updates", isCrossRepository: false }])).toBeNull();
    expect(openAutoPr([{ headRefName: "auto/ingest-x", isCrossRepository: true }, own])).toBe(own);
  });
});
