/**
 * Monthly model spend, accumulated across runs.
 *
 * lib/ingest-stages.ts already stops a single process at a per-run
 * ceiling, but `spend.usd` is a module-level counter that resets when the
 * process exits. Nothing carried a total from one run to the next, so ten
 * runs of $10 each looked the same as one run of $10, and a key running
 * dry mid-run surfaced as a transport error rather than a billing event.
 *
 * This file is that missing total: one object per calendar month, keyed
 * YYYY-MM in UTC, holding dollars per provider. recordSpend appends to it
 * after every paid call, and the ingest reads it before starting a paid
 * lane. A month at or above its cap stops the lane before the first call.
 *
 * The dollars are `estimatedCostUsd`, computed from the hardcoded price
 * tables in scripts/parse-pdf.ts and lib/grok-audit.ts. They are not
 * provider invoices, and no log in data/meta records real token billing.
 * Treat the ledger as a brake, not as accounting.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";

export const SPEND_LEDGER_PATH = path.resolve("data/meta/spend-ledger.json");

/** Who gets the bill. The lane each one pays for:
 *  - anthropic: the primary read (scripts/parse-pdf.ts, claude-sonnet-4-6)
 *  - openai: the second read (lib/second-read.ts, gpt-6-astra)
 *  - xai: the page-audit lane, retired Oct 25, 2026. Nothing in the
 *    ingest calls it; the standalone command still attributes here so a
 *    deliberate run is counted rather than invisible. */
export type SpendProvider = "anthropic" | "openai" | "xai";

export const SPEND_PROVIDERS: SpendProvider[] = ["anthropic", "openai", "xai"];

/**
 * Hard monthly caps, in dollars. A provider at or above its cap refuses
 * to start another paid lane that month. Raising one is a deliberate
 * edit here, not a flag, because the point is that a runaway month
 * cannot be waved through from a command line.
 *
 * Observed need, from data/pdfs/*.parsed.json and data/meta/*-log.json
 * as of Oct 25, 2026: Anthropic $1 to $2 in a normal month and $8.50 in
 * the worst one; OpenAI about $5 a month, with a single 113-page scan
 * reaching $13.25; xAI under $1 a month before the lane was retired.
 * Each cap leaves room for a bad month and stops a broken one.
 */
export const MONTHLY_CAP_USD: Record<SpendProvider, number> = {
  anthropic: 15,
  openai: 25,
  xai: 5,
};

/** What one hand-started ingest may spend before it stops and asks. */
export const DEFAULT_RUN_CEILING_USD = 25;

/**
 * The same ceiling when OPEN_CABINET_AUTOPILOT is "on". Lower, because
 * nobody is reading the terminal. A 40-page Trump scan costs about $11
 * across both paid lanes and finishes; the 113-page May 2026 scan costs
 * about $19 and stops, which is the filing that should stop and ask.
 */
export const AUTOPILOT_RUN_CEILING_USD = 12;

/**
 * The per-run ceiling for an ingest, from its argv and the autopilot
 * switch. An explicit --ceiling wins over both defaults, so a person who
 * has approved a number gets that number. A --ceiling that is not a
 * positive number is ignored rather than turning the brake off.
 */
export function ingestCeilingUsd(args: string[], autopilot?: string): number {
  const i = args.indexOf("--ceiling");
  if (i >= 0) {
    const given = Number(args[i + 1]);
    if (Number.isFinite(given) && given > 0) return given;
    console.warn(`[spend-ledger] ignoring --ceiling ${args[i + 1] ?? "(missing)"}; using the default`);
  }
  return autopilot === "on" ? AUTOPILOT_RUN_CEILING_USD : DEFAULT_RUN_CEILING_USD;
}

export interface SpendLedger {
  version: 1;
  /** Dollars per provider, keyed by "YYYY-MM" in UTC. */
  months: Record<string, Partial<Record<SpendProvider, number>>>;
}

export class MonthlyBudgetError extends Error {
  constructor(
    public readonly provider: SpendProvider,
    public readonly spentUsd: number,
    public readonly capUsd: number,
    public readonly month: string
  ) {
    super(
      `monthly ${provider} budget reached: $${spentUsd.toFixed(2)} of $${capUsd.toFixed(2)} for ${month}; not starting another paid ${provider} lane`
    );
    this.name = "MonthlyBudgetError";
  }
}

export function emptyLedger(): SpendLedger {
  return { version: 1, months: {} };
}

/** The ledger key for a moment, "YYYY-MM" in UTC so a run near midnight
 * lands in one month whatever the machine's timezone is. */
export function monthKey(when: Date = new Date()): string {
  return when.toISOString().slice(0, 7);
}

export function readSpendLedger(file = SPEND_LEDGER_PATH): SpendLedger {
  if (!existsSync(file)) return emptyLedger();
  try {
    const parsed = JSON.parse(readFileSync(file, "utf-8")) as Partial<SpendLedger>;
    if (!parsed || typeof parsed !== "object" || !parsed.months) return emptyLedger();
    return { version: 1, months: parsed.months };
  } catch {
    // A truncated or hand-edited ledger must not stop an ingest, but it
    // must not read as "nothing spent" silently either.
    console.warn(`[spend-ledger] ${file} could not be parsed; treating this month as unspent`);
    return emptyLedger();
  }
}

export function writeSpendLedger(ledger: SpendLedger, file = SPEND_LEDGER_PATH): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(ledger, null, 2) + "\n");
}

/** Dollars recorded for one provider in one month. */
export function monthTotal(ledger: SpendLedger, provider: SpendProvider, month = monthKey()): number {
  return ledger.months[month]?.[provider] ?? 0;
}

/** Pure: the ledger with `usd` added to one provider's month. */
export function addSpend(
  ledger: SpendLedger,
  provider: SpendProvider,
  usd: number,
  month = monthKey()
): SpendLedger {
  const current = ledger.months[month] ?? {};
  // Rounded to the cent the ledger is read in, so repeated small calls do
  // not accumulate float noise across hundreds of chunks.
  const next = Math.round((((current[provider] ?? 0) + usd) + Number.EPSILON) * 10000) / 10000;
  return { version: 1, months: { ...ledger.months, [month]: { ...current, [provider]: next } } };
}

/** At or above the cap. "At" counts: $15.00 of $15 stops. */
export function overMonthlyCap(ledger: SpendLedger, provider: SpendProvider, month = monthKey()): boolean {
  return monthTotal(ledger, provider, month) >= MONTHLY_CAP_USD[provider];
}

/**
 * Add a paid call to the ledger on disk and return the new ledger. The
 * read and the write are both synchronous with nothing awaited between
 * them, so two workers in one process cannot interleave and lose a call.
 */
export function recordLedgerSpend(
  provider: SpendProvider,
  usd: number,
  file = SPEND_LEDGER_PATH,
  when: Date = new Date()
): SpendLedger {
  const next = addSpend(readSpendLedger(file), provider, usd, monthKey(when));
  writeSpendLedger(next, file);
  return next;
}

/**
 * Throw before starting a paid lane whose provider has reached its cap
 * for the month. Called at the top of each paid lane, so a run that is
 * already over budget makes no call at all.
 */
export function assertMonthlyBudget(
  provider: SpendProvider,
  file = SPEND_LEDGER_PATH,
  when: Date = new Date()
): void {
  const month = monthKey(when);
  const ledger = readSpendLedger(file);
  if (overMonthlyCap(ledger, provider, month)) {
    throw new MonthlyBudgetError(provider, monthTotal(ledger, provider, month), MONTHLY_CAP_USD[provider], month);
  }
}

/** One line per provider for an email or a console summary. */
export function describeMonth(ledger: SpendLedger, month = monthKey()): string {
  return SPEND_PROVIDERS.map(
    (p) => `${p}: $${monthTotal(ledger, p, month).toFixed(2)} of $${MONTHLY_CAP_USD[p].toFixed(2)}`
  ).join("; ");
}
