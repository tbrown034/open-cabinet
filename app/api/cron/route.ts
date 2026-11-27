/**
 * Vercel Cron endpoint — daily OGE filing monitor.
 *
 * Vercel Pro: 300s (5 min) function timeout.
 * Typical run: fetch OGE API, diff PDF URLs, record and email the result.
 *
 * Protected by CRON_SECRET to prevent unauthorized triggers.
 * Vercel Cron sends this automatically in the Authorization header.
 *
 * Config in vercel.json: two slots, 10:00 and 14:00 UTC.
 *
 * What it emails, after Oct 25, 2026:
 *  - New filings found, or a tracked report no longer listed by OGE. Both
 *    are things a person acts on, because ingestion is started by hand.
 *  - A pipeline failure, on the first one and then only when the error
 *    text changes or three days pass (lib/health-line.ts). The same
 *    "[URGENT] Pipeline Error" arrived 23 times between Oct 3 and Oct 24
 *    and was read none of them.
 *  - On Sunday, at the last slot, the weekly health line. It arrives
 *    whether or not the news is interesting, so that silence from this
 *    route means something. The monitor was dead for 21 days in October
 *    and nothing said so.
 *
 * What it no longer emails: a daily nudge that a subscriber digest is
 * waiting. digestNote is non-empty for as long as an unsent digest sits
 * there, so it fired twice a day forever. The note still rides along when
 * an email is going out anyway; it never triggers one.
 */
import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/lib/db";
import { notify } from "@/lib/notify";
import {
  describeFetchError,
  diffNewFilings,
  fetchOgeRecords,
  indexLooksIncomplete,
  retrySlotPending,
  getTargetFilings,
  loadDiscoveredFilingUrls,
  loadKnownFilingsFromData,
  getAllIndexedFilings,
  reconcileKnownFilings,
} from "@/lib/oge-filings";
import { readSourceAvailability, sourceKey } from "@/lib/source-availability";
import { listOpenReviews } from "@/lib/review-queue";
import { readSpendLedger } from "@/lib/spend-ledger";
import {
  renderHealthLine,
  holdForSameDayRetry,
  hasUnannouncedFilings,
  shouldEmailPipelineError,
  type HealthInput,
  type LastErrorEmail,
} from "@/lib/health-line";

export const maxDuration = 300; // 5 minutes (Vercel Pro)

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The last pipeline-error email this route sent, read back out of the
 * pipelineRuns rows it already writes. No new table: the errors column is
 * JSON, and a run that emailed stamps `emailedAt` into its own entry.
 */
async function lastPipelineErrorEmail(
  db: ReturnType<typeof getDb>,
  excludeRunId: number
): Promise<LastErrorEmail | null> {
  const { and, desc, eq, ne } = await import("drizzle-orm");
  const { pipelineRuns } = await import("@/lib/schema");
  const rows = await db
    .select({ errors: pipelineRuns.errors })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.trigger, "cron"), eq(pipelineRuns.status, "failed"), ne(pipelineRuns.id, excludeRunId)))
    .orderBy(desc(pipelineRuns.id))
    .limit(30);
  for (const row of rows) {
    const entry = (row.errors as Array<{ error?: string; emailedAt?: string }> | null)?.[0];
    if (entry?.emailedAt && entry.error) return { error: entry.error, at: entry.emailedAt };
  }
  return null;
}

/**
 * The Sunday health line, sent at the last cron slot of the day so it
 * goes out once. It must arrive whatever the news is: emailing only on
 * bad news made silence ambiguous, and the monitor was dead for 21 days
 * in October with nobody noticing.
 *
 * Idempotence without a new table: a run that sends stamps
 * `healthEmailedAt` into its own tokenUsage JSON, and this checks today's
 * earlier cron runs for that stamp before sending again.
 */
async function maybeSendHealthLine(
  db: ReturnType<typeof getDb>,
  runId: number,
  digestWaiting: number | null,
  filingsWaiting: number | null = null,
  now: Date = new Date()
): Promise<boolean> {
  if (now.getUTCDay() !== 0 || retrySlotPending(now)) return false;

  const { and, desc, eq, gte } = await import("drizzle-orm");
  const { alertSignups, pipelineRuns } = await import("@/lib/schema");

  const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const alreadySent = await db
    .select({ tokenUsage: pipelineRuns.tokenUsage })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.trigger, "cron"), gte(pipelineRuns.ranAt, startOfDay)))
    .orderBy(desc(pipelineRuns.id))
    .limit(10);
  if (alreadySent.some((r) => (r.tokenUsage as { healthEmailedAt?: string } | null)?.healthEmailedAt)) return false;

  const weekAgo = new Date(now.getTime() - WEEK_MS);
  const weekRuns = await db
    .select({ status: pipelineRuns.status })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.trigger, "cron"), gte(pipelineRuns.ranAt, weekAgo)));

  const signups = await db.select({ status: alertSignups.status }).from(alertSignups);

  const { getPublicUpdates } = await import("@/lib/updates");
  const weekAgoDate = weekAgo.toISOString().slice(0, 10);
  const published = (await getPublicUpdates())
    .filter((u) => u.date >= weekAgoDate)
    .map((u) => ({ date: u.date, officials: u.officialCount, trades: u.tradeCount }));

  const input: HealthInput = {
    now,
    runsAttempted: weekRuns.length,
    runsSucceeded: weekRuns.filter((r) => r.status === "completed").length,
    publishedThisWeek: published,
    held: listOpenReviews().map((i) => ({
      officialName: i.officialName,
      filingDate: i.filing.date,
      createdAt: i.createdAt,
      holding: i.holding,
    })),
    subscribers: {
      active: signups.filter((s) => s.status === "confirmed" || s.status === "active").length,
      pending: signups.filter((s) => s.status === "pending").length,
    },
    spend: readSpendLedger(),
    digestWaiting,
    filingsWaiting,
  };

  const { headline, summary } = renderHealthLine(input);
  const sent = await notify({ type: "health_check", headline, summary });
  // A failed send must remain eligible for a later retry.
  if (!sent) return false;

  const { eq: eqId } = await import("drizzle-orm");
  const [current] = await db
    .select({ tokenUsage: pipelineRuns.tokenUsage })
    .from(pipelineRuns)
    .where(eqId(pipelineRuns.id, runId));
  await db
    .update(pipelineRuns)
    .set({
      tokenUsage: {
        ...((current?.tokenUsage as Record<string, unknown> | null) ?? {}),
        healthEmailedAt: now.toISOString(),
      },
    })
    .where(eqId(pipelineRuns.id, runId));
  return true;
}

export async function GET(request: NextRequest) {
  // Verify the request is from Vercel Cron
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json(
      { error: "CRON_SECRET not configured" },
      { status: 500 }
    );
  }
  // Constant-time comparison so an attacker can't recover the secret byte by
  // byte from response-timing differences. The length guard is required because
  // timingSafeEqual throws on mismatched buffer lengths.
  const expected = Buffer.from(`Bearer ${cronSecret}`);
  const provided = Buffer.from(authHeader ?? "");
  if (
    provided.length !== expected.length ||
    !timingSafeEqual(provided, expected)
  ) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Authenticated manual verification may suppress email without changing scheduled runs.
  const silent = request.nextUrl.searchParams.get("silent") === "true";
  const startTime = Date.now();
  let runId: number | null = null;
  let db: ReturnType<typeof getDb> | null = null;

  try {
    const connectionString =
      process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED;
    if (!connectionString) {
      return NextResponse.json(
        { error: "DATABASE_URL not configured" },
        { status: 500 }
      );
    }

    db = getDb();

    // Import schema
    const { pipelineRuns } = await import("@/lib/schema");

    // Create pipeline run record
    const [run] = await db
      .insert(pipelineRuns)
      .values({ trigger: "cron", status: "running" })
      .returning({ id: pipelineRuns.id });
    runId = run.id;

    const { records, totalRecords } = await fetchOgeRecords();
    const targetFilings = getTargetFilings(records);
    // A healthy OGE portal always carries ~100+ in-scope 278-Ts. Zero from a
    // full record list means the response was malformed (the API intermittently
    // returns records with empty type/level fields — the Aug 11 and Aug 13,
    // 2026 runs), and diffing against it would report "no news" on a broken
    // fetch. Fail loudly so the admin gets a pipeline_error email instead of
    // silence.
    if (targetFilings.length === 0) {
      const sample = JSON.stringify(records[0] ?? null).slice(0, 400);
      throw new Error(
        `OGE response had ${records.length} records but zero target 278-T filings — response likely malformed. First record: ${sample}`
      );
    }
    const knownUrls = await loadDiscoveredFilingUrls();
    const newFilings = diffNewFilings(targetFilings, knownUrls);
    if (records.length !== totalRecords) throw new Error("Incomplete OGE index; source comparison skipped");

    const { and, desc, eq, ne } = await import("drizzle-orm");

    // OGE sometimes returns every record but with some rows' type/level fields
    // blanked (Sept 19, 2026: 92 target 278-Ts at 10:00 UTC, 124 at 14:00).
    // Diffing known filings against such a list would report dozens of real
    // reports as "no longer listed." Compare the target count with the last
    // completed run and skip the source comparison when it drops sharply.
    const [previousRun] = await db
      .select({ tokenUsage: pipelineRuns.tokenUsage })
      .from(pipelineRuns)
      .where(and(eq(pipelineRuns.status, "completed"), ne(pipelineRuns.id, run.id)))
      .orderBy(desc(pipelineRuns.id))
      .limit(1);
    const previousNewUrls =
      (previousRun?.tokenUsage as { newFilingUrls?: string[] } | null)?.newFilingUrls ?? null;
    const newFilingUrls = newFilings.map((f) => f.pdfUrl).sort();
    const previousTargets =
      (previousRun?.tokenUsage as { target278TFilings?: number } | null)?.target278TFilings ?? null;
    const indexIncomplete = indexLooksIncomplete(targetFilings.length, previousTargets);

    const sourceChanges = indexIncomplete
      ? { missing: [], redated: [] }
      : reconcileKnownFilings(getAllIndexedFilings(records), await loadKnownFilingsFromData());
    const previousSources = readSourceAvailability();
    const newlyMissing = sourceChanges.missing.filter((f) =>
      previousSources?.filings[sourceKey(f.url)]?.indexListed !== false);
    const sourceNote = indexIncomplete
      ? `\n\nOGE's list looked incomplete this run: ${targetFilings.length} tracked 278-Ts came back, against ${previousTargets} on the last check. This usually means OGE sent some rows with blank fields, not that filings were removed. The source-listing comparison was skipped and will run again on the next check.`
      : newlyMissing.length
      ? `\n\n${newlyMissing.length} tracked report(s) are no longer listed in OGE's index. This does not establish that the PDFs were deleted. Review their original links:\n${newlyMissing.map((f) => f.url).join("\n")}`
      : "";

    await db
      .update(pipelineRuns)
      .set({
        status: "completed",
        newFilingsFound: newFilings.length,
        duration: Date.now() - startTime,
        completedAt: new Date(),
        errors: null,
        tokenUsage: {
          note: "OGE new-filing and source-listing monitor",
          notificationsSuppressed: silent,
          totalOgeRecords: totalRecords,
          target278TFilings: targetFilings.length,
          missingSourceListings: indexIncomplete ? null : sourceChanges.missing.length,
          indexIncomplete,
          previousTarget278TFilings: previousTargets,
          // What the next run compares against, so a filing is announced once.
          newFilingUrls,
        },
      })
      .where(eq(pipelineRuns.id, run.id));

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    const filingList = newFilings
      .slice(0, 10)
      .map((filing) => `${filing.name} — ${filing.docDate.slice(0, 10)}`)
      .join("\n");

    // Nudge: is there a subscriber digest ready to send? (Built from parsed JSON
    // + the notifiedFilings ledger — sends nothing here, just reports.)
    let digestNote = "";
    /** Officials a built-but-unsent digest would cover; null if the check
     * could not run. Reported in the Sunday line, never on its own. */
    let digestOfficialsWaiting: number | null = null;
    try {
      const { buildDigest } = await import("@/lib/digest");
      // Scope the draft exactly like /admin's send path (newest published
      // /filings entry), so this nudge can never claim a digest is ready
      // for filings the admin panel would not actually offer.
      const { getSendScope } = await import("@/lib/updates");
      const since = await getSendScope();
      const draft = await buildDigest(since ? { ingestedOnOrAfter: since } : {});
      digestOfficialsWaiting = draft.empty ? 0 : draft.items.length;
      if (!draft.empty) {
        digestNote = `\n\n${draft.items.length} official${draft.items.length === 1 ? "" : "s"} with new trades are ready to send to subscribers — review and send at /admin.`;
      }
    } catch (e) {
      console.warn("[cron] digest draft check failed:", (e as Error).message);
    }
    // Quiet on all-clear runs: the pipelineRuns row is the record. A waiting
    // digest is deliberately NOT a trigger: digestNote stays non-empty until
    // someone sends the digest, so including it here meant two emails a day
    // for as long as a digest sat unsent. New filings and a missing source
    // listing are events; a waiting digest is a standing state, and the
    // Sunday line is where a standing state belongs.
    // A filing stays "new" until it is ingested and deployed, so the same
    // list used to email twice a day; hasUnannouncedFilings sends it once.
    if (!silent && (hasUnannouncedFilings(newFilingUrls, previousNewUrls) || sourceNote)) {
      await notify({
        type: "new_filings",
        headline:
          indexIncomplete
            ? `OGE check: ${newFilings.length} new filings, OGE's list looked incomplete`
            : newlyMissing.length > 0
            ? `OGE check: ${newFilings.length} new filings, ${newlyMissing.length} missing source listings`
            : newFilings.length === 0
            ? "OGE check OK · subscriber digest ready"
            : `OGE check found ${newFilings.length} new filing${newFilings.length === 1 ? "" : "s"}`,
        summary:
          (newFilings.length === 0
            ? `Polled the OGE public portal and found no new downloadable 278-T PDFs beyond the URLs already tracked by Open Cabinet.`
            : `Polled the OGE public portal and found ${newFilings.length} downloadable 278-T PDF${newFilings.length === 1 ? "" : "s"} not yet tracked by Open Cabinet.\n\n${filingList}`) +
          digestNote + sourceNote,
        metadata: {
          "Total OGE records": totalRecords.toLocaleString(),
          "Tracked 278-T PDFs": targetFilings.length,
          "New filing URLs": newFilings.length,
          "Run duration": `${elapsed}s`,
          "Pipeline run #": run.id,
        },
      });
    }

    // The weekly line is a courtesy, never a gate. Its own queries can throw,
    // and a throw here would land in the outer catch, rewrite a completed run
    // as failed and email an OGE failure that never happened.
    let healthSent = false;
    try {
      if (!silent) healthSent = await maybeSendHealthLine(db, run.id, digestOfficialsWaiting, newFilings.length);
    } catch (e) {
      console.warn("[cron] weekly health line failed:", (e as Error).message);
    }

    return NextResponse.json({
      status: "completed",
      runId: run.id,
      healthLineSent: healthSent,
      notificationsSuppressed: silent,
      totalOgeRecords: totalRecords,
      target278TFilings: targetFilings.length,
      newFilingsFound: newFilings.length,
      missingSourceListings: indexIncomplete ? null : sourceChanges.missing.length,
      indexIncomplete,
      duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
      message:
        newFilings.length === 0
          ? "OGE URL-diff check complete."
          : "New OGE filings found. Run the GitHub Actions pipeline or pnpm ingest-filings for JSON ingestion.",
    });
  } catch (err) {
    // "fetch failed" alone says nothing; the cause chain (ETIMEDOUT, ECONNRESET,
    // ENOTFOUND, a TLS error) says whether OGE was down or DNS broke.
    const message = describeFetchError(err);
    // vercel.json runs this route at 10:00 and 14:00 UTC.
    //
    // Until Oct 25, 2026 a 10:00 failure only wrote a console warning and
    // waited for the 14:00 retry. That suppressed a real first failure for
    // four hours, while a failure that persisted emailed twice a day
    // forever: the same error arrived 23 times between Oct 3 and Oct 24.
    //
    // Now the first failure emails whatever slot it happens in, and after
    // that only a changed error text or three days of the same one.
    // shouldEmailPipelineError holds the rule; the Sunday health line
    // covers the quiet stretch in between.
    const retryPending = retrySlotPending();
    let earlierFailureNote = "";
    let lastEmail: LastErrorEmail | null = null;
    let previousRunCompleted = false;
    if (runId && db) {
      try {
        const { desc, eq, ne, and } = await import("drizzle-orm");
        const { pipelineRuns } = await import("@/lib/schema");
        const [thisRun] = await db
          .select({ ranAt: pipelineRuns.ranAt })
          .from(pipelineRuns)
          .where(eq(pipelineRuns.id, runId));
        const [previous] = await db
          .select({ status: pipelineRuns.status, ranAt: pipelineRuns.ranAt, errors: pipelineRuns.errors })
          .from(pipelineRuns)
          .where(and(eq(pipelineRuns.trigger, "cron"), ne(pipelineRuns.id, runId)))
          .orderBy(desc(pipelineRuns.id))
          .limit(1);
        previousRunCompleted = previous?.status === "completed";
        const sixHours = 6 * 60 * 60 * 1000;
        if (
          previous?.status === "failed" &&
          thisRun?.ranAt &&
          previous.ranAt &&
          thisRun.ranAt.getTime() - previous.ranAt.getTime() < sixHours
        ) {
          const prevError = (previous.errors as Array<{ error?: string }> | null)?.[0]?.error ?? "unknown";
          earlierFailureNote = `\n\nThe earlier check today also failed (${prevError}). No successful OGE check today.`;
        }
        lastEmail = await lastPipelineErrorEmail(db, runId);
      } catch {
        // The notification below is the durable failure signal. With no
        // readable history, lastEmail stays null and this failure emails.
      }
    }

    // The weekly line has to arrive even while the check is failing. That is
    // the whole point of it: between Oct 3 and Oct 28, 2026 every run threw,
    // and a health line that only sends on the success path would have stayed
    // silent through all 52 of them. Guarded, because a courtesy email must
    // never be the reason a failure goes unreported.
    if (!silent && runId && db) {
      try {
        await maybeSendHealthLine(db, runId, null);
      } catch (e) {
        console.warn("[cron] weekly health line failed on the error path:", (e as Error).message);
      }
    }

    const decision = shouldEmailPipelineError(message, lastEmail);
    // OGE's morning index lag has a retry coming at 14:00 UTC; see
    // holdForSameDayRetry. Held only when the run before this one finished,
    // so a retry that stopped running cannot keep failures quiet. The
    // failed run is recorded either way.
    const heldForRetry = holdForSameDayRetry(message, retryPending, previousRunCompleted);
    let errorEmailSent = false;
    if (!silent && decision.send && !heldForRetry) {
      errorEmailSent = await notify({
        type: "pipeline_error",
        details: `Cron job failed: ${message}${earlierFailureNote}\n\nEmailed because ${decision.reason}. The same error will stay quiet for three days unless its text changes; the Sunday health line reports it meanwhile.`,
        metadata: {
          duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
          environment: process.env.VERCEL_ENV || "local",
          retryPending,
        },
      });
    } else {
      console.warn(`[cron] OGE check failed, not emailing: ${decision.reason}. ${message}`);
    }

    // Written after the decision so the row records whether it emailed.
    // A run whose own error is not emailed must not look like the last
    // report, or the three-day clock would restart on every failure.
    if (runId && db) {
      try {
        const { eq } = await import("drizzle-orm");
        const { pipelineRuns } = await import("@/lib/schema");
        await db
          .update(pipelineRuns)
          .set({
            status: "failed",
            duration: Date.now() - startTime,
            completedAt: new Date(),
            errors: [
              {
                step: "cron",
                error: message,
                retryPending,
                ...(errorEmailSent ? { emailedAt: new Date().toISOString() } : {}),
              },
            ],
          })
          .where(eq(pipelineRuns.id, runId));
      } catch {
        // The notification above is the durable failure signal.
      }
    }

    return NextResponse.json(
      {
        error: message,
        retryPending,
        emailed: errorEmailSent,
        notificationsSuppressed: silent,
        duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
      },
      { status: 500 }
    );
  }
}
