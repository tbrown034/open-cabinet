/**
 * Where every number in an answer comes from.
 *
 * This module runs a validated plan over the published rows and returns the
 * result. No model is involved and no model output reaches it. It is ordinary
 * filtering and arithmetic against the same amount catalog the rest of the
 * site uses (lib/amounts.ts), which means an answer and the page a reader can
 * open agree by construction.
 *
 * Two things come back beside the data: `numbers`, every raw figure the result
 * contains, and `displayStrings`, the preformatted way the site would print
 * them. The phrasing check in check.ts compares the model's sentence against
 * those two lists, so a rounded figure is allowed only when this file produced
 * the rounding.
 */
import {
  amountRangeToMin,
  amountRangeToMax,
  amountRangeToMidpoint,
  sumAmountEstimates,
  amountRangeLabel,
} from "../amounts";
import { formatCompactCurrency, formatDate } from "../format";
import { companyGroupName } from "../assets";
import { INSTRUMENT_LABEL } from "../instrument-type";
import type {
  PendingRow,
  PublishedRow,
  PublishedRowsData,
} from "../published-rows";
import type { Aggregate, QueryPlan } from "./plan";

export interface ResultRow {
  officialName: string;
  officialSlug: string;
  agency: string;
  description: string;
  ticker: string | null;
  type: string;
  date: string | null;
  dateDisplay: string;
  amount: string | null;
  amountLabel: string | null;
  lateFilingFlag: boolean | null;
  sourceKind: string;
  sourceUrl: string | null;
  verificationState: string;
}

export interface RankedOfficial {
  name: string;
  slug: string;
  /** The official's title and agency, for the sentence ("Christopher Wright, Secretary of Energy"). */
  title?: string;
  agency?: string;
  count: number;
  estimate: number;
  estimateDisplay: string;
}

export interface RankedAsset {
  ticker: string | null;
  label: string;
  count: number;
  estimate: number;
  estimateDisplay: string;
}

export interface MonthCount {
  month: string;
  count: number;
}

export interface LateShare {
  /** Rows the filer certified as reported late. */
  late: number;
  /** Rows the filters matched, the denominator. */
  total: number;
  /** Rounded to one decimal place. Computed here, never by a model. */
  percent: number;
  /** The sentence fragment, preformatted so no model has to divide. */
  display: string;
}

export interface ExecuteResult {
  aggregate: Aggregate;
  /** Rows the filters matched, before any display cap. */
  matchedRows: number;
  /** Matched rows with no printed transaction date; time answers cannot place them. */
  undatedRows?: number;
  /** Who the plan is about, from the roster, whether or not anything matched. */
  subjectOfficials?: Array<{ name: string; title: string; agency?: string }>;
  /** What the plan is about: a company name with its symbol, a search text, or an asset kind. */
  assetLabel?: string | null;
  /** Rows shown, when the aggregate lists or ranks. */
  shownRows?: number;
  /**
   * Distinct groups the ranking found before the limit cut it. A sentence
   * that says "three officials" needs this figure, not the length of the
   * truncated list, and the number check will not accept it otherwise.
   */
  groupCount?: number;
  count?: number;
  totals?: {
    estimate: number;
    estimateDisplay: string;
    estimateCompact: string;
    knownCount: number;
    unknownCount: number;
    openEndedCount: number;
  };
  rows?: ResultRow[];
  topOfficials?: RankedOfficial[];
  topAssets?: RankedAsset[];
  byMonth?: MonthCount[];
  /**
   * Officials the question named that matched no verified row. On a
   * comparison this is the answer, not a footnote: "Bessent has none" is
   * what the reader asked about half of.
   */
  missingOfficials?: string[];
  lateShare?: LateShare;
  /**
   * How many matched rows came from each lane. The site reads two kinds of
   * filing: 278-T periodic transaction reports and Part 7 of annual and
   * termination reports (Sept. 14, 2026). A sentence that mixes them has to
   * say so, because only 278-T rows carry a late-filing column and because
   * the two lanes are different documents a reader might open.
   */
  bySource?: { periodic: number; annual: number };
  firstDate?: string | null;
  lastDate?: string | null;
  /** Every raw figure in this result. */
  numbers: number[];
  /** Every preformatted figure or date string in this result. */
  displayStrings: string[];
}

const DEFAULT_LIST_LIMIT = 10;
const DEFAULT_RANK_LIMIT = 5;

/**
 * "Sale" in a question means every sale the form records, including
 * "Sale (Partial)" and "Sale (Full)". Matching the exact string only would
 * quietly undercount, which is worse than being explicit about the family.
 */
function typeMatches(rowType: string, wanted: string[]): boolean {
  return wanted.some((w) => {
    if (w === rowType) return true;
    if (w === "Sale") return rowType.startsWith("Sale");
    return false;
  });
}

export function filterRows(plan: QueryPlan, rows: PublishedRow[]): PublishedRow[] {
  const f = plan.filters;
  const officials = f.officials ? new Set(f.officials) : null;
  const tickers = f.tickers ? new Set(f.tickers) : null;
  const needle = f.descriptionContains?.toLowerCase() ?? null;

  return rows.filter((row) => {
    if (officials && !officials.has(row.officialSlug)) return false;
    if (tickers && (!row.ticker || !tickers.has(row.ticker))) return false;
    if (needle && !row.description.toLowerCase().includes(needle)) return false;
    if (f.instrumentTypes && f.instrumentTypes.length > 0 && !(f.instrumentTypes as string[]).includes(row.instrumentType)) return false;
    if (f.types && f.types.length > 0 && !typeMatches(row.type, f.types)) return false;
    // A row with no printed date never satisfies a date filter.
    if ((f.dateFrom || f.dateTo) && row.date === null) return false;
    if (f.dateFrom && row.date !== null && row.date < f.dateFrom) return false;
    if (f.dateTo && row.date !== null && row.date > f.dateTo) return false;
    if (f.lateOnly && !row.lateFilingFlag) return false;
    // A filing discloses a band, not a figure, so a dollar bound is a
    // statement about the band: the whole disclosed range has to sit inside
    // the window. An unknown amount clears no bound, and an open-ended range
    // has no ceiling to test, so both drop out when a ceiling is set.
    if (f.amountAtLeast !== undefined) {
      if (row.amount === null) return false;
      if (amountRangeToMin(row.amount) < f.amountAtLeast) return false;
    }
    if (f.amountAtMost !== undefined) {
      if (row.amount === null) return false;
      const max = amountRangeToMax(row.amount);
      if (max === null || max > f.amountAtMost) return false;
    }
    return true;
  });
}

export interface PendingCounts {
  /** A check disagreed; a person decides. */
  underReview: number;
  /** Reads disagreed, so the row waits for a person to settle it. */
  auditPending: number;
  /** One model read it and nothing has compared it. */
  notYetCompared: number;
  total: number;
}

/**
 * The same filters over the rows that are not checked.
 *
 * This is what separates "we do not track that" from "we track it and none of
 * it has cleared a check." It runs on every answer now, not only on a miss
 * (Grok, Sept. 6), because a reader owed the size of what was left out is owed
 * it when there IS an answer too.
 */
export function countPending(
  plan: QueryPlan,
  pendingRows: PendingRow[]
): PendingCounts {
  const matched = filterRows(plan, pendingRows) as PendingRow[];
  const of = (state: PendingRow["pending"]) =>
    matched.filter((r) => r.pending === state).length;
  return {
    underReview: of("underReview"),
    auditPending: of("auditPending"),
    notYetCompared: of("notYetCompared"),
    total: matched.length,
  };
}

/** Long form, "$4.5 million", for figures a sentence would round. */
export function spellDollars(value: number): string {
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(1)} billion`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)} million`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)} thousand`;
  return `$${value.toLocaleString("en-US")}`;
}

function moneyStrings(value: number): string[] {
  return [
    `$${value.toLocaleString("en-US")}`,
    formatCompactCurrency(value),
    spellDollars(value),
    readerMoney(value),
  ];
}

/** "$65.9 million", "$1.86 billion", "$401,500": the form a story prints. */
export function readerMoney(value: number): string {
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2).replace(/\.?0+$/, "")} billion`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")} million`;
  return `$${value.toLocaleString("en-US")}`;
}

function toResultRow(row: PublishedRow): ResultRow {
  return {
    officialName: row.officialName,
    officialSlug: row.officialSlug,
    agency: row.agency,
    description: row.description,
    ticker: row.ticker,
    type: row.type,
    date: row.date,
    dateDisplay: row.date === null ? "No date printed" : formatDate(row.date),
    amount: row.amount,
    amountLabel: row.amount ? amountRangeLabel(row.amount) : null,
    lateFilingFlag: row.lateFilingFlag,
    sourceKind: row.sourceKind,
    sourceUrl: row.sourceUrl,
    verificationState: row.verificationState,
  };
}

export function execute(plan: QueryPlan, data: PublishedRowsData): ExecuteResult {
  const matched = filterRows(plan, data.rows);
  const numbers = new Set<number>();
  const subjectOfficials = (plan.filters.officials ?? [])
    .map((slug) => data.officials.find((o) => o.slug === slug))
    .filter((o): o is NonNullable<typeof o> => !!o)
    .map((o) => ({ name: o.name, title: o.title, agency: o.agency }));
  // Named from every row that carries the symbol, not only the matched
  // ones, so a zero result still says "Liberty Energy Inc (LBRT)".
  const assetLabel = assetLabelFor(plan, data.rows);
  const displayStrings = new Set<string>();

  const addNumber = (n: number) => {
    numbers.add(n);
    displayStrings.add(n.toLocaleString("en-US"));
  };
  const addMoney = (n: number) => {
    numbers.add(n);
    for (const s of moneyStrings(n)) displayStrings.add(s);
  };
  const addDate = (d: string) => {
    displayStrings.add(d);
    displayStrings.add(formatDate(d));
  };

  const result: ExecuteResult = {
    aggregate: plan.aggregate,
    matchedRows: matched.length,
    subjectOfficials,
    assetLabel,
    numbers: [],
    displayStrings: [],
  };
  addNumber(matched.length);
  {
    const annual = matched.filter((r) => r.sourceKind !== "278-T").length;
    result.bySource = { periodic: matched.length - annual, annual };
    if (annual > 0) {
      addNumber(annual);
      addNumber(matched.length - annual);
    }
  }

  // The query's own figures. A sentence may restate the date range or the
  // dollar floor it was given, and those came from the validated plan, not
  // from the model's arithmetic.
  if (plan.filters.dateFrom) addDate(plan.filters.dateFrom);
  if (plan.filters.dateTo) addDate(plan.filters.dateTo);
  if (plan.filters.amountAtLeast !== undefined) addMoney(plan.filters.amountAtLeast);
  if (plan.filters.amountAtMost !== undefined) addMoney(plan.filters.amountAtMost);

  const limit = Math.min(
    plan.limit ??
      (plan.aggregate === "list" ? DEFAULT_LIST_LIMIT : DEFAULT_RANK_LIMIT),
    25
  );

  switch (plan.aggregate) {
    case "count": {
      result.count = matched.length;
      break;
    }
    case "sum_estimate": {
      const totals = sumAmountEstimates(matched);
      result.totals = {
        estimate: totals.estimate,
        estimateDisplay: `$${totals.estimate.toLocaleString("en-US")}`,
        estimateCompact: formatCompactCurrency(totals.estimate),
        knownCount: totals.knownCount,
        unknownCount: totals.unknownCount,
        openEndedCount: totals.openEndedCount,
      };
      addMoney(totals.estimate);
      addNumber(totals.knownCount);
      addNumber(totals.unknownCount);
      addNumber(totals.openEndedCount);
      break;
    }
    case "list": {
      // The plan states its ordering, so a question about the largest sales
      // cannot be answered with whatever happened to be newest.
      const ordered =
        plan.sort === "amount" || plan.sort === "amount_asc"
          ? [...matched].sort((a, b) => {
              // Unknown amounts have no size and sort last either way, the
              // same way they are excluded from every total. Ties break by
              // date, newest first, so the order is stable and stated.
              const av = a.amount === null ? null : amountRangeToMidpoint(a.amount);
              const bv = b.amount === null ? null : amountRangeToMidpoint(b.amount);
              if (av === null && bv === null) return (b.date ?? "").localeCompare(a.date ?? "");
              if (av === null) return 1;
              if (bv === null) return -1;
              const diff = plan.sort === "amount" ? bv - av : av - bv;
              return diff || (b.date ?? "").localeCompare(a.date ?? "");
            })
          : matched;
      const shown = ordered.slice(0, limit);
      result.rows = shown.map(toResultRow);
      result.shownRows = shown.length;
      addNumber(shown.length);
      for (const row of shown) {
        if (row.date) addDate(row.date);
        // A listed row's disclosed range is a figure the sentence may quote.
        if (row.amount) {
          // Both the filing's range and the site's short label; the model
          // may quote either.
          displayStrings.add(row.amount);
          displayStrings.add(amountRangeLabel(row.amount));
        }
        // Figures inside an asset name (a bond coupon, a maturity year) are
        // the row's own and may be quoted.
        displayStrings.add(row.description);
      }
      break;
    }
    case "top_officials": {
      const groups = new Map<string, { name: string; slug: string; title: string; agency: string; rows: PublishedRow[] }>();
      for (const row of matched) {
        const g = groups.get(row.officialSlug) ?? {
          name: row.officialName,
          slug: row.officialSlug,
          title: row.title,
          agency: row.agency,
          rows: [],
        };
        g.rows.push(row);
        groups.set(row.officialSlug, g);
      }
      const ranked = Array.from(groups.values())
        .map((g) => {
          const estimate = sumAmountEstimates(g.rows).estimate;
          return {
            name: g.name,
            slug: g.slug,
            title: g.title,
            agency: g.agency,
            count: g.rows.length,
            estimate,
            estimateDisplay: `$${estimate.toLocaleString("en-US")}`,
          };
        })
        // Rows first, dollars only when the question asked by value. "Who
        // sold X" is a headcount question; ranking it by midpoint dollars
        // put an official with 2 rows above one with 6 (Sept. 7 batch test).
        .sort((a, b) =>
          plan.sort === "amount"
            ? b.estimate - a.estimate || b.count - a.count
            : b.count - a.count || b.estimate - a.estimate
        )
        .slice(0, limit);
      result.topOfficials = ranked;
      result.shownRows = ranked.length;
      result.groupCount = groups.size;
      const named = plan.filters.officials ?? [];
      if (named.length > 1) {
        const nameBySlug = new Map(data.officials.map((o) => [o.slug, o.name]));
        result.missingOfficials = named
          .filter((slug) => !groups.has(slug))
          .map((slug) => nameBySlug.get(slug) ?? slug);
      }
      addNumber(groups.size);
      for (const r of ranked) {
        addNumber(r.count);
        addMoney(r.estimate);
      }
      break;
    }
    case "top_assets": {
      const groups = new Map<string, { ticker: string | null; label: string; rows: PublishedRow[] }>();
      for (const row of matched) {
        const key = row.ticker ?? row.description.trim().toLowerCase();
        const g = groups.get(key) ?? {
          ticker: row.ticker,
          label: row.ticker ?? row.description.trim(),
          rows: [],
        };
        g.rows.push(row);
        groups.set(key, g);
      }
      const ranked = Array.from(groups.values())
        .map((g) => {
          const estimate = sumAmountEstimates(g.rows).estimate;
          // A symbol reads as the company name the filings print for it,
          // with the symbol: "Microsoft Corp (MSFT)", never bare "MSFT".
          const label = g.ticker ? companyLabel(g.ticker, g.rows.map((r) => r.description)) : g.label;
          return {
            ticker: g.ticker,
            label,
            count: g.rows.length,
            estimate,
            estimateDisplay: `$${estimate.toLocaleString("en-US")}`,
          };
        })
        .sort((a, b) => b.count - a.count || b.estimate - a.estimate)
        .slice(0, limit);
      result.topAssets = ranked;
      result.shownRows = ranked.length;
      result.groupCount = groups.size;
      addNumber(groups.size);
      for (const r of ranked) {
        addNumber(r.count);
        addMoney(r.estimate);
      }
      break;
    }
    case "by_month": {
      const counts = new Map<string, number>();
      result.undatedRows = matched.filter((r) => r.date === null).length;
      addNumber(result.undatedRows);
      for (const row of matched) {
        if (row.date === null) continue;
        const month = row.date.slice(0, 7);
        counts.set(month, (counts.get(month) ?? 0) + 1);
      }
      const byMonth = Array.from(counts.entries())
        .map(([month, count]) => ({ month, count }))
        .sort((a, b) => a.month.localeCompare(b.month));
      result.byMonth = byMonth;
      result.groupCount = byMonth.length;
      addNumber(byMonth.length);
      for (const m of byMonth) {
        addNumber(m.count);
        displayStrings.add(m.month);
      }
      break;
    }
    case "late_share": {
      // Numerator and denominator over 278-T rows: a row read from an
      // annual report has no late column and belongs in neither.
      const periodic = matched.filter((r) => r.sourceKind === "278-T");
      const late = periodic.filter((r) => r.lateFilingFlag).length;
      const total = periodic.length;
      const percent = total === 0 ? 0 : Math.round((late / total) * 1000) / 10;
      // AP style: "percent" in running text. And the statistic describes the
      // rows in this query, which are checked rows, not the whole record.
      const display =
        `${late.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} checked ` +
        `278-T trades in this query (${percent} percent) were flagged late`;
      result.lateShare = { late, total, percent, display };
      addNumber(late);
      addNumber(total);
      displayStrings.add(`${percent} percent`);
      displayStrings.add(`${percent}%`);
      displayStrings.add(display);
      break;
    }
    case "first_last_dates": {
      const dates = matched.map((r) => r.date).filter((d): d is string => d !== null).sort();
      result.undatedRows = matched.length - dates.length;
      addNumber(result.undatedRows);
      result.firstDate = dates[0] ?? null;
      result.lastDate = dates[dates.length - 1] ?? null;
      if (result.firstDate) addDate(result.firstDate);
      if (result.lastDate) addDate(result.lastDate);
      break;
    }
  }

  // Every count a sentence could legitimately cite has to be in the vouched
  // set, including how many rows are on screen (Codex, Sept. 6: a correct
  // "2 verified results shown" was being refused).
  if (result.shownRows !== undefined) addNumber(result.shownRows);
  if (result.groupCount !== undefined) addNumber(result.groupCount);

  result.numbers = Array.from(numbers);
  result.displayStrings = Array.from(displayStrings);
  return result;
}

/**
 * A reader's name for what the plan is about. A symbol becomes the company
 * name the filings print for it plus the symbol; a text search is quoted;
 * an asset kind uses the lane's label. Null when the plan names no asset.
 */
export function assetLabelFor(plan: QueryPlan, matched: PublishedRow[]): string | null {
  const f = plan.filters;
  if (f.tickers && f.tickers.length > 0) {
    return f.tickers
      .map((t) => {
        return companyLabel(t, matched.filter((r) => r.ticker === t).map((r) => r.description));
      })
      .join(" or ");
  }
  if (f.descriptionContains) return `"${f.descriptionContains}"`;
  if (f.instrumentTypes && f.instrumentTypes.length > 0) {
    const kinds = f.instrumentTypes.map(instrumentPlural);
    return kinds.length > 1 ? `${kinds.slice(0, -1).join(", ")} or ${kinds[kinds.length - 1]}` : kinds[0];
  }
  return null;
}

/** "Microsoft Corp (MSFT)" from the filed descriptions, or the bare symbol when the filings print only that. */
export function companyLabel(ticker: string, descriptions: string[]): string {
  const name = descriptions.length > 0 ? companyGroupName(descriptions, ticker) : ticker;
  return name.toUpperCase() === ticker ? ticker : `${titleCase(name)} (${ticker})`;
}

/** Plural, reader-facing kind of asset: "municipal bonds", "Treasuries", "ETFs". */
export function instrumentPlural(t: keyof typeof INSTRUMENT_LABEL): string {
  const special: Partial<Record<keyof typeof INSTRUMENT_LABEL, string>> = {
    treasury: "Treasuries",
    etf: "ETFs",
    common_stock: "stocks",
    preferred: "preferred shares",
    crypto: "crypto holdings",
    unknown: "unclassified assets",
  };
  return special[t] ?? `${INSTRUMENT_LABEL[t].toLowerCase()}s`;
}

/** "LIBERTY ENERGY INC" -> "Liberty Energy Inc"; a name already in mixed case is kept. */
function titleCase(name: string): string {
  if (name !== name.toUpperCase()) return name;
  return name.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()).replace(/\b(Inc|Corp|Co|Ltd|Plc|Llc)\b/g, (w) => w);
}
