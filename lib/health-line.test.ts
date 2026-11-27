import { describe, expect, it } from "vitest";
import {
  ageInDays,
  ERROR_REPEAT_DAYS,
  renderHealthLine,
  holdForSameDayRetry,
  hasUnannouncedFilings,
  shouldEmailPipelineError,
  type HealthInput,
} from "./health-line";
import { addSpend, emptyLedger } from "./spend-ledger";

const NOW = new Date("2026-11-01T14:05:00Z"); // a Sunday, at the last slot
const hoursAgo = (n: number) => new Date(NOW.getTime() - n * 60 * 60 * 1000).toISOString();
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000).toISOString();

describe("when a pipeline failure is worth an email", () => {
  it("emails the first failure, whatever slot it happens in", () => {
    const d = shouldEmailPipelineError("fetch failed: ETIMEDOUT", null, NOW);
    expect(d.send).toBe(true);
    expect(d.reason).toMatch(/first failure/);
  });

  it("stays quiet on the same error inside three days", () => {
    // Oct 3 to Oct 24: the same error, 23 emails, none read.
    const last = { error: "fetch failed: ETIMEDOUT", at: hoursAgo(4) };
    const d = shouldEmailPipelineError("fetch failed: ETIMEDOUT", last, NOW);
    expect(d.send).toBe(false);
    expect(d.reason).toMatch(/already reported 4 hours ago/);
  });

  it("emails again when the error text changes", () => {
    const last = { error: "fetch failed: ETIMEDOUT", at: hoursAgo(1) };
    const d = shouldEmailPipelineError("OGE response had 120 records but zero target 278-T filings", last, NOW);
    expect(d.send).toBe(true);
    expect(d.reason).toMatch(/text changed/);
  });

  it("treats a changed page offset as the same error", () => {
    // Nov. 24 and Nov. 26, 2026: start=16893, then start=16902, both emailed.
    const lag = (n: number) => `OGE API returned an empty page before all records were fetched (start=${n})`;
    const d = shouldEmailPipelineError(lag(16902), { error: lag(16893), at: daysAgo(2) }, NOW);
    expect(d.send).toBe(false);
  });

  it("emails again after three days of the same error", () => {
    expect(shouldEmailPipelineError("same", { error: "same", at: daysAgo(ERROR_REPEAT_DAYS - 1) }, NOW).send).toBe(false);
    const d = shouldEmailPipelineError("same", { error: "same", at: daysAgo(ERROR_REPEAT_DAYS) }, NOW);
    expect(d.send).toBe(true);
    expect(d.reason).toMatch(/persisted for 3 days/);
  });

  it("emails rather than swallows when the last timestamp is unreadable", () => {
    expect(shouldEmailPipelineError("same", { error: "same", at: "not a date" }, NOW).send).toBe(true);
  });
});

describe("announcing un-ingested filings once", () => {
  it("emails when a filing appears that the last run had not seen", () => {
    expect(hasUnannouncedFilings(["a", "b"], ["a"])).toBe(true);
  });

  it("stays quiet while the same list waits to be ingested", () => {
    expect(hasUnannouncedFilings(["a", "b"], ["a", "b"])).toBe(false);
    expect(hasUnannouncedFilings(["a"], ["a", "b"])).toBe(false);
  });

  it("emails when no earlier run recorded a list, and never for an empty one", () => {
    expect(hasUnannouncedFilings(["a"], null)).toBe(true);
    expect(hasUnannouncedFilings([], null)).toBe(false);
  });

  it("puts the standing count in the Sunday line", () => {
    const { summary } = renderHealthLine({
      now: NOW, runsAttempted: 14, runsSucceeded: 14, publishedThisWeek: [], held: [],
      subscribers: { active: 1, pending: 0 }, spend: emptyLedger(), filingsWaiting: 8,
    });
    expect(summary).toMatch(/Waiting to ingest: 8 filings/);
  });
});

describe("holding OGE's morning index lag for the same-day retry", () => {
  const lag = "OGE API returned an empty page before all records were fetched (start=16865)";

  it("holds the empty-last-page failure while a retry is still coming", () => {
    expect(holdForSameDayRetry(lag, true, true)).toBe(true);
  });

  it("does not hold it at the last slot of the day", () => {
    expect(holdForSameDayRetry(lag, false, true)).toBe(false);
  });

  it("does not hold it when the run before did not finish", () => {
    // Yesterday's retry failed or never ran: the retry cannot be trusted.
    expect(holdForSameDayRetry(lag, true, false)).toBe(false);
  });

  it("never holds any other error", () => {
    expect(holdForSameDayRetry("fetch failed: ETIMEDOUT", true, true)).toBe(false);
    expect(holdForSameDayRetry("OGE API returned zero records", true, true)).toBe(false);
  });
});

describe("the weekly health line", () => {
  const base: HealthInput = {
    now: NOW,
    runsAttempted: 14,
    runsSucceeded: 14,
    publishedThisWeek: [],
    held: [],
    subscribers: { active: 95, pending: 4 },
    spend: emptyLedger(),
  };

  it("leads with the monitor and arrives even when there is no news", () => {
    const { headline, summary } = renderHealthLine(base);
    expect(headline).toBe("Weekly check: monitor healthy, 0 filings held");
    expect(summary).toContain("Monitor: 14 runs started in the last seven days, 14 finished, 0 failed.");
    expect(summary).toContain("Published: nothing new went up this week.");
    expect(summary).toContain("Held for a person: nothing waiting.");
    expect(summary).toContain("Subscribers: 95 confirmed, 4 pending confirmation.");
  });

  it("says plainly when nothing ran, which is the 21-day case", () => {
    const { headline, summary } = renderHealthLine({ ...base, runsAttempted: 0, runsSucceeded: 0 });
    expect(headline).toBe("Weekly check: the monitor did not run this week");
    expect(summary).toContain("no runs started in the last seven days");
    expect(summary).toContain("This is the line to act on.");
  });

  it("counts failures without hiding the successes", () => {
    const { headline, summary } = renderHealthLine({ ...base, runsAttempted: 14, runsSucceeded: 11 });
    expect(headline).toContain("11 of 14 monitor runs succeeded");
    expect(summary).toContain("14 runs started in the last seven days, 11 finished, 3 failed.");
  });

  it("ages every hold in days, oldest first", () => {
    const { headline, summary } = renderHealthLine({
      ...base,
      held: [
        { officialName: "Scott Bessent", filingDate: "2026-10-20", createdAt: daysAgo(2), holding: "4 rows" },
        { officialName: "Donald J. Trump", filingDate: "2026-09-17", createdAt: daysAgo(19), holding: "1,156 rows" },
      ],
    });
    expect(headline).toContain("2 filings held");
    const trumpAt = summary.indexOf("Donald J. Trump");
    const bessentAt = summary.indexOf("Scott Bessent");
    expect(trumpAt).toBeGreaterThan(-1);
    expect(trumpAt).toBeLessThan(bessentAt);
    expect(summary).toContain("Donald J. Trump, filing dated 2026-09-17: waiting 19 days. 1,156 rows");
    expect(summary).toContain("Scott Bessent, filing dated 2026-10-20: waiting 2 days.");
  });

  it("handles one held filing without saying 1 filings", () => {
    const { headline } = renderHealthLine({
      ...base,
      held: [{ officialName: "Scott Bessent", filingDate: null, createdAt: daysAgo(1), holding: "1 row" }],
    });
    expect(headline).toContain("1 filing held");
    expect(headline).not.toContain("1 filings");
  });

  it("lists what published, with officials and trades", () => {
    const { summary } = renderHealthLine({
      ...base,
      publishedThisWeek: [
        { date: "2026-10-28", officials: 2, trades: 7 },
        { date: "2026-10-30", officials: 1, trades: 1 },
      ],
    });
    expect(summary).toContain("Published: 2 entries covering 8 new trades.");
    expect(summary).toContain("2026-10-28: 2 officials, 7 trades");
    expect(summary).toContain("2026-10-30: 1 official, 1 trade");
  });

  it("carries the month's spend and says it is an estimate", () => {
    const spend = addSpend(addSpend(emptyLedger(), "anthropic", 1.06, "2026-11"), "openai", 3.4, "2026-11");
    const { summary } = renderHealthLine({ ...base, now: new Date("2026-11-01T14:05:00Z"), spend });
    expect(summary).toContain("anthropic: $1.06 of $15.00");
    expect(summary).toContain("openai: $3.40 of $25.00");
    expect(summary).toContain("Model spend in 2026-11:");
    expect(summary).toContain("not invoices");
  });

  it("reports a waiting digest once a week instead of twice a day", () => {
    expect(renderHealthLine({ ...base, digestWaiting: 5 }).summary).toContain(
      "Digest waiting: 5 officials with new trades are built and unsent."
    );
    // Nothing waiting, and a failed check, both stay silent.
    expect(renderHealthLine({ ...base, digestWaiting: 0 }).summary).not.toContain("Digest waiting");
    expect(renderHealthLine({ ...base, digestWaiting: null }).summary).not.toContain("Digest waiting");
  });
});

describe("ageInDays", () => {
  it("floors to whole days and never goes negative", () => {
    expect(ageInDays(hoursAgo(47), NOW)).toBe(1);
    expect(ageInDays(hoursAgo(48), NOW)).toBe(2);
    expect(ageInDays(new Date(NOW.getTime() + 10_000).toISOString(), NOW)).toBe(0);
    expect(ageInDays("not a date", NOW)).toBe(0);
  });
});
