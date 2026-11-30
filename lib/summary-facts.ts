/**
 * The facts a summary may state, computed in code from an official's rows.
 *
 * The model that writes an official's summary never sees the transactions.
 * It sees this fact block and nothing else, so every number it could use
 * is one the code computed. The block's hash is stored beside a published
 * summary; when the facts change, the summary is known to be stale rather
 * than silently wrong. Pure: no I/O, no model.
 */
import { sumAmountEstimates, transactionEstimate, type AmountRange } from "./amounts";

/** The subset of an official file the summary facts are computed from. */
export interface SummaryInput {
  name: string;
  title?: string;
  agency?: string;
  transactions?: Array<{
    historical?: boolean;
    description: string;
    ticker?: string | null;
    type: string;
    date: string;
    amount: AmountRange | null;
    lateFilingFlag?: boolean | null;
    /** Absent means "278-T" (lib/source-lane.ts). */
    sourceKind?: string;
    periodicStatus?: string;
    sourceUrl?: string | null;
  }>;
  sourceFilings?: Array<{ date: string; url: string; kind?: string }>;
}

type SummaryRow = NonNullable<SummaryInput["transactions"]>[number];
import { createHash } from "crypto";

// AP-style month names (Jan., Feb., March, April, May, June, July, Aug.,
// Sept., Oct., Nov., Dec.). Mirrors lib/format.ts formatDate.
const AP_MONTHS = [
  "Jan.", "Feb.", "March", "April", "May", "June",
  "July", "Aug.", "Sept.", "Oct.", "Nov.", "Dec.",
];

export function apDate(iso: string): string {
  const d = new Date(iso.slice(0, 10) + "T00:00:00");
  if (Number.isNaN(d.getTime())) return "Unknown date";
  return `${AP_MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

// Numbers in summaries must carry thousands separators (3,000 not 3000).
export function withCommas(n: number): string {
  return n.toLocaleString("en-US");
}

export function fmtMoney(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(0)}K`;
  return `$${withCommas(n)}`;
}

export interface Stats {
  last: string;
  total: number;
  sales: number;
  purchases: number;
  exchanges: number;
  late: number;
  /** Share of 278-T rows the filer certified late (numerator and denominator). */
  latePct: number;
  /** 278-T rows, the late share's denominator. */
  periodic: number;
  /** Rows read from an annual or termination report. */
  annualLane: number;
  /** Of those, rows on no 278-T OGE had posted. */
  annualNotOnPosted278t: number;
  estTotal: string;
  estSales: string;
  estPurchases: string;
  firstDate: string | null;
  lastDate: string | null;
  topAssets: { label: string; count: number }[];
  largest: string;
}

export function computeStats(d: SummaryInput): Stats {
  const txs = (d.transactions || []).filter((tx) => !tx.historical);
  const sales = txs.filter((t) => t.type?.startsWith("Sale"));
  const purchases = txs.filter((t) => t.type === "Purchase");
  const exchanges = txs.filter((t) => t.type === "Exchange");
  // Late arithmetic is over 278-T rows only. An annual-lane row has no
  // late column, so it is in the total but not in either side of the share.
  const isPeriodic = (t: { sourceKind?: string }) => (t.sourceKind ?? "278-T") === "278-T";
  const periodicRows = txs.filter(isPeriodic);
  const late = periodicRows.filter((t) => t.lateFilingFlag).length;
  const annualLaneRows = txs.filter((t) => !isPeriodic(t));
  const sum = (arr: typeof txs) => sumAmountEstimates(arr).estimate;

  const dates = txs.map((t) => t.date).filter(Boolean).sort();
  const byAsset: Record<string, number> = {};
  for (const t of txs) {
    const key = t.ticker || t.description;
    byAsset[key] = (byAsset[key] || 0) + 1;
  }
  const topAssets = Object.entries(byAsset)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([label, count]) => ({ label, count }));

  // Largest single transaction by range midpoint.
  let largest = "n/a";
  let largestVal = -1;
  for (const t of txs) {
    const v = transactionEstimate(t) ?? -1;
    if (v > largestVal) {
      largestVal = v;
      largest = `${t.description} (${t.amount})`;
    }
  }

  return {
    last: d.name.split(",")[0].trim(),
    total: txs.length,
    sales: sales.length,
    purchases: purchases.length,
    exchanges: exchanges.length,
    late,
    latePct: periodicRows.length ? Math.round((late / periodicRows.length) * 100) : 0,
    periodic: periodicRows.length,
    annualLane: annualLaneRows.length,
    annualNotOnPosted278t: annualLaneRows.filter((t) => t.periodicStatus === "not-on-posted-278t").length,
    estTotal: fmtMoney(sum(txs)),
    estSales: fmtMoney(sum(sales)),
    estPurchases: fmtMoney(sum(purchases)),
    firstDate: dates[0] || null,
    lastDate: dates[dates.length - 1] || null,
    topAssets,
    largest,
  };
}

// ── DETERMINISTIC MODE ──
/** "257 sales (estimated $19.1M) and 494 purchases (estimated $74.1M)" */
function splitPhrase(rows: SummaryRow[], withEstimates: boolean): string {
  const part = (label: string, plural: string, match: SummaryRow[]) => {
    if (match.length === 0) return null;
    const { estimate } = sumAmountEstimates(match);
    const money = withEstimates && estimate > 0 ? ` (estimated ${fmtMoney(estimate)})` : "";
    return `${withCommas(match.length)} ${match.length === 1 ? label : plural}${money}`;
  };
  const parts = [
    part("sale", "sales", rows.filter((t) => t.type?.startsWith("Sale"))),
    part("purchase", "purchases", rows.filter((t) => t.type === "Purchase")),
    part("exchange", "exchanges", rows.filter((t) => t.type === "Exchange")),
    part(
      "row with no transaction type stated",
      "rows with no transaction type stated",
      rows.filter((t) => !t.type?.startsWith("Sale") && t.type !== "Purchase" && t.type !== "Exchange")
    ),
  ].filter((x): x is string => x !== null);
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function dateSpan(rows: SummaryRow[]): string {
  const dates = rows.map((t) => t.date).filter(Boolean).sort();
  if (dates.length === 0) return "";
  const [first, last] = [dates[0], dates[dates.length - 1]];
  return first === last ? `dated ${apDate(first)}` : `dated from ${apDate(first)} to ${apDate(last)}`;
}

/**
 * The summary computed from the rows: no model, so no approval and nothing
 * to go stale. An ingest rewrites it every time (reconcileSummaryAfterIngest).
 * 278-T rows and annual or termination rows are described apart, because
 * only the first kind has a late column.
 */
export function buildDeterministic(d: SummaryInput): string {
  const last = d.name.split(",")[0].trim();
  const rows = (d.transactions ?? []).filter((t) => !t.historical);
  const periodic = rows.filter((t) => (t.sourceKind ?? "278-T") === "278-T");
  const out: string[] = [];
  const n = (count: number, one: string, many: string) => `${withCommas(count)} ${count === 1 ? one : many}`;

  if (periodic.length > 0) {
    out.push(
      `${last} reported ${n(periodic.length, "transaction", "transactions")} on 278-T periodic transaction reports, ` +
        `${dateSpan(periodic)}: ${splitPhrase(periodic, true)}.`
    );
    const late = periodic.filter((t) => t.lateFilingFlag).length;
    out.push(
      late === 0
        ? periodic.length === 1
          ? "It was not flagged as filed late."
          : "None were flagged as filed late."
        : `${periodic.length === 1 ? "It was" : late === periodic.length ? `All ${withCommas(late)} were` : `${withCommas(late)} of the ${withCommas(periodic.length)} ${late === 1 ? "was" : "were"}`} ` +
            "flagged as filed late, meaning the filing says notification of the trade was received more than 30 days before the report."
    );
    const noAmount = periodic.filter((t) => t.amount === null).length;
    if (noAmount > 0) {
      out.push(`${n(noAmount, "row states", "rows state")} no dollar range and ${noAmount === 1 ? "is" : "are"} not in the estimates.`);
    }

    // Newest posting date. Skipped when it is the only one (the sentence
    // would repeat the first) or when a report posted that day has no row
    // of its own, since the count would then describe only part of it.
    const reports = (d.sourceFilings ?? []).filter((f) => (f.kind ?? "278-T") === "278-T" && f.date);
    const day = (f: { date: string }) => f.date.slice(0, 10);
    const newest = reports.map(day).sort().pop();
    const latest = reports.filter((f) => day(f) === newest);
    const rowsOf = (url: string) => periodic.filter((t) => t.sourceUrl === url);
    const latestRows = latest.flatMap((f) => rowsOf(f.url));
    if (newest && latestRows.length < periodic.length && latest.every((f) => rowsOf(f.url).length > 0)) {
      const lateNew = latestRows.filter((t) => t.lateFilingFlag).length;
      out.push(
        `The most recent 278-T filing${latest.length === 1 ? "" : "s"}, posted by OGE ${apDate(newest)}, ` +
          `account${latest.length === 1 ? "s" : ""} for ${withCommas(latestRows.length)} of these, ${dateSpan(latestRows)}: ${splitPhrase(latestRows, false)}` +
          `${lateNew > 0 ? `, ${withCommas(lateNew)} flagged late` : ""}.`
      );
    }
  }

  const annual = rows.filter((t) => (t.sourceKind ?? "278-T") !== "278-T");
  if (annual.length > 0) {
    const kinds = new Set(annual.map((t) => t.sourceKind));
    const noun = kinds.size > 1 ? "annual and termination reports" : kinds.has("termination-278e") ? "a termination report" : "annual reports";
    const absent = annual.filter((t) => t.periodicStatus === "not-on-posted-278t").length;
    out.push(
      (periodic.length > 0 ? `Another ${withCommas(annual.length)} ${annual.length === 1 ? "was" : "were"}` : `${last} has ${n(annual.length, "transaction", "transactions")} on this site,`) +
        ` read from ${noun}: ${splitPhrase(annual, true)}.` +
        (absent === 0 ? "" : ` ${absent === annual.length ? "None" : `Of those, ${withCommas(absent)}`} ${absent === annual.length ? "were found" : absent === 1 ? "was not found" : "were not found"} on any posted 278-T.`)
    );
  }
  const history = (d.transactions ?? []).filter((t) => t.historical).length;
  if (history > 0) {
    out.push(`${n(history, "row", "rows")} from earlier reports ${history === 1 ? "is" : "are"} kept as history and left out of these totals.`);
  }
  if (rows.some((t) => t.amount !== null)) out.push("Estimates use the midpoint of each reported range.");
  return out.join(" ");
}

export function buildFactBlock(s: Stats, d: SummaryInput, extra?: string): string {
  const lines: string[] = [];
  lines.push(`Official: ${d.name} — ${d.title}, ${d.agency}`);
  lines.push(`Last name to use in prose: ${s.last}`);
  lines.push(`Total transactions: ${withCommas(s.total)}`);
  lines.push(`Sales (all Sale types): ${withCommas(s.sales)} (estimated ${s.estSales})`);
  lines.push(`Purchases: ${withCommas(s.purchases)} (estimated ${s.estPurchases})`);
  if (s.exchanges) lines.push(`Exchanges: ${withCommas(s.exchanges)}`);
  lines.push(`Estimated total value (all transactions, cumulative): ${s.estTotal}`);
  // The 278-T denominator is named only when it differs from the total,
  // so the fact block (and its hash) of an official with 278-T rows only
  // is unchanged by the annual-report lane.
  lines.push(
    s.annualLane > 0
      ? `Late-filed transactions: ${withCommas(s.late)} of ${withCommas(s.periodic)} on periodic reports (${s.latePct} percent); the annual-report rows have no late column`
      : `Late-filed transactions: ${withCommas(s.late)} of ${withCommas(s.total)} (${s.latePct} percent)`
  );
  if (s.annualLane > 0) {
    lines.push(
      `Transactions read from annual or termination reports (Part 7): ${withCommas(s.annualLane)}, of which ${withCommas(s.annualNotOnPosted278t)} appear on no 278-T OGE had posted`
    );
  }
  if (s.firstDate && s.lastDate) {
    lines.push(
      `Transaction date range: ${apDate(s.firstDate)} to ${apDate(s.lastDate)}`
    );
  }
  lines.push(`Largest single transaction (by range midpoint): ${s.largest}`);
  lines.push(
    `Most-traded assets: ${s.topAssets.map((a) => `${a.label} (${a.count})`).join(", ")}`
  );
  if (extra) lines.push(`Additional verified context you MAY use: ${extra}`);
  return lines.join("\n");
}


/** SHA-256 of the fact block. Stored with a published summary. */
export function factHash(factBlock: string): string {
  return createHash("sha256").update(factBlock).digest("hex");
}

/**
 * Every number in a summary must appear in the fact block it was written
 * from. This is a rejection lint, not a proof: it cannot tell that a right
 * number was attached to the wrong subject. It does catch the common
 * failure, a figure the model introduced on its own.
 */
export function unwitnessedNumbers(summary: string, factBlock: string): string[] {
  const norm = (s: string) => s.replace(/,/g, "");
  const facts = norm(factBlock);
  const tokens = summary.match(/\$?\d[\d,]*(?:\.\d+)?[KMB]?%?/g) ?? [];
  const missing: string[] = [];
  for (const raw of tokens) {
    const t = norm(raw).replace(/%$/, "");
    if (!facts.includes(t)) missing.push(raw);
  }
  return missing;
}
