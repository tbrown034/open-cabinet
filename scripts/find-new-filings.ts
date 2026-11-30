/**
 * Print, as JSON, the in-scope 278-Ts on OGE's index that the checked-out
 * data does not hold. Reads only: no download, no model call, no state.
 * scripts/same-day-ingest.mjs runs this to decide whether there is work.
 *
 *   tsx scripts/find-new-filings.ts <output.json>
 */
import { readFile, writeFile } from "fs/promises";
import { diffNewFilings, fetchOgeRecords, getTargetFilings, indexLooksIncomplete, loadImportedFilingUrls } from "../lib/oge-filings";

async function main() {
  const out = process.argv[2];
  if (!out) throw new Error("usage: find-new-filings.ts <output.json>");
  const { records, totalRecords } = await fetchOgeRecords({});
  if (records.length < totalRecords * 0.99) throw new Error(`OGE returned ${records.length} of ${totalRecords} records`);
  const targets = getTargetFilings(records);
  // The same guard as /api/cron: zero targets is a broken response, not news.
  if (targets.length === 0) throw new Error(`OGE returned ${records.length} records and no target 278-Ts`);
  // Same guard as /api/cron, against the last check on record: a list with
  // blanked fields reads as "nothing new".
  const last = JSON.parse(await readFile("data/meta/last-check.json", "utf-8")) as { knownFilingUrls?: unknown[] };
  if (indexLooksIncomplete(targets.length, last.knownFilingUrls?.length)) {
    throw new Error(`OGE's list looks incomplete: ${targets.length} tracked 278-Ts, fewer than the last check`);
  }
  const found = diffNewFilings(targets, await loadImportedFilingUrls());
  await writeFile(out, JSON.stringify(found.map(({ name, docDate, pdfUrl }) => ({ name, docDate, pdfUrl }))));
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
