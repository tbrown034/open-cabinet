import { datedRows } from "@/lib/types";
import UnderReviewNote from "./components/under-review-note";
import { getOfficialsIndex, getAllOfficials, getTradesByTicker, officialForTotals } from "@/lib/data";
import {
  formatCompactCurrency,
  displayName,
  formatDate, sumAmountEstimates } from "@/lib/format";
import { getNewsCoverage } from "@/lib/news";
import { lateStats } from "@/lib/source-lane";
import OfficialsTable from "./components/officials-table";
import Explainer from "./components/explainer";
import HeroMonthlyChart from "./components/hero-monthly-chart";
import {
  buildMonthAxis,
  bucketByMonth,
  type MonthBucket,
} from "@/lib/monthly-activity";
import AlertSignupForm from "./components/alert-signup-form";
import AiUseNote from "./components/ai-use-note";
import OfficialAvatar from "./components/official-avatar";
import ProjectCrossPromo from "./components/project-cross-promo";
import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = {
  alternates: { canonical: "/" },
  title: "Open Cabinet — Executive Branch Stock Tracker",
  description:
    "An interactive stock tracker for the executive branch. Search tens of thousands of transactions by cabinet secretaries and senior officials, sourced from U.S. Office of Government Ethics filings.",
};

export default async function Home() {
  const [index, allOfficials, news, tickerMap] = await Promise.all([
    getOfficialsIndex(),
    getAllOfficials(),
    getNewsCoverage(),
    getTradesByTicker(),
  ]);
  // Real number of distinct tickers, computed the same way the Company
  // Lookup page counts them (getTradesByTicker keys). Never hardcode this,
  // the two pages must always agree.
  const companyCount = tickerMap.size;
  // Drop prior-administration holdovers from the directory, counts and banner.
  const officials = index.officials.filter((o) => !o.formerOfficial);
  const countedOfficials = allOfficials.map(officialForTotals);
  const countedBySlug = new Map(countedOfficials.map((o) => [o.slug, o]));
  const underReviewCount = countedOfficials.reduce((sum, o) => sum + o.underReviewCount, 0);
  const officialsBySlug = new Map(allOfficials.map((o) => [o.slug, o]));

  const totalOfficials = officials.length;
  const allTx = countedOfficials.flatMap((o) => o.transactions);
  const totalTransactions = allTx.length;
  const estimatedTotal = sumAmountEstimates(allTx).estimate;
  // Late counts and the late share describe 278-T rows only: a row read
  // from an annual report (the annual-report lane) has no late column.
  // The headline total still counts every row.
  const lateScope = lateStats(allTx);
  const lateCount = lateScope.late;
  const periodicCount = lateScope.periodic;
  const annualLaneCount = lateScope.annualLane;
  // Headline accountability finding, surfaced on the hero: the share of
  // 278-T trades reported after the STOCK Act deadline.
  const latePct = lateScope.latePct;

  // Most recent OGE filing/posting date across all officials.
  const mostRecentFiling = officials.reduce(
    (latest, o) =>
      o.mostRecentFilingDate > latest ? o.mostRecentFilingDate : latest,
    ""
  );

  // "New on Open Cabinet", driven by lastIngestedDate (when our pipeline
  // added or updated this official's data), NOT by mostRecentFilingDate
  // (which is the OGE filing/posting date and can be weeks older when we
  // ingest a backlog). 14-day window: long enough that a weekend visitor still sees
  // the banner, short enough that it fades naturally.
  const indexDate = new Date(index.lastUpdated + "T00:00:00");
  const newCutoff = new Date(indexDate.getTime() - 14 * 24 * 60 * 60 * 1000);
  const newCutoffStr = newCutoff.toISOString().split("T")[0];
  const recentFilers = [];
  for (const o of officials) {
    if (!o.lastIngestedDate || o.lastIngestedDate < newCutoffStr) continue;
    const full = officialsBySlug.get(o.slug);
    const txDates = full?.transactions.map((t) => t.date).toSorted() ?? [];
    const txCount = full?.transactions.length ?? o.transactionCount;
    const newCount = o.lastIngestedNewCount ?? 0;
    // First time we've published this official, when the ingest delta
    // equals the full transaction count, the whole record is new on the
    // site, not just additions to an existing page.
    const isFirstAppearance = newCount > 0 && newCount === txCount;
    recentFilers.push({
      slug: o.slug,
      name: o.name,
      filingDate: o.mostRecentFilingDate,
      ingestedDate: o.lastIngestedDate,
      newCount,
      txCount,
      isFirstAppearance,
      earliestTx: txDates[0] ?? "",
      latestTx: txDates[txDates.length - 1] ?? "",
    });
  }
  recentFilers
    // New officials first (biggest news), then by how much data the ingest
    // actually added. Sorting updates by filing date instead would bury the
    // largest ingest whenever OGE posts a big backlog filing a few days
    // before a small fresh one — a 2,514-trade update outranks a 4-trade one.
    .sort((a, b) => {
      if (a.isFirstAppearance !== b.isFirstAppearance) {
        return a.isFirstAppearance ? -1 : 1;
      }
      if (b.newCount !== a.newCount) return b.newCount - a.newCount;
      return b.filingDate.localeCompare(a.filingDate);
    });

  const BANNER_VISIBLE = 3;
  const bannerVisible = recentFilers.slice(0, BANNER_VISIBLE);
  const bannerOverflow = recentFilers.slice(BANNER_VISIBLE);
  const overflowTrades = bannerOverflow.reduce((s, o) => s + o.newCount, 0);
  const newPeopleCount = recentFilers.filter((o) => o.isFirstAppearance).length;
  const updatedCount = recentFilers.length - newPeopleCount;

  const recentNews = news.slice(0, 4);

  // Monthly activity, aggregated here on the server rather than shipping raw
  // transactions to the client. The hero thumbnail and every row sparkline
  // read from this one rollup against one shared month axis, so the two are
  // always the same arithmetic. Roughly 630 small counts replace the ~10,000
  // full transaction objects the old swim preview sent down the wire.
  const monthAxis = buildMonthAxis(datedRows(allTx));
  const heroBuckets = bucketByMonth(datedRows(allTx), monthAxis);
  const activityBySlug: Record<string, MonthBucket[]> = {};
  for (const official of officials) {
    activityBySlug[official.slug] = bucketByMonth(
      datedRows(countedBySlug.get(official.slug)?.transactions ?? []),
      monthAxis
    );
  }

  return (
    <div>
      {/* ── NEW FILINGS BANNER ──
          Shows the top 3 most-newsworthy ingests inline. New officials
          (first appearance on the site) outrank updates. Anything beyond
          the cap rolls up into a single trailing count so the banner
          stays one to four lines tall regardless of ingest volume. */}
      {recentFilers.length > 0 && (
        <div className="bg-neutral-900 text-white">
          <div className="mx-auto max-w-5xl px-4 py-3 text-sm">
            <div className="flex items-baseline gap-3 mb-1.5">
              <span className="bg-white text-neutral-900 text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 shrink-0">
                New
              </span>
              <span className="text-neutral-400 text-xs uppercase tracking-wider">
                {newPeopleCount > 0 && (
                  <>
                    {newPeopleCount} new official{newPeopleCount === 1 ? "" : "s"}
                    {updatedCount > 0 ? " · " : ""}
                  </>
                )}
                {updatedCount > 0 && (
                  <>
                    {updatedCount} updated filing{updatedCount === 1 ? "" : "s"}
                  </>
                )}
                {" "}added in the last 14 days
              </span>
            </div>
            <ul className="text-neutral-300 space-y-0.5">
              {bannerVisible.map((o) => (
                <li
                  key={o.slug}
                  className="flex flex-wrap items-center gap-x-2"
                >
                  <OfficialAvatar
                    name={o.name}
                    slug={o.slug}
                    size={20}
                    showParty={false}
                  />
                  {o.isFirstAppearance && (
                    <span className="bg-amber-300 text-amber-950 text-[9px] font-semibold uppercase tracking-wider px-1.5 py-0.5 shrink-0">
                      New official
                    </span>
                  )}
                  <Link
                    href={`/officials/${o.slug}`}
                    className="text-white underline hover:text-neutral-200"
                  >
                    {displayName(o.name)}
                  </Link>
                  <span className="text-neutral-500 text-xs">
                    posted {formatDate(o.filingDate)}
                  </span>
                  {o.newCount > 0 && (
                    <span className="text-amber-300 text-xs font-medium">
                      &middot;{" "}
                      {o.isFirstAppearance
                        ? `${o.newCount.toLocaleString()} trade${o.newCount === 1 ? "" : "s"}`
                        : `+${o.newCount.toLocaleString()} new trade${o.newCount === 1 ? "" : "s"}`}
                    </span>
                  )}
                </li>
              ))}
              {bannerOverflow.length > 0 && (
                <li className="text-neutral-400 text-xs pt-0.5">
                  + {bannerOverflow.length} more updated
                  {" "}({overflowTrades.toLocaleString()} additional trade
                  {overflowTrades === 1 ? "" : "s"}).{" "}
                  <Link
                    href="#directory"
                    className="underline hover:text-neutral-200"
                  >
                    See directory
                  </Link>
                </li>
              )}
            </ul>
          </div>
        </div>
      )}

      {/* ── HERO ── */}
      <div className="mx-auto max-w-5xl px-4 pt-16 pb-12">
        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-8">
          <header className="flex-1">
            <h1 className="font-[family-name:var(--font-source-serif)] text-4xl md:text-5xl text-neutral-900 mb-4 leading-tight">
              What Is Trump’s Cabinet
              <br />
              Buying and Selling?
            </h1>
            <p className="text-neutral-500 max-w-xl leading-relaxed">
              Individual stock trades reported to the Office of Government
              Ethics on 278-T periodic transaction reports &mdash; one slice of
              the executive financial activity the public is allowed to see.
              Open Cabinet makes the filings sortable, searchable and visual.
            </p>
            <p className="mt-5 text-base text-neutral-800 leading-relaxed max-w-xl">
              And most of it arrives late:{" "}
              <Link
                href="/late-filings"
                className="font-semibold text-amber-700 underline decoration-amber-700/30 underline-offset-2 hover:decoration-amber-700 transition-colors"
              >
                {latePct}% of trades on periodic reports were reported late
              </Link>{" "}
              &mdash; by the officials{"'"} own certification.
            </p>
            <p className="text-xs text-neutral-400 mt-3">
              Latest filing posted to OGE:{" "}
              {formatDate(mostRecentFiling)}{" "}
              · Data checked daily
            </p>
          </header>

          {/* Hero graphic: real monthly trade counts across the whole roster,
              the same form as the sparklines in the directory below. */}
          <HeroMonthlyChart buckets={heroBuckets} />
        </div>

        {/* Stats bar */}
        <div className="flex flex-wrap gap-x-8 gap-y-2 mt-10 text-sm text-neutral-500 border-b border-neutral-200 pb-4">
          <div>
            <span className="text-2xl font-semibold text-neutral-900 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1.5">
              {totalOfficials}
            </span>
            <Link href="#coverage-note" className="underline decoration-dotted underline-offset-2 hover:text-neutral-700">officials</Link>
          </div>
          <div>
            <span className="text-2xl font-semibold text-neutral-900 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1.5">
              {totalTransactions.toLocaleString()}
            </span>
            transactions
          </div>
          <div>
            <span className="text-2xl font-semibold text-neutral-900 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1.5">
              ~{formatCompactCurrency(estimatedTotal)}
            </span>
            <Link href="/methodology#known-limitations" className="underline decoration-dotted underline-offset-2 hover:text-neutral-700">trade volume (est.)</Link>
          </div>
          <div>
            <span className="text-2xl font-semibold text-amber-700 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1.5">
              {lateCount.toLocaleString()}
            </span>
            <Link href="/late-filings" className="underline decoration-dotted underline-offset-2 hover:text-neutral-700">late-filed transactions</Link>
          </div>
        </div>
        <UnderReviewNote count={underReviewCount} />
        {annualLaneCount > 0 && (
          <p className="text-sm text-neutral-600 mt-3">
            {periodicCount.toLocaleString()} from 278-Ts, {latePct}% filed late.{" "}
            {annualLaneCount.toLocaleString()}{" "}
            <Link href="/methodology#annual-reports" className="underline decoration-dotted underline-offset-2 hover:text-neutral-900">
              read from annual or termination reports
            </Link>
            .
          </p>
        )}
        <AiUseNote className="mt-3" />
        <p className="text-xs text-neutral-400 mt-2 pb-4 border-b border-neutral-200">
          Transactions filed January 2025 to present. Trade volume is the
          midpoint of the reporting ranges, summed across counted
          transactions &mdash; not portfolio value, net worth or exposure.
          A single position bought and later sold counts twice.
        </p>

        {/* id="alerts" is the anchor target for the digest email's follow-all CTA. */}
        <div id="alerts" className="mt-6 scroll-mt-20">
          <AlertSignupForm sourcePage="home-stats" />
        </div>

        {/* Ask the data is linked from here only: not in the nav, not
            indexed. Same box style as the signup above it. */}
        <section className="mt-3 border border-neutral-200 bg-white px-4 py-4">
          <div className="grid gap-4 md:grid-cols-[1fr_1.4fr] md:items-center">
            <div>
              <h2 className="font-[family-name:var(--font-source-serif)] text-xl text-neutral-900">
                Ask the data
              </h2>
              <p className="mt-1 text-sm text-neutral-500 leading-relaxed">
                Type a question about these records. Code counts the rows; an AI
                model only reads the question. Experimental.
              </p>
            </div>
            <div className="md:text-right">
              <Link
                href="/askai"
                className="inline-block bg-neutral-900 text-white px-4 py-2 text-sm hover:bg-neutral-800 transition-colors"
              >
                Ask a question
              </Link>
            </div>
          </div>
        </section>

      </div>

      {/* ── DIRECTORY PREVIEW ── */}
      <div id="directory" className="mx-auto max-w-5xl px-4 pb-6 scroll-mt-20">
        <div className="flex items-end justify-between mb-4">
          <div>
            <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900">
              Tracked officials
            </h2>
            <p className="text-xs text-neutral-400 mt-1">
              Executive Level I and II officials, cabinet secretaries, agency
              heads and senior appointees confirmed by the Senate.
            </p>
          </div>
        </div>

        <OfficialsTable
          officials={officials.map((o) => ({ ...o, transactionCount: countedBySlug.get(o.slug)?.transactions.length ?? 0 }))}
          initialLimit={15}
          newIngestedCutoff={newCutoffStr}
          activityBySlug={activityBySlug}
          months={monthAxis}
        />

        <div className="mt-4 flex justify-end">
          <Link
            href="/all"
            className="text-xs font-medium text-neutral-900 underline underline-offset-4 decoration-2 hover:decoration-red-600"
          >
            See every trade &rarr;
          </Link>
        </div>

        <div id="coverage-note" className="bg-stone-50 border border-neutral-200 px-4 py-3 text-xs text-neutral-500 leading-relaxed scroll-mt-24 mt-6">
          <p>
            <strong className="text-neutral-700">*Why these officials?</strong>{" "}
            Open Cabinet tracks {totalOfficials} executive branch officials
            whose 278-T transaction reports are directly downloadable from
            OGE{"'"}s public portal. The directory excludes prior-administration
            holdovers but keeps recent former officials when their filings are
            part of the current executive-branch record. Totals exclude historical
            reports but include older trades disclosed in second-term reports.
            Hundreds more have
            filed reports that require individual{" "}
            <a href="https://extapps2.oge.gov/201/Presiden.nsf" className="underline hover:text-neutral-600" target="_blank" rel="noopener noreferrer">
              Form 201 requests
            </a>
            . This is an{" "}
            <a href="https://github.com/tbrown034/open-cabinet" className="underline hover:text-neutral-600" target="_blank" rel="noopener noreferrer">
              open-source project
            </a>
            {" "}&mdash; expanding coverage is an ongoing goal. For raw disclosure
            documents across 1,500+ appointees, see{" "}
            <a href="https://projects.propublica.org/trump-team-financial-disclosures/" className="underline hover:text-neutral-600" target="_blank" rel="noopener noreferrer">
              ProPublica
            </a>
            . For legislative branch tracking, see{" "}
            <a href="https://www.capitoltrades.com" className="underline hover:text-neutral-600" target="_blank" rel="noopener noreferrer">
              Capitol Trades
            </a>
            .
          </p>
        </div>
      </div>

      {/* ── EXPLORE MORE (CTAs) ── */}
      <div className="bg-stone-50 -mx-0 py-10">
        <div className="mx-auto max-w-5xl px-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Link
              href="/all"
              className="border border-neutral-200 bg-white px-5 py-4 hover:border-neutral-900 hover:bg-neutral-50 transition-colors group flex justify-between items-start"
            >
              <div>
                <div className="text-sm font-medium text-neutral-900 group-hover:underline">
                  All Trades
                </div>
                <p className="text-xs text-neutral-500 mt-1">
                  {totalTransactions.toLocaleString()} transactions across{" "}
                  {totalOfficials} officials on one swim lane chart.
                </p>
              </div>
              <span className="text-neutral-300 group-hover:text-neutral-900 transition-colors text-lg mt-0.5 ml-3 shrink-0">&rarr;</span>
            </Link>
            <Link
              href="/companies"
              className="border border-neutral-200 bg-white px-5 py-4 hover:border-neutral-900 hover:bg-neutral-50 transition-colors group flex justify-between items-start"
            >
              <div>
                <div className="text-sm font-medium text-neutral-900 group-hover:underline">
                  Company Lookup
                </div>
                <p className="text-xs text-neutral-500 mt-1">
                  Search by ticker to see which officials traded each stock.
                  {" "}{companyCount.toLocaleString()} companies tracked.
                </p>
              </div>
              <span className="text-neutral-300 group-hover:text-neutral-900 transition-colors text-lg mt-0.5 ml-3 shrink-0">&rarr;</span>
            </Link>
            <Link
              href="/methodology"
              className="border border-neutral-200 bg-white px-5 py-4 hover:border-neutral-900 hover:bg-neutral-50 transition-colors group flex justify-between items-start"
            >
              <div>
                <div className="text-sm font-medium text-neutral-900 group-hover:underline">
                  Methodology
                </div>
                <p className="text-xs text-neutral-500 mt-1">
                  The STOCK Act, divestiture deadlines and how we built this
                  tracker from OGE data.
                </p>
              </div>
              <span className="text-neutral-300 group-hover:text-neutral-900 transition-colors text-lg mt-0.5 ml-3 shrink-0">&rarr;</span>
            </Link>
          </div>
        </div>
      </div>

      <ProjectCrossPromo />

      {/* ── EXPLAINER (scrollytelling) ── */}
      <div className="mx-auto max-w-5xl px-4">
        <Explainer />
      </div>

      {/* ── IN THE NEWS ── */}
      {recentNews.length > 0 && (
        <section className="bg-stone-50 -mx-0 px-4 py-10 mt-10">
          <div className="mx-auto max-w-5xl">
            <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900 mb-1">
              In the News
            </h2>
            <p className="text-sm text-neutral-500 mb-1">
              Published reporting on executive branch financial conflicts from
              ProPublica, CNBC, NOTUS and other outlets.
            </p>
            <p className="text-xs text-neutral-400 mb-6">
              Collected via AI-assisted search and not updated on a fixed schedule.
            </p>
            <div className="space-y-4">
              {recentNews.map((item) => (
                <div
                  key={item.url}
                  className="bg-white border border-neutral-200 px-4 py-3 text-sm"
                >
                  <a
                    href={item.url}
                    className="text-neutral-900 hover:underline font-medium"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {item.headline}
                  </a>
                  <div className="text-xs text-neutral-400 mt-1">
                    {item.source} · {formatDate(item.date)}
                    {item.official && (
                      <>
                        {" · "}
                        <Link
                          href={`/officials/${item.official}`}
                          className="hover:underline"
                        >
                          View profile
                        </Link>
                      </>
                    )}
                  </div>
                  <p className="text-neutral-500 mt-1">{item.relevance}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
