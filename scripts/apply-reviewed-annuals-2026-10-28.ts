/** Apply only Trevor's approved Oct. 28 annual-report review. No network or email. */
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { isAmountRange } from "../lib/amounts";
import { computeStats, buildDeterministic } from "../lib/summary-facts";
import { reconcileSummaryAfterIngest } from "../lib/summary-review";
import type { OfficialData, SourceFiling, Transaction } from "../lib/types";

interface Manifest {
  approvedBy: string;
  approvedAt: string;
  rows: Array<{ slug: string; transaction: Transaction }>;
  filings: Array<{ slug: string; pdfFile: string; pdfSha256: string; filing: SourceFiling }>;
  notes: Array<{ slug: string; sourceUrl: string; description: string; date: string; amount: string; note: string }>;
}
const read = <T,>(file: string): T => JSON.parse(readFileSync(file, "utf8"));
const manifest = read<Manifest>("data/review/annual-import-2026-10-28.json");
if (manifest.approvedBy !== "Trevor Brown" || !manifest.approvedAt || manifest.rows.length !== 47 || manifest.filings.length !== 8 || manifest.notes.length !== 2) {
  throw new Error("Expected the exact approved 47-row, eight-report, two-note review");
}
const sameRow = (a: Transaction, b: Transaction) =>
  ["description", "ticker", "type", "date", "amount", "lateFilingFlag", "sourceKind", "periodicStatus", "sourceUrl", "sourcePage", "sourceRow", "dateNote", "notes"]
    .every((key) => a[key as keyof Transaction] === b[key as keyof Transaction]);
const updates = new Map<string, { before: OfficialData; after: OfficialData; added: number }>();
for (const report of manifest.filings) {
  const bytes = readFileSync(path.join("data/pdfs", report.pdfFile));
  if (createHash("sha256").update(bytes).digest("hex") !== report.pdfSha256) throw new Error(`Source bytes changed: ${report.pdfFile}`);
  if (!updates.has(report.slug)) {
    const before = read<OfficialData>(`data/officials/${report.slug}.json`);
    updates.set(report.slug, { before, after: structuredClone(before), added: 0 });
  }
}
for (const { slug, transaction: tx } of manifest.rows) {
  if (!tx.sourceUrl || !tx.sourcePage || !tx.sourceRow || tx.lateFilingFlag !== null || !tx.amount || !isAmountRange(tx.amount) || !tx.date || !/^\d{4}-\d{2}-\d{2}$/.test(tx.date)) {
    throw new Error(`Invalid reviewed source row: ${slug} ${tx.description}`);
  }
  const update = updates.get(slug)!;
  const existing = update.after.transactions.filter((row) => row.sourceUrl === tx.sourceUrl && row.sourcePage === tx.sourcePage && row.sourceRow === tx.sourceRow);
  if (existing.length) {
    if (existing.length !== 1 || !sameRow(existing[0], tx)) throw new Error(`Existing source row differs: ${slug} ${tx.sourceRow}`);
    continue;
  }
  update.after.transactions.push(tx);
  update.added++;
}
for (const item of manifest.notes) {
  const rows = updates.get(item.slug)!.after.transactions.filter((row) => row.sourceUrl === item.sourceUrl && row.description === item.description && row.date === item.date && row.amount === item.amount);
  if (rows.length !== 1) throw new Error(`Expected exactly one original conflict row: ${item.description}`);
  if (!rows[0].notes?.includes(item.note)) rows[0].notes = [rows[0].notes, item.note].filter(Boolean).join(" ");
}
for (const report of manifest.filings) {
  const official = updates.get(report.slug)!.after;
  const existing = (official.sourceFilings ?? []).filter((f) => f.url === report.filing.url);
  if (existing.length > 1) throw new Error(`Duplicate report URL: ${report.pdfFile}`);
  official.sourceFilings = [...(official.sourceFilings ?? []).filter((f) => f.url !== report.filing.url), report.filing]
    .sort((a, b) => b.date.localeCompare(a.date));
}
// Validate all inputs and prepare every output before writing any official file.
for (const [slug, update] of updates) {
  update.after.transactions.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.description.localeCompare(b.description));
  const template = buildDeterministic(computeStats(update.after as Parameters<typeof computeStats>[0]));
  update.after = reconcileSummaryAfterIngest(update.after as unknown as Parameters<typeof reconcileSummaryAfterIngest>[0], template, { rowsAdded: update.added }) as unknown as OfficialData;
  if (update.after.transactions.length !== update.before.transactions.length + update.added) throw new Error(`Count changed unexpectedly: ${slug}`);
}
const apply = process.argv.includes("--apply");
for (const [slug, update] of updates) {
  console.log(`${slug}: +${update.added}, total ${update.after.transactions.length}`);
  if (apply) writeFileSync(`data/officials/${slug}.json`, JSON.stringify(update.after, null, 2) + "\n");
}
console.log(apply ? "Applied approved local review. No push, deployment or email." : "Dry run. Add --apply to write.");
