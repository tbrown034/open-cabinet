import { selectDigestItems, type DigestItem } from "./digest";
import { periodicFilings, periodicRows } from "./source-lane";
import type { OfficialData } from "./types";

type LogEntry = { date: string; items: Pick<DigestItem, "filingUrls">[] };

/** A public entry describes the ingested PDFs. Sending a previous digest
 * (or leaving it unsent) must never change that entry. A later same-day
 * run can replace lastIngestedTrades, so retain that day's earlier URLs. */
export function selectFilingBatch(
  officials: OfficialData[],
  logs: LogEntry[],
  date: string,
  since: string,
  referenceDate: string,
) {
  const alreadyLogged = new Set<string>();
  const urls = new Set<string>();
  for (const log of logs) {
    const dest = log.date === date ? urls : alreadyLogged;
    for (const item of log.items) {
      for (const url of item.filingUrls) dest.add(url);
    }
  }
  for (const o of officials) {
    if (!o.lastIngestedDate || o.lastIngestedDate < since || o.lastIngestedDate > date) continue;
    const added = periodicRows(o.lastIngestedTrades ?? []);
    if (added.length !== (o.lastIngestedNewCount ?? 0)) {
      throw new Error(`${o.slug}: intake count differs from the recorded rows`);
    }
    const known = new Set(periodicFilings(o.sourceFilings ?? []).map((f) => f.url));
    for (const tx of added) {
      if (!tx.sourceUrl || !known.has(tx.sourceUrl)) {
        throw new Error(`${o.slug}: added transaction lacks a matching 278-T source`);
      }
      urls.add(tx.sourceUrl);
    }
  }
  for (const url of alreadyLogged) urls.delete(url);
  const batch = selectDigestItems(officials, {
    notifiedUrls: new Set(), onlyFilingUrls: urls, referenceDate,
  });
  const selected = new Set(batch.items.flatMap((item) => item.filingUrls));
  for (const url of urls) {
    if (!selected.has(url) || !officials.some((o) => periodicRows(o.transactions).some((tx) => tx.sourceUrl === url))) {
      throw new Error(`No periodic rows for filing ${url}`);
    }
  }
  return batch;
}
