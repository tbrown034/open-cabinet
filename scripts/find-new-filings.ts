/**
 * Print, as JSON, the in-scope 278-Ts on OGE's index that the checked-out
 * data does not hold. Reads only: no download, no model call, no state.
 * scripts/same-day-ingest.mjs runs this to decide whether there is work.
 *
 *   tsx scripts/find-new-filings.ts <output.json>
 */
import { writeFile } from "fs/promises";
import { diffNewFilings, fetchOgeRecords, getTargetFilings, loadImportedFilingUrls } from "../lib/oge-filings";

async function main() {
  const out = process.argv[2];
  if (!out) throw new Error("usage: find-new-filings.ts <output.json>");
  const { records } = await fetchOgeRecords({});
  const targets = getTargetFilings(records);
  // The same guard as /api/cron: zero targets is a broken response, not news.
  if (targets.length === 0) throw new Error(`OGE returned ${records.length} records and no target 278-Ts`);
  const found = diffNewFilings(targets, await loadImportedFilingUrls());
  await writeFile(out, JSON.stringify(found.map(({ name, docDate, pdfUrl }) => ({ name, docDate, pdfUrl }))));
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
