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

/** A check failure is emailed once per streak, on the third in a row:
 * OGE's index is often briefly broken and the next check usually works. */
export function shouldReportCheckFailure(streak) {
  return streak === 3;
}

/** The open pull request from an earlier run, if a person has not merged it. */
export function openAutoPr(prs) {
  return prs.find((pr) => pr.headRefName.startsWith("auto/ingest-") && !pr.isCrossRepository) ?? null;
}
