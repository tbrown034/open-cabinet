/**
 * The weekly health line, and the rule for when a repeating pipeline
 * error is worth another email.
 *
 * Both exist for the same reason. Open Cabinet's monitor died on Oct 3,
 * 2026 and nobody noticed for 21 days, while the same "[URGENT] Pipeline
 * Error" arrived 23 times and was read none of them. Emailing only on
 * bad news makes silence ambiguous: it reads the same whether everything
 * is fine or the whole thing is down.
 *
 * So one email has to arrive every week whatever happens, and a failure
 * that has already been reported stops repeating. Silence then means
 * something.
 *
 * Both functions here are pure. The cron route gathers the numbers; this
 * file decides and words them.
 */
import { describeMonth, monthKey, type SpendLedger } from "./spend-ledger";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a pipeline error stays quiet before it is worth saying again. */
export const ERROR_REPEAT_DAYS = 3;

export interface LastErrorEmail {
  /** The error text that email carried. */
  error: string;
  /** When it was sent, ISO. */
  at: string;
}

/**
 * The part of an error that says what kind of failure it is. Page
 * offsets, record counts and durations change on every run ("start=16893"
 * one day, "start=16902" two days later), and comparing the full text
 * made the same failure look new each time: Nov. 24 and Nov. 26, 2026
 * both emailed "because the error text changed."
 */
export function errorFingerprint(error: string): string {
  return error.replace(/\d+(\.\d+)?/g, "#");
}

/**
 * Whether a run's list of un-ingested filings is worth an email.
 *
 * The monitor compares OGE's index with the deployed data, so a filing
 * stays "new" until someone ingests and deploys it. From Nov. 22 to
 * Nov. 27, 2026 the same six, then eight, filings were announced twice a
 * day. A filing is news once: email only when this run found a filing the
 * last completed run had not. The Sunday line carries the standing count.
 */
export function hasUnannouncedFilings(current: string[], previous: string[] | null | undefined): boolean {
  if (current.length === 0) return false;
  if (!previous) return true;
  const seen = new Set(previous);
  return current.some((url) => !seen.has(url));
}

/**
 * Whether to email about a pipeline failure.
 *
 * The first failure always emails. After that, only a changed error text
 * or three days of the same one. A failure that is still the same
 * failure from an hour ago is not news; the weekly health line is what
 * covers the gap.
 */
export function shouldEmailPipelineError(
  error: string,
  last: LastErrorEmail | null,
  now: Date = new Date()
): { send: boolean; reason: string } {
  if (!last) return { send: true, reason: "first failure since the last successful report" };
  if (errorFingerprint(last.error) !== errorFingerprint(error)) return { send: true, reason: "the error text changed" };
  const elapsed = now.getTime() - new Date(last.at).getTime();
  if (!Number.isFinite(elapsed)) return { send: true, reason: "the last error email has no readable timestamp" };
  if (elapsed >= ERROR_REPEAT_DAYS * DAY_MS) {
    return { send: true, reason: `the same error has persisted for ${Math.floor(elapsed / DAY_MS)} days` };
  }
  return { send: false, reason: `the same error was already reported ${Math.floor(elapsed / (60 * 60 * 1000))} hours ago` };
}

/**
 * OGE's record count runs ahead of its rows in the early morning: the
 * index says 16,893 records and then serves an empty last page. From
 * Nov. 9 to Nov. 21, 2026 the 10:00 UTC run failed that way ten times,
 * the 14:00 UTC run succeeded every time, and each morning's failure
 * emailed as a "first failure" because a success sat between them.
 *
 * That one failure, with a retry still to come the same day, is held,
 * and only while the run before it finished: if yesterday's retry failed
 * or never ran, the retry cannot be trusted and this failure emails.
 * The run is still recorded as failed, the last slot of the day is never
 * held, and every other error is never held.
 */
export function holdForSameDayRetry(error: string, retryPending: boolean, previousRunCompleted: boolean): boolean {
  return (
    retryPending &&
    previousRunCompleted &&
    /returned an empty page before all records were fetched/.test(error)
  );
}

export interface HeldFiling {
  officialName: string;
  /** The filing's own date, when the queue recorded one. */
  filingDate: string | null;
  /** When the hold was opened, ISO. */
  createdAt: string;
  holding: string;
}

export interface PublishedEntry {
  date: string;
  officials: number;
  trades: number;
}

export interface HealthInput {
  now: Date;
  /** Cron runs started in the last seven days, and how many finished. */
  runsAttempted: number;
  runsSucceeded: number;
  /** Published /filings entries dated within the last seven days. */
  publishedThisWeek: PublishedEntry[];
  /** Every open hold, however old. */
  held: HeldFiling[];
  subscribers: { active: number; pending: number };
  spend: SpendLedger;
  /**
   * How many officials a built-but-unsent subscriber digest would cover,
   * or null when the check could not run. The cron used to nudge about
   * this twice a day for as long as the digest sat there; it is a
   * standing state, so it belongs in a weekly line instead.
   */
  digestWaiting?: number | null;
  /**
   * Filings OGE has posted that the site has not ingested, or null when
   * the check failed this run. A standing count: the daily email fires
   * only when the list grows.
   */
  filingsWaiting?: number | null;
}

/** Whole days between an ISO timestamp and now, floored at 0. */
export function ageInDays(since: string, now: Date): number {
  const then = new Date(since).getTime();
  if (!Number.isFinite(then)) return 0;
  return Math.max(0, Math.floor((now.getTime() - then) / DAY_MS));
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The Sunday email. It says what ran, what is waiting and what it cost,
 * and it arrives whether or not any of those numbers are interesting,
 * because its arrival is the signal.
 */
export function renderHealthLine(input: HealthInput): { headline: string; summary: string } {
  const { now, runsAttempted, runsSucceeded, publishedThisWeek, held, subscribers, spend, digestWaiting, filingsWaiting } = input;
  const failed = Math.max(0, runsAttempted - runsSucceeded);
  const trades = publishedThisWeek.reduce((n, e) => n + e.trades, 0);

  const headline =
    runsAttempted === 0
      ? "Weekly check: the monitor did not run this week"
      : failed > 0
      ? `Weekly check: ${runsSucceeded} of ${runsAttempted} monitor runs succeeded, ${plural(held.length, "filing")} held`
      : `Weekly check: monitor healthy, ${plural(held.length, "filing")} held`;

  const lines: string[] = [];

  lines.push(
    runsAttempted === 0
      ? "Monitor: no runs started in the last seven days. Nothing checked OGE. This is the line to act on."
      : `Monitor: ${runsAttempted} runs started in the last seven days, ${runsSucceeded} finished, ${failed} failed.`
  );

  lines.push(
    publishedThisWeek.length === 0
      ? "Published: nothing new went up this week."
      : `Published: ${plural(publishedThisWeek.length, "entry", "entries")} covering ${plural(trades, "new trade")}.\n${publishedThisWeek
          .map((e) => `  ${e.date}: ${plural(e.officials, "official")}, ${plural(e.trades, "trade")}`)
          .join("\n")}`
  );

  lines.push(
    held.length === 0
      ? "Held for a person: nothing waiting."
      : `Held for a person: ${plural(held.length, "filing")}. Oldest first.\n${[...held]
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map((h) => {
            const days = ageInDays(h.createdAt, now);
            const filed = h.filingDate ? `, filing dated ${h.filingDate}` : "";
            return `  ${h.officialName}${filed}: waiting ${plural(days, "day")}. ${h.holding}`;
          })
          .join("\n")}`
  );

  if (typeof filingsWaiting === "number" && filingsWaiting > 0) {
    lines.push(`Waiting to ingest: ${plural(filingsWaiting, "filing")} posted by OGE and not yet on the site.`);
  }

  lines.push(`Subscribers: ${subscribers.active} confirmed, ${subscribers.pending} pending confirmation.`);

  if (typeof digestWaiting === "number" && digestWaiting > 0) {
    lines.push(`Digest waiting: ${plural(digestWaiting, "official")} with new trades are built and unsent. Review and send at /admin.`);
  }
  // The month is the run's own, not the wall clock, so a line rendered
  // for a past run reports the month that run belonged to.
  const month = monthKey(now);
  lines.push(`Model spend in ${month}: ${describeMonth(spend, month)}. These are estimates from the price tables in the code, not invoices.`);

  return { headline, summary: lines.join("\n\n") };
}
