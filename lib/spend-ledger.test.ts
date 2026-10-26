import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import {
  addSpend,
  assertMonthlyBudget,
  AUTOPILOT_RUN_CEILING_USD,
  DEFAULT_RUN_CEILING_USD,
  describeMonth,
  emptyLedger,
  ingestCeilingUsd,
  MONTHLY_CAP_USD,
  MonthlyBudgetError,
  monthKey,
  monthTotal,
  overMonthlyCap,
  readSpendLedger,
  recordLedgerSpend,
} from "./spend-ledger";

const file = () => path.join(mkdtempSync(path.join(tmpdir(), "oc-spend-")), "spend-ledger.json");
const OCT = new Date("2026-10-25T23:30:00Z");
const NOV = new Date("2026-11-01T00:10:00Z");

describe("the per-run ceiling", () => {
  it("defaults to the hand-run number, and lower under autopilot", () => {
    expect(ingestCeilingUsd([])).toBe(DEFAULT_RUN_CEILING_USD);
    expect(ingestCeilingUsd([], "off")).toBe(DEFAULT_RUN_CEILING_USD);
    expect(ingestCeilingUsd([], "on")).toBe(AUTOPILOT_RUN_CEILING_USD);
    expect(AUTOPILOT_RUN_CEILING_USD).toBeLessThan(DEFAULT_RUN_CEILING_USD);
  });

  it("lets an explicit --ceiling win over either default", () => {
    expect(ingestCeilingUsd(["--ceiling", "4.5"])).toBe(4.5);
    expect(ingestCeilingUsd(["--ceiling", "40"], "on")).toBe(40);
    expect(ingestCeilingUsd(["--from-file", "plan.json", "--ceiling", "7"])).toBe(7);
  });

  it("ignores a --ceiling that would turn the brake off", () => {
    // A missing or junk value must not read as "no ceiling"; the whole
    // point of the flag is that it cannot raise the stakes by accident.
    expect(ingestCeilingUsd(["--ceiling"])).toBe(DEFAULT_RUN_CEILING_USD);
    expect(ingestCeilingUsd(["--ceiling", "abc"])).toBe(DEFAULT_RUN_CEILING_USD);
    expect(ingestCeilingUsd(["--ceiling", "0"])).toBe(DEFAULT_RUN_CEILING_USD);
    expect(ingestCeilingUsd(["--ceiling", "-5"], "on")).toBe(AUTOPILOT_RUN_CEILING_USD);
  });
});

describe("the monthly ledger", () => {
  it("keys months by UTC, so a late-evening run lands in the month it belongs to", () => {
    expect(monthKey(OCT)).toBe("2026-10");
    expect(monthKey(NOV)).toBe("2026-11");
  });

  it("adds per provider per month and leaves other months alone", () => {
    let l = emptyLedger();
    l = addSpend(l, "anthropic", 1.5, "2026-10");
    l = addSpend(l, "anthropic", 0.75, "2026-10");
    l = addSpend(l, "openai", 4, "2026-10");
    l = addSpend(l, "anthropic", 9, "2026-11");
    expect(monthTotal(l, "anthropic", "2026-10")).toBe(2.25);
    expect(monthTotal(l, "openai", "2026-10")).toBe(4);
    expect(monthTotal(l, "xai", "2026-10")).toBe(0);
    expect(monthTotal(l, "anthropic", "2026-11")).toBe(9);
  });

  it("does not accumulate float noise over hundreds of small chunks", () => {
    let l = emptyLedger();
    for (let i = 0; i < 300; i++) l = addSpend(l, "anthropic", 0.01, "2026-10");
    expect(monthTotal(l, "anthropic", "2026-10")).toBe(3);
  });

  it("reports over the cap at the cap, not past it", () => {
    let l = addSpend(emptyLedger(), "anthropic", MONTHLY_CAP_USD.anthropic - 0.01, "2026-10");
    expect(overMonthlyCap(l, "anthropic", "2026-10")).toBe(false);
    l = addSpend(l, "anthropic", 0.01, "2026-10");
    expect(monthTotal(l, "anthropic", "2026-10")).toBe(MONTHLY_CAP_USD.anthropic);
    expect(overMonthlyCap(l, "anthropic", "2026-10")).toBe(true);
    // One provider at its cap never stops another.
    expect(overMonthlyCap(l, "openai", "2026-10")).toBe(false);
  });

  it("documents the caps the design approved", () => {
    expect(MONTHLY_CAP_USD.anthropic).toBe(15);
    expect(MONTHLY_CAP_USD.openai).toBe(25);
  });

  it("round-trips through a file and carries a total across runs", () => {
    const f = file();
    expect(monthTotal(readSpendLedger(f), "openai", monthKey(OCT))).toBe(0);
    recordLedgerSpend("openai", 3.4, f, OCT);
    recordLedgerSpend("openai", 1.6, f, OCT);
    recordLedgerSpend("anthropic", 0.9, f, OCT);
    const reread = readSpendLedger(f);
    expect(monthTotal(reread, "openai", monthKey(OCT))).toBe(5);
    expect(monthTotal(reread, "anthropic", monthKey(OCT))).toBe(0.9);
    // A new month starts clean rather than inheriting the old total.
    recordLedgerSpend("openai", 0.2, f, NOV);
    expect(monthTotal(readSpendLedger(f), "openai", monthKey(NOV))).toBe(0.2);
    expect(monthTotal(readSpendLedger(f), "openai", monthKey(OCT))).toBe(5);
  });

  it("treats an unreadable ledger as unspent rather than crashing an ingest", () => {
    const f = file();
    writeFileSync(f, "{not json");
    expect(readSpendLedger(f).months).toEqual({});
  });

  it("refuses to start a paid lane at or above the month's cap, and names the provider", () => {
    const f = file();
    recordLedgerSpend("openai", MONTHLY_CAP_USD.openai, f, OCT);
    expect(() => assertMonthlyBudget("openai", f, OCT)).toThrowError(MonthlyBudgetError);
    try {
      assertMonthlyBudget("openai", f, OCT);
    } catch (err) {
      expect((err as MonthlyBudgetError).provider).toBe("openai");
      expect((err as MonthlyBudgetError).month).toBe("2026-10");
      expect((err as Error).message).toMatch(/monthly openai budget reached/);
    }
    // The other providers and the next month are untouched.
    expect(() => assertMonthlyBudget("anthropic", f, OCT)).not.toThrow();
    expect(() => assertMonthlyBudget("openai", f, NOV)).not.toThrow();
  });

  it("writes one line a person can read in an email", () => {
    const l = addSpend(addSpend(emptyLedger(), "anthropic", 1.2, "2026-10"), "openai", 13, "2026-10");
    expect(describeMonth(l, "2026-10")).toBe(
      "anthropic: $1.20 of $15.00; openai: $13.00 of $25.00; xai: $0.00 of $5.00"
    );
  });
});
