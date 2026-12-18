/**
 * Prepare a local entry from the exact PDFs in the intake. No database,
 * subscribers, delivery ledger or mail credentials are involved.
 *
 *   DIGEST_SINCE=2026-12-18 pnpm tsx scripts/publish-filing-log.ts
 *   DIGEST_SINCE=2026-12-18 pnpm tsx scripts/publish-filing-log.ts --write
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getAllOfficials, getOfficialsIndex } from "@/lib/data";
import { digestIdempotencyKey } from "@/lib/digest";
import { getDigestLede } from "@/lib/digest-lede";
import { selectFilingBatch } from "@/lib/filing-batch";
import { FILING_LOG_DIR, getPublicUpdates } from "@/lib/updates";

async function main() {
  const write = process.argv.includes("--write");
  const [officials, index, logs] = await Promise.all([getAllOfficials(), getOfficialsIndex(), getPublicUpdates(true)]);
  const date = process.env.LOG_DATE || process.env.DIGEST_SINCE || (write ? "" : index.lastUpdated);
  const since = process.env.DIGEST_SINCE || date;
  if (![date, since].every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) || since > date) {
    throw new Error("Set DIGEST_SINCE or LOG_DATE to the YYYY-MM-DD this entry covers.");
  }
  const batch = selectFilingBatch(officials, logs, date, since, index.lastUpdated);
  if (!batch.items.length) {
    console.log("No new periodic filings for this entry.");
    return;
  }

  const key = digestIdempotencyKey(batch.filingUrls);
  const previous = logs.find((log) => log.date === date);
  const previousUrls = previous?.items.flatMap((item) => item.filingUrls) ?? [];
  if (previous?.lede && digestIdempotencyKey(previousUrls) !== key) {
    throw new Error("The existing introduction covers different filings. Review it before replacing this entry.");
  }
  const lede = previous?.lede ?? (await getDigestLede(key)) ?? undefined;
  const entry = { date, lede, items: batch.items, alsoNew: batch.alsoNew, trackedOfficialCount: batch.trackedOfficialCount };
  const trades = batch.items.reduce((s, item) => s + item.newCount, 0);
  console.log(`${date} · ${batch.items.length} officials · ${batch.filingUrls.length} filings · ${trades} trades`);
  for (const item of batch.items) console.log(`${item.slug} ${item.newCount}`);
  if (!write) return;
  mkdirSync(FILING_LOG_DIR, { recursive: true });
  const file = path.join(FILING_LOG_DIR, `${date}.json`);
  writeFileSync(file, JSON.stringify(entry, null, 2) + "\n");
  console.log(`Wrote local entry ${file}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
