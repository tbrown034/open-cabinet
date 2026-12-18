import { readFile, readdir, writeFile } from "fs/promises";
import path from "path";
import { BASELINE_KEYS, checkDataBaseline, type DataBaseline } from "../lib/data-baseline";

interface ParsedTransactionsFile {
  count: number;
  transactions: unknown[];
}

interface OfficialData {
  slug: string;
  sourceFilings?: Array<{ url: string }>;
  transactions: Array<{
    description: string;
    historical?: boolean;
    verificationScore?: number | null;
    sourceUrl?: string;
    sourceKind?: string;
    type: string;
    date: string;
    amount: string;
    lateFilingFlag: boolean | null;
    sourcePage?: number;
    sourceRow?: number;
    dateNote?: string;
    notes?: string;
  }>;
}

async function readJson<T>(relativePath: string): Promise<T> {
  const raw = await readFile(path.join(process.cwd(), relativePath), "utf-8");
  return JSON.parse(raw) as T;
}

function assertEqual(actual: number, expected: number, label: string): void {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected.toLocaleString()}, got ${actual.toLocaleString()}`);
  }
  console.log(`PASS ${label}: ${actual.toLocaleString()}`);
}

// Only --rebaseline may advance the reviewed totals. Check the entire
// dataset first so a failing anchor cannot leave a new baseline behind.
const BASELINE_PATH = "data/meta/regression-baseline.json";
const REBASELINE = process.argv.includes("--rebaseline");

async function main() {
  const previous = await readJson<DataBaseline>(BASELINE_PATH);
  const trump = await readJson<OfficialData>("data/officials/trump-donald-j.json");
  const may8Part2 = await readJson<ParsedTransactionsFile>(
    "data/pdfs/Trump, Donald J.-05.08.2026-278T(2).text-parsed.json"
  );
  const fullDataset = await readJson<{
    officialCount: number;
    transactionCount: number;
    historicalCount: number;
    officials: OfficialData[];
  }>("public/data/full-dataset.json");

  const index = await readJson<{ officials: { slug: string }[] }>("data/meta/officials-index.json");
  const files = (await readdir("data/officials")).filter((f) => f.endsWith(".json"));
  const officials = fullDataset.officials;
  const current: DataBaseline = {
    officialCount: fullDataset.officialCount,
    officialSlugs: officials.map((o) => o.slug).sort(),
    trumpTotal: trump.transactions.length,
    trump278T: trump.transactions.filter((tx) => tx.sourceKind === undefined).length,
    counted: fullDataset.transactionCount,
    preserved: officials.reduce((n, o) => n + o.transactions.length, 0),
    rows278T: officials.reduce((n, o) => n + o.transactions.filter((tx) => tx.sourceKind === undefined).length, 0),
  };
  checkDataBaseline(previous, current, index.officials.map((o) => o.slug), files.map((f) => f.slice(0, -5)), REBASELINE);
  const pinned = REBASELINE ? current : previous;
  const counted = officials.reduce((n, o) =>
    n + o.transactions.filter((tx) => !tx.historical && tx.verificationScore !== 0).length, 0);
  assertEqual(counted, current.counted, "Headline count matches retained and verified rows");

  assertEqual(may8Part2.count, 3642, "Trump May 8, 2026 part-two parsed count");
  assertEqual(
    may8Part2.transactions.length,
    3642,
    "Trump May 8, 2026 part-two transaction rows"
  );
  // Sep 12, 2026, annual-report lane: Trump's 2026 annual 278e Part 7 adds
  // 21,115 rows (21,285 read, minus the 170 matched one-to-one to a posted
  // 278-T): 10,096 -> 31,211. His 278-T rows are unchanged.
  // Oct 28: Sept 17 filing adds 517 August transactions. IBM printed row
  // 64 is corrected to Aug 3 by Trevor's source-image ruling, retained
  // separately from the original model cache.
  assertEqual(trump.transactions.length, pinned.trumpTotal, "Trump aggregate profile transaction count");
  assertEqual(
    trump.transactions.filter((tx) => (tx as { sourceKind?: string }).sourceKind === undefined).length,
    pinned.trump278T,
    "Trump 278-T transaction count"
  );
  // Aug 22, 2026 ingest: Trump 08.12.2026 filing (+1,051, rows 1-1051 visually
  // reconciled against printed row numbers), Kupor 07.15 + 07.20 (+5)
  assertEqual(fullDataset.officialCount, pinned.officialCount, "Full dataset official count");
  // Sep 6, 2026: re-read applied (Trump 10,096 -> 8,944), Landau/Bisignano and others +10,
  // Chavez-DeRemer name-wrap -1, Dixon duplicate -1, four superseded rows of the
  // Aug 12, 2025 amendment removed (Trump 8,944 -> 10,096): 11,509.
  // Sep 8: three MacGregor rows remain in the export as history; no rows removed.
  // Sep 11: Warsh 08.06 (+5), Ueland 08.06 (+37, new official), McMaster 06.11(1) (+4): 11,555.
  // Sep 12: annual-report lane, +21,248 rows read from 19 annual and
  // termination reports (Trump 21,115; Ueland 56; Bisignano 37; Miran 12;
  // Sonderling 8; Turner 7; McMahon 6; Dixon 4; Bedford 2; Duffy 1): 33,964.
  // Oct 28: Kupor three filings + Kratsios one add 17; Trump adds 517.
  // Approved annual review: 46 clear additions and the printed-year AVUV row.
  assertEqual(fullDataset.transactionCount, pinned.counted, "Full dataset counted transaction count");
  assertEqual(fullDataset.historicalCount, 3, "Full dataset historical transaction count");
  assertEqual(fullDataset.officials.reduce((n, o) => n + o.transactions.length, 0), pinned.preserved, "Full dataset preserved rows");
  assertEqual(
    fullDataset.officials.reduce(
      (n, o) => n + o.transactions.filter((tx) => (tx as { sourceKind?: string }).sourceKind === undefined).length,
      0
    ),
    // Sep 13: Molinaro's three termination-report rows, parsed by the
    // 278-T pipeline in April, are termination-278e rows now: 11,555 -> 12,713.
    pinned.rows278T,
    "Full dataset 278-T rows"
  );

  const exportedTrump = fullDataset.officials.find((official) => official.slug === "trump-donald-j");
  if (!exportedTrump) {
    throw new Error("Full dataset is missing trump-donald-j");
  }
  assertEqual(
    exportedTrump.transactions.length,
    pinned.trumpTotal,
    "Full dataset Trump aggregate transaction count"
  );

  const august = trump.transactions.filter((tx) =>
    tx.sourceUrl?.endsWith("/Donald-J-Trump.09.17.2026-278T.pdf")
  );
  assertEqual(august.length, 517, "Trump Sept 17 filing rows");
  // Source-image anchors: page 3 row 64; page 13 rows 371, 383, 386.
  // The two Chevron purchases have very different ranges; do not conflate them.
  for (const expected of [
    { description: "IBM CORP", date: "2026-08-03", amount: "$100,001-$250,000", lateFilingFlag: true },
    { description: "CHEVRON CORP", date: "2026-08-26", amount: "$15,001-$50,000", lateFilingFlag: false },
    { description: "CHEVRON CORP", date: "2026-08-21", amount: "$1,000,001-$5,000,000", lateFilingFlag: false },
    { description: "CONOCOPHILLIPS", date: "2026-08-21", amount: "$1,000,001-$5,000,000", lateFilingFlag: false },
  ]) {
    assertEqual(august.filter((tx) => tx.type === "Purchase" &&
      tx.description === expected.description && tx.date === expected.date &&
      tx.amount === expected.amount && tx.lateFilingFlag === expected.lateFilingFlag
    ).length, 1, `Source-image anchor ${expected.description} ${expected.date}`);
  }
  assertEqual(august.filter((tx) => tx.date < "2026-08-03" || tx.date > "2026-08-31").length,
    0, "Trump Sept 17 filing dates outside August 3–31");

  const approved = await readJson<{
    rows: Array<{ slug: string; transaction: OfficialData["transactions"][number] }>;
    filings: Array<{ slug: string; filing: { url: string } }>;
    notes: Array<{ slug: string; sourceUrl: string; description: string; date: string; amount: string; note: string }>;
  }>("data/review/annual-import-2026-10-28.json");
  for (const { slug, transaction: expected } of approved.rows) {
    const official = fullDataset.officials.find((o) => o.slug === slug)!;
    const rows = official.transactions.filter((tx) => tx.sourceUrl === expected.sourceUrl && tx.sourcePage === expected.sourcePage && tx.sourceRow === expected.sourceRow);
    if (rows.length !== 1 || rows[0].description !== expected.description || rows[0].date !== expected.date || rows[0].amount !== expected.amount || rows[0].type !== expected.type || rows[0].lateFilingFlag !== null || rows[0].sourceKind !== expected.sourceKind || rows[0].dateNote !== expected.dateNote) {
      throw new Error(`Approved annual source row missing, duplicated or changed: ${slug} row ${expected.sourceRow}`);
    }
  }
  assertEqual(approved.rows.length, 47, "Approved annual rows preserved, including printed-year note");
  for (const { slug, filing } of approved.filings) {
    const official = await readJson<OfficialData>(`data/officials/${slug}.json`);
    assertEqual((official.sourceFilings ?? []).filter((f) => f.url === filing.url).length, 1, `Reviewed report source ${slug}`);
  }
  for (const expected of approved.notes) {
    const official = fullDataset.officials.find((o) => o.slug === expected.slug)!;
    const rows = official.transactions.filter((tx) => tx.sourceUrl === expected.sourceUrl && tx.description === expected.description && tx.date === expected.date);
    if (rows.length !== 1 || rows[0].amount !== expected.amount || !rows[0].notes?.includes(expected.note)) {
      throw new Error(`Original conflicting source range or note changed: ${expected.description}`);
    }
    console.log(`PASS Original source range retained with conflict note: ${expected.description}`);
  }
  if (REBASELINE) {
    for (const key of BASELINE_KEYS) console.log(`${key}: ${previous[key]} -> ${current[key]}`);
    await writeFile(path.join(process.cwd(), BASELINE_PATH), JSON.stringify(current, null, 2) + "\n");
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
