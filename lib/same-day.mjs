/** Decisions for scripts/same-day-ingest.mjs, kept pure so they are tested. */

/** Tries before a filing is left for a person. */
export const MAX_ATTEMPTS = 2;

/**
 * Which filings are worth a (paid) run. One that was already processed is
 * not: it is either in an open pull request, held for a ruling, or in a
 * pull request a person closed on purpose. Only a run that broke is retried.
 */
export function filingsToRun(found, attempts) {
  return found.filter(({ pdfUrl }) => {
    const past = attempts[pdfUrl];
    return !past || (!past.done && past.tries < MAX_ATTEMPTS);
  });
}

/** Attempts after a run, recorded before it starts with done=false. */
export function recordAttempts(attempts, filings, done, countTry) {
  const next = { ...attempts };
  for (const { pdfUrl } of filings) {
    const tries = (next[pdfUrl]?.tries ?? 0) + (countTry ? 1 : 0);
    next[pdfUrl] = { tries, done };
  }
  return next;
}

/** A check failure is emailed on the third in a row (OGE's index is often
 * briefly broken), then weekly while it lasts. October's outage ran 21 days. */
export function shouldReportCheckFailure(streak) {
  return streak >= 3 && (streak - 3) % 14 === 0;
}

/**
 * Attempts after a run, from what the ingest says happened to each filing.
 * Merged or held is done. Broken is tried again. Stopped by a spend limit is
 * done, because trying again would spend past the limit: a person is emailed.
 * No outcome means the run died, and everything stays to be tried again.
 */
export function attemptsAfterRun(attempts, filings, outcome) {
  if (!outcome) return attempts;
  const broken = new Set(outcome.failed.filter((f) => !f.brake).map((f) => f.pdfUrl));
  return recordAttempts(attempts, filings.filter((f) => !broken.has(f.pdfUrl)), true, false);
}

/** The larger of two ledgers, month by month and provider by provider. A run
 * that dies, or a pull request that is closed, must not erase what it spent. */
export function largerLedger(a, b) {
  const months = {};
  for (const month of new Set([...Object.keys(a.months), ...Object.keys(b.months)])) {
    months[month] = {};
    for (const p of new Set([...Object.keys(a.months[month] ?? {}), ...Object.keys(b.months[month] ?? {})])) {
      months[month][p] = Math.max(a.months[month]?.[p] ?? 0, b.months[month]?.[p] ?? 0);
    }
  }
  return { version: 1, months };
}

/** The open pull request from an earlier run, if a person has not merged it. */
export function openAutoPr(prs) {
  return prs.find((pr) => pr.headRefName.startsWith("auto/ingest-") && !pr.isCrossRepository) ?? null;
}
