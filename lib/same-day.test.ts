import { describe, expect, it } from "vitest";
import { attemptsAfterRun, filingsToRun, largerLedger, openAutoPr, recordAttempts, shouldReportCheckFailure } from "./same-day.mjs";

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
  it("reports a failing check on the third, then weekly", () => {
    expect([1, 2, 3, 4, 16, 17, 18, 31].filter(shouldReportCheckFailure)).toEqual([3, 17, 31]);
  });
  it("retries only what broke, and never past a spend limit", () => {
    const c = { pdfUrl: "c" };
    const started = recordAttempts({}, [a, b, c], false, true);
    const outcome = { failed: [{ pdfUrl: "b", brake: false }, { pdfUrl: "c", brake: true }] };
    expect(filingsToRun([a, b, c], attemptsAfterRun(started, [a, b, c], outcome))).toEqual([b]);
    expect(filingsToRun([a, b, c], attemptsAfterRun(started, [a, b, c], null))).toEqual([a, b, c]);
  });
  it("keeps spend from a run whose commit was lost", () => {
    const lost = { version: 1, months: { "2026-12": { anthropic: 4, openai: 1 } } };
    const main = { version: 1, months: { "2026-11": { openai: 3 }, "2026-12": { anthropic: 2 } } };
    expect(largerLedger(main, lost).months).toEqual({ "2026-11": { openai: 3 }, "2026-12": { anthropic: 4, openai: 1 } });
  });
  it("stacks only on its own pull requests", () => {
    const own = { headRefName: "auto/ingest-x", isCrossRepository: false };
    expect(openAutoPr([{ headRefName: "automation/oge-filing-updates", isCrossRepository: false }])).toBeNull();
    expect(openAutoPr([{ headRefName: "auto/ingest-x", isCrossRepository: true }, own])).toBe(own);
  });
});
