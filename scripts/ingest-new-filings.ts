/**
 * Ingest new downloadable OGE 278-T filings into the static JSON dataset.
 *
 * This command discovers filings and coordinates the work in
 * lib/ingest-stages.ts. Published-data checks run through scripts/validate.ts;
 * .github/workflows/oge-pipeline.yml derives artifacts and opens a review PR.
 * See docs/maintenance.md before running a paid or data-writing command.
 *
 * A new official is bootstrapped from OGE metadata only when OGE supplies a
 * title and an agency; otherwise the official is held for a person.
 *
 * Usage: npx tsx scripts/ingest-new-filings.ts
 *        npx tsx scripts/ingest-new-filings.ts --from-file /tmp/new-filings.json
 *        pnpm ingest-filings --from-file plan.json --force-reparse --parse-only
 *
 * --force-reparse ignores every cache for the listed filings and pays for a
 * fresh parse. For an existing filing, pair it with --parse-only and an
 * approved cost; review corrections through scripts/reverify.ts.
 *
 * --parse-only runs find, fetch, read and check, records the cross-check
 * verdict and the cache, and stops before merge. Nothing in data/officials
 * changes. This is how a published filing is re-read to test the path; the
 * merge stage adds rows and is not a way to replace them (see
 * scripts/reverify.ts for that).
 *
 * --ceiling <usd> caps what this run may spend on model calls, the same
 * flag scripts/second-read.ts, scripts/grok-audit.ts and
 * scripts/reverify.ts take. The ingest ran at a hardcoded $25 until
 * Oct 25, 2026 and ignored the flag the documentation claimed it had.
 * The default is still $25 by hand, and $12 when OPEN_CABINET_AUTOPILOT
 * is "on", because a run nobody is watching should stop sooner and ask.
 * A month's running total is a separate brake; see lib/spend-ledger.ts.
 */
import { readFile, writeFile, readdir } from "fs/promises";
import { existsSync, writeFileSync } from "fs";
import path from "path";
import dotenv from "dotenv";
import {
  diffNewFilings,
  fetchOgeRecords,
  getTargetFilings,
  type TargetFiling,
  writeLastCheckState,
} from "../lib/oge-filings";
import { loadImportedFilingUrls } from "../lib/oge-filings";
import { buildDeterministic } from "../lib/summary-facts";
import { reconcileSummaryAfterIngest } from "../lib/summary-review";
import {
  checkFiling,
  FilingHeldError,
  fetchFiling,
  mergeRows,
  pdfFilenameFromUrl,
  SpendCeilingError,
  readFiling,
  sleep,
  stageOptions,
  type FilingForIngest,
  type OfficialFile,
  type ParsedTransaction,
  type SourceFiling,
} from "../lib/ingest-stages";
import { ParsedRowsInvalidError } from "../lib/validation/parsed-rows";
import { describeMonth, ingestCeilingUsd, MonthlyBudgetError, readSpendLedger } from "../lib/spend-ledger";

dotenv.config({ path: ".env.local" });

stageOptions.forceReparse = process.argv.includes("--force-reparse");
const PARSE_ONLY = process.argv.includes("--parse-only");
stageOptions.ceilingUsd = ingestCeilingUsd(process.argv.slice(2), process.env.OPEN_CABINET_AUTOPILOT);
/** Filings the publication gate held for a person this run. Reported at the end. */
const heldForAPerson: string[] = [];
/** Lines the person merging should see that stop nothing. */
const notices: string[] = [];
/** Filings not processed because something broke. `brake` is a spend limit:
 *  the job does not retry it, because a retry would spend past the limit. */
const failedFilings: Array<{ pdfUrl: string; reason: string; brake: boolean }> = [];
function noteFailure(filing: { pdfUrl: string }, err: unknown) {
  if (failedFilings.some((f) => f.pdfUrl === filing.pdfUrl)) return;
  const brake = err instanceof SpendCeilingError || err instanceof MonthlyBudgetError;
  failedFilings.push({ pdfUrl: filing.pdfUrl, reason: (err as Error).message.slice(0, 300), brake });
}
/** What happened, for weekly-run.sh and the same-day job. Its absence means
 *  the process died: exit code 0 alone is not proof that it finished. */
function writeOutcome(added: number) {
  if (!process.env.RESULT_DIR) return;
  writeFileSync(
    path.join(process.env.RESULT_DIR, "outcome.json"),
    JSON.stringify({ added, held: heldForAPerson, notices, failed: failedFilings }, null, 2)
  );
}

interface NewFilingsLoadResult {
  filingsBySlug: Record<string, FilingForIngest[]>;
  targetFilings?: TargetFiling[];
}

/** OGE names are "Last, First M". The site's slugs are last-first
 *  ("warsh-kevin", "kratsios-michael-j"); 36 of 39 officials follow that
 *  order, so a bootstrapped official does too (Sep 11: "ueland-eric-m"). */
function slugFromOgeName(name: string): string {
  const parts = name.split(",").map((part) => part.trim()).filter(Boolean);
  return parts
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

async function loadOfficialSlugMap(): Promise<Map<string, string>> {
  const officialsDir = path.resolve("data/officials");
  const files = await readdir(officialsDir);
  const map = new Map<string, string>();

  for (const file of files.filter((f) => f.endsWith(".json"))) {
    const official: Pick<OfficialFile, "name" | "slug"> = JSON.parse(
      await readFile(path.join(officialsDir, file), "utf-8")
    );
    map.set(official.name, official.slug);
  }

  return map;
}

/** FIND. Ask the OGE API for filings and diff their PDF URLs against the
 *  ones already tracked in data/officials. Stops on: API failure. With
 *  --from-file, the list comes from a plan instead of the API. */
async function findNewFilings(): Promise<NewFilingsLoadResult> {
  const args = process.argv.slice(2);
  const fromFileIndex = args.indexOf("--from-file");

  if (fromFileIndex >= 0) {
    const filePath = args[fromFileIndex + 1];
    if (!filePath) {
      throw new Error("--from-file requires a path");
    }
    const fromFile = JSON.parse(await readFile(filePath, "utf-8")) as Record<
      string,
      Array<[string, string]>
    >;
    const filingsBySlug: Record<string, FilingForIngest[]> = {};
    for (const [slug, filings] of Object.entries(fromFile)) {
      filingsBySlug[slug] = filings.map(([docDate, pdfUrl]) => ({
        name: slug,
        docDate,
        pdfUrl,
      }));
    }
    return { filingsBySlug };
  }

  const { records } = await fetchOgeRecords({
    log: (message) => console.log(`  ${message}`),
  });
  const targetFilings = getTargetFilings(records);
  const knownUrls = await loadImportedFilingUrls();
  // --only: the same-day job passes the filings it decided to run, so one a
  // person is holding, or whose pull request was closed, is not read again
  // because something else posted.
  const onlyIndex = args.indexOf("--only");
  const only = onlyIndex >= 0
    ? new Set((JSON.parse(await readFile(args[onlyIndex + 1], "utf-8")) as Array<{ pdfUrl: string }>).map((f) => f.pdfUrl))
    : null;
  const newFilings = diffNewFilings(targetFilings, knownUrls).filter((f) => !only || only.has(f.pdfUrl));
  const slugMap = await loadOfficialSlugMap();

  const grouped: Record<string, FilingForIngest[]> = {};
  for (const filing of newFilings) {
    const slug = slugMap.get(filing.name) ?? slugFromOgeName(filing.name);
    grouped[slug] ||= [];
    grouped[slug].push(filing);
  }

  return { filingsBySlug: grouped, targetFilings };
}

// OGE's raw Executive Schedule levels mapped to the site's editorial
// groupings (lib/types.ts GovernmentLevel). Level I is cabinet rank;
// Level II covers deputy-secretary and administrator posts.
function normalizeLevel(raw: string | undefined): string {
  if (!raw) return "Unknown";
  const cleaned = raw.trim();
  if (cleaned === "Level I") return "Cabinet";
  if (cleaned === "Level II") return "Sub-Cabinet";
  return cleaned;
}

/**
 * Check stage, recorded. Every verdict, including "scan", lands in
 * data/meta/crosscheck-log.json so the methodology page can state what the
 * deterministic lane actually compared.
 */
async function writeOfficial(
  slug: string,
  filePath: string,
  official: OfficialFile,
  addedTxs: ParsedTransaction[],
  newSourceEntries: SourceFiling[]
): Promise<{ added: number; total: number }> {
  const existingSourceUrls = new Set((official.sourceFilings || []).map((f) => f.url));
  const uniqueNewSourceEntries = newSourceEntries.filter((f) => {
    if (existingSourceUrls.has(f.url)) return false;
    existingSourceUrls.add(f.url);
    return true;
  });

  if (addedTxs.length === 0 && uniqueNewSourceEntries.length === 0) {
    console.log(`  [${slug}] nothing to add`);
    return { added: 0, total: official.transactions.length };
  }

  const byDateDesc = (a: ParsedTransaction, b: ParsedTransaction) => {
    const d = (b.date || "").localeCompare(a.date || "");
    if (d !== 0) return d;
    return (a.description || "").localeCompare(b.description || "");
  };
  const merged = [...addedTxs, ...official.transactions].sort(byDateDesc);
  const sourceFilings = [...uniqueNewSourceEntries, ...(official.sourceFilings || [])].sort((a, b) =>
    b.date.localeCompare(a.date)
  );
  const updated: OfficialFile = {
    ...official,
    transactions: merged,
    sourceFilings,
    mostRecentFilingDate: sourceFilings[0]?.date || official.mostRecentFilingDate,
    lastIngestedDate: new Date().toISOString().slice(0, 10),
    lastIngestedNewCount: addedTxs.length,
    // The actual added rows (date-desc), so the digest can preview the new
    // trades exactly instead of proxying by newest transaction date — the
    // proxy breaks on late filings that disclose old-dated trades.
    lastIngestedTrades: [...addedTxs].sort(byDateDesc),
  };

  // A template summary (or a missing one) is rewritten from the merged
  // rows. Prose is never overwritten; prose whose facts just changed is
  // marked stale.
  const reconciled = reconcileSummaryAfterIngest(
    updated as Parameters<typeof reconcileSummaryAfterIngest>[0],
    buildDeterministic(updated as Parameters<typeof buildDeterministic>[0]),
    { rowsAdded: addedTxs.length }
  ) as OfficialFile;
  if (reconciled.summaryStaleSince && !official.summaryStaleSince) {
    console.warn(
      `  [${slug}] summary is now STALE (facts changed): run refresh-summaries.ts --deterministic ${slug}`
    );
  }

  await writeFile(filePath, JSON.stringify(reconciled, null, 2) + "\n");
  console.log(
    `  [${slug}] +${addedTxs.length} txns (total ${merged.length}), +${uniqueNewSourceEntries.length} sourceFilings`
  );
  return { added: addedTxs.length, total: merged.length };
}

async function ingestForOfficial(
  slug: string,
  newPdfs: FilingForIngest[]
): Promise<{ added: number; total: number } | null> {
  const filePath = path.resolve(`data/officials/${slug}.json`);
  const existingOfficial = existsSync(filePath);
  const firstFiling = newPdfs[0];
  if (!existingOfficial && (!firstFiling.title || !firstFiling.agency)) {
    // A new official with no title or agency from OGE would publish a page
    // that says "Unknown". Held for a person to add the metadata first.
    console.warn(`  [${slug}] new official with no title or agency from OGE; held for a person, nothing ingested`);
    heldForAPerson.push(`${slug}: new official, OGE metadata lacks title or agency; add data/officials/${slug}.json by hand`);
    return null;
  }
  const official: OfficialFile = existingOfficial
    ? JSON.parse(await readFile(filePath, "utf-8"))
    : {
        name: firstFiling.name,
        slug,
        title: firstFiling.title,
        agency: firstFiling.agency,
        // OGE reports Executive Schedule strings; the site's GovernmentLevel
        // type uses editorial groupings, and the /all filter tabs match on
        // them exactly — raw "Level I"/"Level II" values silently drop the
        // official from every tab.
        level: normalizeLevel(firstFiling.level),
        filingType: "278-T Periodic Transaction Report",
        mostRecentFilingDate: firstFiling.docDate.slice(0, 10),
        transactions: [],
        sourceFilings: [],
      };
  if (!existingOfficial) {
    console.log(`  [${slug}] bootstrapping new official from OGE metadata`);
  }

  const perFilingParses: ParsedTransaction[][] = [];
  const newSourceEntries: SourceFiling[] = [];
  /** Filings that passed the gate, in step with perFilingParses. A held
   * filing is in neither, so mergeRows stamps rows with the right URL. */
  const mergedFilings: typeof newPdfs = [];
  const heldFilings = heldForAPerson;
  for (const filing of newPdfs) {
    let pdfPath = "";
    let sha256 = "";
    let rows;
    try {
      ({ pdfPath, sha256 } = await fetchFiling(slug, filing));
      rows = await readFiling(pdfPath, sha256, filing.pdfUrl);
    } catch (err) {
      // A read the validator rejects (Nov. 27, 2026: Burgum's second
      // 08.31.2026 report prints no amount on row 19) used to throw here
      // and take the official's other new filings down with it. It is one
      // filing's problem: hold that filing for a person and go on. It is
      // not merged or recorded as a source, so the next run reads it again.
      const reason = (err as Error).message.replace(/\s+/g, " ").slice(0, 300);
      if (err instanceof FilingHeldError) {
        console.warn(`  [${slug}] ${reason}`);
        heldFilings.push(`${slug}: ${err.pdfFile} (${err.reason})`);
        continue;
      }
      // Only a read the validator rejected is a person's problem. An outage,
      // a spend brake or a bad download is a failure, reported as one.
      if (!(err instanceof ParsedRowsInvalidError)) {
        console.error(`  [${slug}] FAILED: ${pdfFilenameFromUrl(filing.pdfUrl)}: ${reason}`);
        noteFailure(filing, err);
        continue;
      }
      console.warn(`  [${slug}] read rejected, held for a person: ${reason}`);
      heldFilings.push(`${slug}: ${path.basename(pdfPath)} (read rejected: ${reason})`);
      continue;
    }
    let gate;
    try {
      gate = await checkFiling(slug, official.name, filing, pdfPath, sha256, rows);
    } catch (err) {
      if (err instanceof FilingHeldError) {
        // Held for a person. The review item and email are already out.
        // The filing stays out of the merge; the rest of the run goes on.
        console.warn(`  [${slug}] ${err.message}`);
        heldFilings.push(`${slug}: ${err.pdfFile} (${err.reason})`);
        continue;
      }
      console.error(`  [${slug}] FAILED: ${path.basename(pdfPath)}: ${(err as Error).message}`);
      noteFailure(filing, err);
      continue;
    }
    console.log(`  [${slug}] publication gate: ${gate.verdict}${gate.verdict === "two_lane" ? ` (${gate.lane})` : gate.verdict === "person_decided" ? ` (${gate.reviewId})` : ""}`);
    if (PARSE_ONLY) {
      console.log(`  [${slug}] --parse-only: ${rows.length} rows read and checked; not merged`);
      continue;
    }
    perFilingParses.push(rows);
    mergedFilings.push(filing);
    newSourceEntries.push({
      date: filing.docDate.slice(0, 10),
      url: filing.pdfUrl,
      // Label from the filename (e.g. "Trump-05.08.2026-278T(2)")
      label: path.basename(pdfPath).replace(/\.pdf$/i, "").replace(/[_]+/g, " "),
    });
    await sleep(2000); // rate limit
  }

  if (PARSE_ONLY) return { added: 0, total: official.transactions.length };
  if (mergedFilings.length === 0) return { added: 0, total: official.transactions.length };
  const addedTxs = mergeRows(official, perFilingParses, mergedFilings);
  const read = perFilingParses.flat().length;
  if (read > addedTxs.length) {
    // Usually a restatement. It can also be a real trade identical to one
    // in another report, so the person merging is told.
    const line = `${slug}: ${read - addedTxs.length} of ${read} rows read were already on the site and were not added again`;
    console.log(`  [notice] ${line}`);
    notices.push(line);
  }
  return writeOfficial(slug, filePath, official, addedTxs, newSourceEntries);
}

/** VALIDATE. Run scripts/validate.ts over the whole dataset after the
 *  merges. Exit 1 is fatal and stops here. Exit 2 is review-required and,
 *  until a staging area exists, also stops here: nothing reaches the
 *  publish stage with an open review item. Enforced. */
function validateDataset(): void {
  const { spawnSync } = require("node:child_process") as typeof import("node:child_process");
  console.log("\n=== Validate ===");
  const run = spawnSync("npx", ["tsx", "scripts/validate.ts"], { stdio: "inherit" });
  if (run.status === 1) throw new Error("validation failed (fatal); nothing will be published");
  if (run.status === 2) {
    throw new Error(
      "validation found review-required items; resolve them (a person decides) before publishing"
    );
  }
  if (run.status !== 0) throw new Error(`validate.ts exited ${run.status}`);
}

/** PUBLISH, handed off. This script cannot publish: it records which
 *  filings were imported or held in data/meta/last-check.json and stops. The
 *  workflow rebuilds the index and exports and opens a pull request; a
 *  person merges it. The merge is the publication decision. */
async function handOffForPublish(
  targetFilings: TargetFiling[] | undefined,
  newFilings: Record<string, FilingForIngest[]>
): Promise<void> {
  if (!targetFilings) return;
  const importedUrls = await loadImportedFilingUrls();
  const pendingUrls = new Set(diffNewFilings(targetFilings, importedUrls).map((filing) => filing.pdfUrl));
  await writeLastCheckState({
    filings: targetFilings,
    newFilings: targetFilings
      .filter((filing) =>
        Object.values(newFilings).some((group) =>
          group.some((newFiling) => newFiling.pdfUrl === filing.pdfUrl)
        )
      )
      .map((filing) => ({
        ...filing,
        status: pendingUrls.has(filing.pdfUrl) ? "held" : "imported",
      })),
  });
  console.log("\nUpdated data/meta/last-check.json. Publication is the pull request a person merges.");
}

async function main() {
  console.log("\n=== Ingest New Filings ===\n");
  console.log(`Run ceiling $${stageOptions.ceilingUsd}${process.env.OPEN_CABINET_AUTOPILOT === "on" ? " (autopilot)" : ""}; month to date ${describeMonth(readSpendLedger())}\n`);

  const { filingsBySlug, targetFilings } = await findNewFilings();
  const newFilings = filingsBySlug;
  const slugs = Object.keys(newFilings);
  if (slugs.length === 0) {
    console.log("No new filings found.");
    writeOutcome(0);
    return;
  }

  const results: Record<string, { added: number; total: number } | null> = {};
  for (const [slug, pdfs] of Object.entries(newFilings)) {
    console.log(`\n→ ${slug} (${pdfs.length} new PDF${pdfs.length > 1 ? "s" : ""})`);
    try {
      results[slug] = await ingestForOfficial(slug, pdfs);
    } catch (err: any) {
      console.error(`  [${slug}] FAILED: ${err.message}`);
      for (const filing of pdfs) noteFailure(filing, err);
      results[slug] = null;
    }
  }

  console.log("\n=== Summary ===");
  let failures = failedFilings.length;
  writeOutcome(Object.values(results).reduce((n, r) => n + (r?.added ?? 0), 0));
  for (const [slug, r] of Object.entries(results)) {
    if (!r) {
      console.log(`  ${slug}: SKIPPED or FAILED`);
      failures += 1;
      // A new official OGE gave no title for is held, not retried.
    } else {
      console.log(`  ${slug}: +${r.added} txns (total ${r.total})`);
    }
  }

  if (failures > 0) {
    throw new Error(`${failures} official ingest(s) failed`);
  }

  if (PARSE_ONLY) {
    console.log("\n--parse-only: skipped validate and publish; no data file changed.");
    return;
  }
  validateDataset();
  if (heldForAPerson.length) {
    console.log(`\nHeld for a person (${heldForAPerson.length}), not merged:`);
    for (const h of heldForAPerson) console.log(`  ${h}`);
  }
  await handOffForPublish(targetFilings, newFilings);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
