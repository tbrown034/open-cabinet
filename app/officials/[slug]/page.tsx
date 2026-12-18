import type { Metadata } from "next";
import { Fragment } from "react";
import { existsSync } from "fs";
import path from "path";
import { datedRows } from "@/lib/types";
import {
  annualLaneRows,
  isPeriodicRow,
  lateStats,
  periodicStatusOf,
  sourceKindOf,
  PERIODIC_STATUS_EXPLANATION,
  PERIODIC_STATUS_LABEL,
  SOURCE_KIND_SHORT,
  SOURCE_KIND_TITLE,
} from "@/lib/source-lane";
import { summarizeByMonth } from "@/lib/monthly-summary";
import { numberNotes, marksFor } from "@/lib/row-notes";
import RowNotesList, { NoteMark } from "@/app/components/row-notes";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { getOfficialBySlug, getAllOfficialSlugs, getOfficialsIndex } from "@/lib/data";
import {
  formatDate,
  rowsForTotals,
  transactionScopeLabel,
  sumAmountEstimates,
  formatCompactCurrency,
  amountRangeLabel,
  displayName,
  getSourceFilingForTransaction,
  disclosureLagDays,
} from "@/lib/format";
import { getNewsForOfficial } from "@/lib/news";
import { getFeePaymentsBySlug } from "@/lib/fee-payments";
import type { Transaction } from "@/lib/types";
import { verificationForOfficial, recordIdsFor } from "@/lib/row-verification";
import { readAssetResolution, publicTicker } from "@/lib/asset-resolution";
import { INSTRUMENT_LABEL } from "@/lib/instrument-type";
import UnderReviewNote from "@/app/components/under-review-note";
import VerificationMarker from "@/app/components/verification-marker";
import TransactionTimeline from "@/app/components/transaction-timeline";
import MonthlyBars from "@/app/components/monthly-bars";
import RangeFilter from "@/app/components/range-filter";
import TransactionFilters from "@/app/components/transaction-filters";
import type { TxSourceFilter, TxTypeFilter } from "@/app/components/transaction-filters";
import Pagination from "@/app/components/pagination";
import ViewToggle from "@/app/components/view-toggle";
import type { ChartView } from "@/app/components/view-toggle";
import OfficialAvatar from "@/app/components/official-avatar";
import AlertSignupForm from "@/app/components/alert-signup-form";
import DivestitureLedger from "@/app/components/divestiture-ledger";
import SourceDocuments from "@/app/components/source-documents";
import SourceAvailabilityNote from "@/app/components/source-availability-note";
import AiUseNote from "@/app/components/ai-use-note";
import {
  getDivestitureData,
  buildPromiseEvidence,
} from "@/lib/divestiture";
import { getSourceDocuments } from "@/lib/source-docs";
import type { SourceDocumentsData } from "@/lib/source-docs";

function sourceDocumentsWithCurrentFilings(
  sourceDocs: SourceDocumentsData | null,
  official: NonNullable<Awaited<ReturnType<typeof getOfficialBySlug>>>
): SourceDocumentsData | null {
  const sourceFilings = official.sourceFilings ?? [];
  if (!sourceDocs && sourceFilings.length === 0) return null;

  const base: SourceDocumentsData =
    sourceDocs ?? {
      official: official.slug,
      displayName: displayName(official.name),
      documents: [],
      propublicaCheck: {
        url: null,
        filingsListedThere: null,
        discrepancies: "",
      },
      generatedAt: official.lastIngestedDate ?? official.mostRecentFilingDate,
    };

  const knownUrls = new Set(base.documents.map((doc) => doc.ogeUrl).filter(Boolean));
  const sourceDocsFromFilings = sourceFilings
    .filter((filing) => filing.url && !knownUrls.has(filing.url))
    .map((filing) => {
      const kind = filing.kind ?? "278-T";
      // The annual-report lane lists the 278e as its own document kind so
      // a reader does not take it for a periodic report.
      if (kind !== "278-T") {
        return {
          kind: kind === "termination-278e" ? ("termination" as const) : ("annual" as const),
          title: SOURCE_KIND_TITLE[kind],
          label: filing.label,
          filedDate: filing.date,
          publiclyDownloadable: true,
          pdfPath: filing.url,
          ogeUrl: filing.url,
          summary:
            "Part 7 of this report lists transactions over $1,000 for the reporting period. Rows found there and on no 278-T OGE had posted are tagged in the trade table above.",
        };
      }
      return {
        kind: "transaction_278t" as const,
        title: "278-T Periodic Transaction Report",
        label: filing.label,
        filedDate: filing.date,
        publiclyDownloadable: true,
        pdfPath: filing.url,
        ogeUrl: filing.url,
        summary:
          "Periodic transaction report (Form 278-T) disclosing individual securities transactions over $1,000 during the reporting window. See PDF for the itemized transaction list.",
      };
    });

  return {
    ...base,
    documents: [...sourceDocsFromFilings, ...base.documents].sort((a, b) =>
      b.filedDate.localeCompare(a.filedDate)
    ),
  };
}

export async function generateStaticParams() {
  const slugs = await getAllOfficialSlugs();
  return slugs.map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const official = await getOfficialBySlug(slug);
  if (!official) return { title: "Not Found" };
  const displayName = official.name.split(",").reverse().join(" ").trim();
  return {
    alternates: { canonical: `/officials/${slug}` },
    title: `${displayName} Financial Trades`,
    description: official.summary || `Financial transaction data for ${displayName}, ${official.title}.`,
    openGraph: {
      title: `${displayName} Financial Trades — Open Cabinet`,
      description: `${official.transactions.filter((tx) => !tx.historical).length} current-scope transactions reported by ${displayName}, ${official.title}.`,
      type: "website",
    },
  };
}

function isSale(type: Transaction["type"]): boolean {
  return type === "Sale" || type === "Sale (Partial)" || type === "Sale (Full)";
}

type CareerEventStyle = "solid" | "dashed" | "dotted";
interface CareerEvent {
  date: string;
  label: string;
  style: CareerEventStyle;
  color: string;
}

function getCareerEvents(official: {
  confirmedDate?: string;
  tookOfficeDate?: string;
  ethicsAgreementDate?: string;
}): CareerEvent[] {
  const events: CareerEvent[] = [];
  const confirmDate = official.confirmedDate || official.tookOfficeDate;
  if (confirmDate) {
    events.push({
      date: confirmDate,
      label: official.tookOfficeDate ? "Took office" : "Confirmed",
      style: "solid",
      color: "#a3a3a3",
    });
    if (!official.tookOfficeDate) {
      const deadline = new Date(confirmDate + "T00:00:00");
      deadline.setDate(deadline.getDate() + 90);
      events.push({
        date: deadline.toISOString().split("T")[0],
        label: "90-day deadline",
        style: "dashed",
        color: "#f87171",
      });
    }
  }
  if (official.ethicsAgreementDate && confirmDate) {
    const diff = Math.abs(
      new Date(official.ethicsAgreementDate).getTime() -
        new Date(confirmDate).getTime()
    );
    if (diff > 7 * 24 * 60 * 60 * 1000) {
      events.push({
        date: official.ethicsAgreementDate,
        label: "Ethics agmt",
        style: "dotted",
        color: "#d4d4d4",
      });
    }
  }
  return events;
}

/** Absolute origin for JSON-LD URLs, which must not be relative. */
const SITE_ORIGIN = "https://open-cabinet.org";

/**
 * The evidence strip for an annual-lane row, when one was rendered
 * (scripts/render-evidence-strips.py writes public/evidence/<slug>/
 * <sourceKind>-<page>-<row>.png for every non-Trump annual-lane row).
 * Checked on disk at render time so a row never links to a missing image;
 * the check runs only for the rows on the current table page.
 */
function evidenceStripPath(slug: string, tx: Transaction): string | null {
  const kind = sourceKindOf(tx);
  if (kind === "278-T" || tx.sourcePage == null || tx.sourceRow == null) return null;
  const rel = `/evidence/${slug}/${kind}-${tx.sourcePage}-${tx.sourceRow}.png`;
  return existsSync(path.join(process.cwd(), "public", rel)) ? rel : null;
}

/**
 * Above this many rows the dot timeline is a solid band and the page
 * would ship every row to the browser twice. The reader gets the monthly
 * bars and a note to narrow the view (a month, a source) instead.
 */
const DOT_ROW_CAP = 1500;

export default async function OfficialPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{
    range?: string;
    type?: string;
    month?: string;
    late?: string;
    page?: string;
    view?: string;
    source?: string;
  }>;
}) {
  const { slug } = await params;
  const search = (await searchParams) ?? {};
  const official = await getOfficialBySlug(slug);

  if (!official) {
    // Canonical slugs are lastname-firstname. If a user lands on
    // firstname-lastname (a natural guess), redirect to the canonical URL.
    const parts = slug.split("-");
    if (parts.length >= 2) {
      const reversed = [parts[parts.length - 1], ...parts.slice(0, -1)].join("-");
      if (reversed !== slug && (await getOfficialBySlug(reversed))) {
        redirect(`/officials/${reversed}`);
      }
    }
    notFound();
  }

  const [news, divestiture, sourceDocs, index, feePayments] = await Promise.all([
    getNewsForOfficial(slug),
    getDivestitureData(slug),
    getSourceDocuments(slug),
    getOfficialsIndex(),
    getFeePaymentsBySlug(slug),
  ]);
  const currentSourceDocs = sourceDocumentsWithCurrentFilings(
    sourceDocs,
    official
  );
  const { transactions } = official;
  // Attach in original row order before filters, sorting or pagination.
  // Identical lots have separate occurrence IDs and may have different verdicts.
  const verification = verificationForOfficial(slug, transactions);
  const verificationByTransaction = new Map(
    transactions.map((tx, i) => [tx, verification[i]])
  );
  // Instrument type per row from the asset resolution sidecar (Sep 2026):
  // a small label on anything that is not a plain stock, so a reader can
  // tell a municipal bond from a company at a glance, and the ticker
  // column, which follows the same rule as the company pages.
  const assetFile = readAssetResolution();
  const recordIds = recordIdsFor(transactions);
  const assetByTransaction = new Map(
    transactions.map((tx, i) => [tx, assetFile?.rows[recordIds[i]] ?? null])
  );

  const countedTransactions = rowsForTotals(transactions, verification);
  const underReviewCount = verification.filter((v, i) => v?.score === 0 && !transactions[i].historical).length;
  const historicalCount = transactions.filter((tx) => tx.historical).length;
  const preTermCount = transactions.filter((tx) => !tx.historical && tx.date && tx.date < "2025-01-20").length;
  const promiseEvidence = divestiture
    ? buildPromiseEvidence(divestiture, countedTransactions)
    : null;
  const totalValue = sumAmountEstimates(countedTransactions).estimate;
  const totalTrades = countedTransactions.length;
  const buys = countedTransactions.filter((t) => t.type === "Purchase").length;
  const sells = countedTransactions.filter((t) => isSale(t.type)).length;
  // Late counts and the late share are taken over 278-T rows only. A row
  // read from an annual or termination report (the annual-report lane)
  // has no "over 30 days" column, so it can be neither late nor on time.
  const lateScope = lateStats(countedTransactions);
  const lateFilings = lateScope.late;
  const annualLaneCount = lateScope.annualLane;
  // The stale-summary banner dates the change to the later of the stamp
  // the ingest wrote and the newest source filing on the record, so a
  // report added after the stamp (an annual, a late-posted 278-T) is not
  // attributed to an earlier date.
  const newestSourceFilingDate = (official.sourceFilings ?? []).reduce<string | null>(
    (max, f) => (f.date && (!max || f.date > max) ? f.date : max),
    null
  );
  const summaryStaleDate =
    official.summaryStaleSince && newestSourceFilingDate && newestSourceFilingDate > official.summaryStaleSince
      ? newestSourceFilingDate
      : official.summaryStaleSince ?? null;
  // The source chip names the form the lane rows came from: "Termination"
  // when every lane row is from a termination report, else "Annual".
  const laneLabel = official.transactions.some((t) => sourceKindOf(t) === "annual-278e") ? SOURCE_KIND_SHORT["annual-278e"] : SOURCE_KIND_SHORT["termination-278e"];
  const laneKinds = new Set(annualLaneRows(countedTransactions).map(sourceKindOf));
  const laneNoun =
    laneKinds.size > 1
      ? "annual and termination reports"
      : laneKinds.has("termination-278e")
        ? "the termination report"
        : "the annual report";

  const dates = datedRows(transactions.filter((tx) => !tx.historical)).map((t) => new Date(t.date).getTime());
  const earliest = new Date(Math.min(...dates));
  const latest = new Date(Math.max(...dates));

  // Density-derived stats, surface the *rhythm* of the trading, not just
  // the cumulative count. These power the high-volume page tier.
  const countsByDay = new Map<string, number>();
  for (const t of datedRows(countedTransactions)) {
    countsByDay.set(t.date, (countsByDay.get(t.date) ?? 0) + 1);
  }
  const countsByMonth = new Map<string, number>();
  for (const t of datedRows(countedTransactions)) {
    const k = t.date.slice(0, 7);
    countsByMonth.set(k, (countsByMonth.get(k) ?? 0) + 1);
  }
  let peakDay: [string, number] | undefined;
  for (const entry of countsByDay.entries()) {
    if (!peakDay || entry[1] > peakDay[1]) peakDay = entry;
  }
  const daysWithHundredPlus = Array.from(countsByDay.values()).filter(
    (n) => n >= 100
  ).length;
  const weeksSpan = Math.max(
    1,
    (latest.getTime() - earliest.getTime()) / (7 * 24 * 60 * 60 * 1000)
  );
  const tradesPerWeek = totalTrades / weeksSpan;
  const maxMonthlyCount = Math.max(0, ...Array.from(countsByMonth.values()));

  // High-volume officials get the monthly bar chart as the dominant viz.
  // Threshold: either 500+ total trades or any single month over 50, both
  // are densities at which the dot-timeline becomes a smear.
  const HIGH_VOLUME = totalTrades >= 500 || maxMonthlyCount >= 50;

  // Range filter, only meaningful for high-volume officials. Default to all
  // filings so divestiture clusters outside a trailing window remain visible.
  type Range = "ytd" | "12mo" | "all";
  const rawRange = (search.range ?? "").toLowerCase();
  const validRanges = new Set<Range>(["ytd", "12mo", "all"]);
  const range: Range = validRanges.has(rawRange as Range)
    ? (rawRange as Range)
    : "all";

  const now = new Date();
  let rangeStart: Date | null = null;
  if (range === "ytd") rangeStart = new Date(now.getFullYear(), 0, 1);
  else if (range === "12mo")
    rangeStart = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);

  const inRange = (t: Transaction) => {
    if (!rangeStart) return true;
    return new Date(t.date + "T00:00:00") >= rangeStart;
  };

  // Additional filters layered on top of the range filter. Each one is
  // URL-controlled by TransactionFilters / MonthlyBars (when clickToZoom)
  // so a journalist can permalink any combination.
  const rawType = (search.type ?? "all").toLowerCase();
  const validTypeFilters = new Set<TxTypeFilter>([
    "all",
    "sale",
    "purchase",
    "late",
  ]);
  const typeFilter: TxTypeFilter = validTypeFilters.has(
    rawType as TxTypeFilter
  )
    ? (rawType as TxTypeFilter)
    : "all";
  const monthFilter =
    typeof search.month === "string" && /^\d{4}-\d{2}$/.test(search.month)
      ? search.month
      : null;
  // Which form the rows came from. Offered only when the official has
  // rows from the annual-report lane; otherwise every row is a 278-T row.
  const rawSource = (search.source ?? "all").toLowerCase();
  const sourceFilter: TxSourceFilter =
    annualLaneCount > 0 && (rawSource === "278t" || rawSource === "annual") ? rawSource : "all";
  const passesSource = (t: Transaction) => {
    if (sourceFilter === "all") return true;
    return sourceFilter === "278t" ? isPeriodicRow(t) : !isPeriodicRow(t);
  };

  const passesType = (t: Transaction) => {
    if (typeFilter === "all") return true;
    if (typeFilter === "sale") return isSale(t.type);
    if (typeFilter === "purchase") return t.type === "Purchase";
    if (typeFilter === "late") return Boolean(t.lateFilingFlag);
    return true;
  };
  const passesMonth = (t: Transaction) =>
    !monthFilter || (t.date ?? "").slice(0, 7) === monthFilter;

  const rangedTransactions = transactions.filter(inRange);
  // The bar chart respects range only, clicking a bar within the
  // chart is itself the month filter, so we don't want the chart to
  // collapse to a single bar when a month is selected.
  const chartTransactions = countedTransactions.filter(inRange);
  // The table and dot-timeline respect every filter, so they narrow to
  // the user's selection.
  const visibleTransactions = [];
  for (const transaction of rangedTransactions) {
    if (passesType(transaction) && passesMonth(transaction) && passesSource(transaction)) {
      visibleTransactions.push(transaction);
    }
  }
  // Undated rows sort last, together, so they are visible and never
  // mistaken for the newest trades.
  const visibleSorted = visibleTransactions.toSorted(
    (a, b) => (b.date ? new Date(b.date).getTime() : -Infinity) - (a.date ? new Date(a.date).getTime() : -Infinity)
  );
  // The dot timeline needs only what it draws. Everything else on a row
  // (source URL, page, row number, notes) is serialized-payload weight the
  // browser never reads, so the projection is explicit.
  const chartRow = (tx: Transaction & { date: string }) => ({
    description: tx.description,
    ticker: tx.ticker,
    type: tx.type,
    date: tx.date,
    amount: tx.amount,
    lateFilingFlag: tx.lateFilingFlag,
  });
  // Bars read a server-computed monthly summary; the rows stay here. The
  // summary respects the source filter (a month filter is the chart's own
  // click, so the chart keeps every month) so the bars under "Annual"
  // are the annual rows, not the whole record.
  const monthlySummary = summarizeByMonth(chartTransactions.filter(passesSource));
  const dotRows = datedRows(
    visibleTransactions.filter((tx) => !tx.historical && verificationByTransaction.get(tx)?.score !== 0)
  );
  const dotsOverCap = dotRows.length > DOT_ROW_CAP;

  const monthLabel = monthFilter
    ? new Date(monthFilter + "-01T00:00:00").toLocaleDateString("en-US", {
        month: "long",
        year: "numeric",
      })
    : null;

  // Chart view toggle, offered on every official's page rather than only the
  // dense ones. The two views answer different questions — one dot per trade
  // sized by amount says how big, one bar per month says when — and leaving
  // the choice visible everywhere is what makes that legible.
  //
  // Dots are the default, because the per-trade view carries the amount and
  // is what the rest of the site is built around. The exception is the
  // handful of filers above HIGH_VOLUME: at Trump's 7,699 trades the dot
  // view is a solid band of overlap that resolves nothing, so defaulting
  // them to bars shows a reader something rather than nothing. Either way
  // the toggle is right above the chart and ?view= overrides.
  const rawView = (search.view ?? "").toLowerCase();
  const chartView: ChartView =
    rawView === "dots" || rawView === "bars"
      ? (rawView as ChartView)
      : HIGH_VOLUME
      ? "bars"
      : "dots";

  // Table pagination, server-side, link-driven, no JS bundle. Default
  // page size 100, and we only paginate above a threshold where rendering
  // every row of HTML actually hurts (the dev-mode TTFB for Trump's
  // 5,011-row table was the user-visible problem). Officials with fewer
  // trades see the full table on one page.
  const TABLE_PAGE_SIZE = 100;
  const tableNeedsPaging = visibleSorted.length > TABLE_PAGE_SIZE;
  const totalPages = tableNeedsPaging
    ? Math.ceil(visibleSorted.length / TABLE_PAGE_SIZE)
    : 1;
  const rawPage = parseInt(search.page ?? "1", 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.min(rawPage, totalPages) : 1;
  const tableSlice = tableNeedsPaging
    ? visibleSorted.slice((page - 1) * TABLE_PAGE_SIZE, page * TABLE_PAGE_SIZE)
    : visibleSorted;
  // Numbered notes for the rows on this page: blank or impossible fields
  // as the filing prints them, and a person's decisions.
  const rowNotes = numberNotes(tableSlice);

  // "New on Open Cabinet" banner, driven by lastIngestedDate (pipeline
  // signal), not the OGE post date. Stays up for 14 days. Also pulls in the
  // number of new transactions added on the latest ingest if available, so
  // the banner can say "+3,627 trades added" instead of conflating it with
  // the cumulative total.
  const ogeFilingDate = official.mostRecentFilingDate;
  // "Last filing" on the page counts annual and termination reports too;
  // mostRecentFilingDate stays the 278-T date the banner and digest use.
  const lastPostedDate = (official.sourceFilings ?? []).reduce(
    (latest, f) => (f.date > latest ? f.date : latest),
    ogeFilingDate
  );
  const ingestedDate = official.lastIngestedDate;
  const newCount = official.lastIngestedNewCount ?? 0;
  const addedUrls = new Set(
    (official.lastIngestedTrades ?? []).filter(isPeriodicRow).map((t) => t.sourceUrl).filter(Boolean)
  );
  const addedDates = [...new Set((official.sourceFilings ?? [])
    .filter((f) => f.url && addedUrls.has(f.url)).map((f) => f.date))].sort();
  const addedReports = addedUrls.size > 1 ? `${addedUrls.size} 278-T reports` : "a 278-T";
  const postedDates = (addedDates.length ? addedDates : [ogeFilingDate]).map((d) => formatDate(d)).join(", ");
  const indexDate = new Date(index.lastUpdated + "T00:00:00");
  const recentCutoffStr = new Date(
    indexDate.getTime() - 14 * 24 * 60 * 60 * 1000
  )
    .toISOString()
    .split("T")[0];
  const isRecentlyIngested = ingestedDate
    ? ingestedDate >= recentCutoffStr
    : false;
  // First-appearance = the ingest delta equals the whole transaction list,
  // meaning we just published this official for the first time. That's a
  // bigger story than an additive filing on an existing page.
  const isFirstAppearance =
    isRecentlyIngested && newCount > 0 && newCount === transactions.length;

  /**
   * Person + Dataset markup for the page.
   *
   * These pages are the site's front door — search sends most visitors
   * straight to an official rather than the homepage — but the only
   * structured data was a single WebSite object at the root. Naming the
   * person as an entity, and the trade record as a Dataset, is what lets a
   * search engine connect this page to the official it is about and lets it
   * surface in Google Dataset Search.
   */
  const personJsonLd = {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    mainEntity: {
      "@type": "Person",
      name: displayName(official.name),
      jobTitle: official.title,
      worksFor: { "@type": "GovernmentOrganization", name: official.agency },
      url: `${SITE_ORIGIN}/officials/${official.slug}`,
    },
    about: {
      "@type": "Dataset",
      name: `${displayName(official.name)} financial disclosure transactions`,
      description: `Stock and asset transactions reported by ${displayName(official.name)}, ${official.title}, in periodic transaction reports${
        annualLaneCount > 0 ? " and annual or termination reports" : ""
      } filed with the U.S. Office of Government Ethics.`,
      // Google's Dataset validator only accepts plain Organization/Person for
      // creator — GovernmentOrganization (a valid schema.org subtype) gets
      // flagged as "invalid object type" in Search Console.
      creator: { "@type": "Organization", name: "U.S. Office of Government Ethics", url: "https://www.oge.gov" },
      isAccessibleForFree: true,
      license: "https://www.usa.gov/government-works",
      variableMeasured: ["transaction date", "asset", "transaction type", "reported amount range", "late-filing flag"],
      distribution: [
        { "@type": "DataDownload", encodingFormat: "text/csv", contentUrl: `${SITE_ORIGIN}/download` },
      ],
    },
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-16">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(personJsonLd) }}
      />
      <Link
        href="/"
        className="text-sm text-neutral-400 hover:text-neutral-600 transition-colors"
      >
        ← Back to directory
      </Link>

      {isRecentlyIngested && (
        <div className="mt-4 bg-neutral-900 text-white px-4 py-3 text-sm flex items-start gap-3">
          <span
            className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 shrink-0 mt-0.5 ${
              isFirstAppearance
                ? "bg-amber-300 text-neutral-900"
                : "bg-white text-neutral-900"
            }`}
          >
            {isFirstAppearance ? "New official" : addedUrls.size > 1 ? "New filings" : "New filing"}
          </span>
          <span className="text-neutral-300">
            {isFirstAppearance ? (
              <>
                <span className="text-white font-medium">
                  {displayName(official.name)} is new on Open Cabinet.
                </span>{" "}
                We added {newCount.toLocaleString()} trade
                {newCount === 1 ? "" : "s"} from {addedReports} posted by OGE on{" "}
                {postedDates} (added {formatDate(ingestedDate!)}).
              </>
            ) : newCount > 0 ? (
              <>
                <span className="text-white font-medium">
                  +{newCount.toLocaleString()} new trade
                  {newCount === 1 ? "" : "s"}
                </span>{" "}
                for {displayName(official.name)} from {addedReports} posted by OGE on{" "}
                {postedDates} (added {formatDate(ingestedDate!)}).
              </>
            ) : (
              <>
                {displayName(official.name)}&rsquo;s page was updated on{" "}
                {formatDate(ingestedDate!)}, based on a 278-T filed with OGE on{" "}
                {formatDate(ogeFilingDate)}.
              </>
            )}
            {" "}Officials have 30 to 45 days to report each covered trade, so
            transaction dates can be earlier than the filing date.
          </span>
        </div>
      )}

      {official.formerOfficial && (
        <div className="mb-6 border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {displayName(official.name)} served in a prior administration and is not
          part of the current executive branch. These disclosure records are retained
          for reference and are excluded from Open Cabinet&rsquo;s current-roster totals.
        </div>
      )}

      <header className="mt-6 mb-12 flex items-start gap-4">
        <OfficialAvatar
          name={official.name}
          slug={official.slug}
          party={official.party}
          size={72}
        />
        <div className="min-w-0 flex-1">
          <h1 className="font-[family-name:var(--font-source-serif)] text-4xl text-neutral-900 mb-2">
            {displayName(official.name)}
          </h1>
          <p className="text-neutral-500">
            {official.departedDate && (
              <>
                <span className="text-xs uppercase tracking-wider text-amber-700 font-medium mr-2">
                  Former official
                </span>
                <span className="text-xs text-neutral-400 mr-2">
                  Departed {formatDate(official.departedDate)}
                </span>
              </>
            )}
            {official.title} · {official.agency}
          </p>
        </div>
      </header>

      {official.summary && (
        <div className="border-l-2 border-neutral-200 pl-4 mb-10">
          <p className="text-sm text-neutral-600 leading-relaxed">{official.summary}</p>
          {summaryStaleDate && (
            <p className="mt-2 text-xs text-amber-700">
              This summary was written before filings added on{" "}
              {formatDate(summaryStaleDate)}
              {annualLaneCount > 0 && ", including rows read from the annual or termination report,"}
              {" "}and has not yet been updated. The table below is current.
            </p>
          )}
          {official.summarySource === "template" && (
            <p className="mt-1 text-xs text-neutral-400">Generated from the counts, not written prose.</p>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-x-8 gap-y-2 text-sm text-neutral-500 border-b border-neutral-200 pb-6 mb-10">
        <div>
          <span className="text-lg font-semibold text-neutral-900 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1">
            {totalTrades.toLocaleString()}
          </span>
          trades
          {annualLaneCount > 0 && (
            <span className="text-xs text-neutral-400 ml-1">
              (of which {annualLaneCount.toLocaleString()} from {laneNoun})
            </span>
          )}
        </div>
        <div>
          <span className="text-lg font-semibold text-red-700 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1">
            {sells.toLocaleString()}
          </span>
          {sells === 1 ? "sale" : "sales"}
        </div>
        <div>
          <span className="text-lg font-semibold text-emerald-700 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1">
            {buys.toLocaleString()}
          </span>
          {buys === 1 ? "purchase" : "purchases"}
        </div>
        <div>
          <span className="text-lg font-semibold text-neutral-900 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1">
            ~{formatCompactCurrency(totalValue)}
          </span>
          trade volume (est.)
        </div>
        {lateFilings > 0 && (
          <div>
            <span className="text-lg font-semibold text-amber-700 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1">
              {lateFilings.toLocaleString()}
            </span>
            late {lateFilings === 1 ? "filing" : "filings"}
            {(HIGH_VOLUME || annualLaneCount > 0) && lateScope.periodic > 0 && (
              <span className="text-xs text-neutral-400 ml-1">
                ({lateScope.latePct}% of 278-T trades)
              </span>
            )}
          </div>
        )}
        {HIGH_VOLUME && (
          <>
            <div>
              <span className="text-lg font-semibold text-neutral-900 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1">
                {Math.round(tradesPerWeek)}
              </span>
              trades/week avg
            </div>
            {peakDay && peakDay[1] >= 50 && (
              <div>
                <span className="text-lg font-semibold text-neutral-900 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1">
                  {peakDay[1]}
                </span>
                trades on {formatDate(peakDay[0])}
              </div>
            )}
            {daysWithHundredPlus > 0 && (
              <div>
                <span className="text-lg font-semibold text-neutral-900 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1">
                  {daysWithHundredPlus}
                </span>
                day{daysWithHundredPlus === 1 ? "" : "s"} with 100+ trades
              </div>
            )}
          </>
        )}
        <div className="text-neutral-400">
          {formatDate(earliest.toISOString().split("T")[0])} –{" "}
          {formatDate(latest.toISOString().split("T")[0])}
        </div>
      </div>
      <UnderReviewNote count={underReviewCount} />
      {historicalCount > 0 && (
        <p className="mb-3 text-sm text-neutral-600">
          {historicalCount} transactions from prior-administration reports are retained
          as history in the table. They are excluded from current totals and charts.
        </p>
      )}
      {!official.formerOfficial && preTermCount > 0 && (
        <p className="mb-3 text-sm text-neutral-600">
          {preTermCount} trades occurred before January 20, 2025 and were disclosed
          in second-term reports. They remain included and are labeled in the table.
        </p>
      )}
      <p className="text-xs text-neutral-400 mb-2">
        Last filing: {formatDate(lastPostedDate)}
        <span className="text-neutral-300 mx-1.5">|</span>
        Transactions: {formatDate(earliest.toISOString().split("T")[0])} – {formatDate(latest.toISOString().split("T")[0])}
      </p>
      {feePayments.length > 0 && (
        <div className="bg-stone-50 border border-neutral-200 px-4 py-3 mb-6 text-sm text-neutral-600">
          <span className="font-medium text-neutral-900">
            {feePayments.every((p) => p.outcome === "waived")
              ? "Late-filing fee waived."
              : feePayments.every((p) => p.outcome === "paid")
              ? "Late-filing fee paid."
              : "Late-filing fee outcomes on record."}
          </span>{" "}
          OGE reviewer notes on{" "}
          {feePayments.length === 1
            ? "one of these filings record"
            : `${feePayments.length} of these filings record`}{" "}
          {feePayments.every((p) => p.outcome === "waived")
            ? "that the STOCK Act's $200-per-report late fee was waived"
            : feePayments.every((p) => p.outcome === "paid")
            ? "payment of the STOCK Act's $200-per-report late fee"
            : "outcomes of the STOCK Act's $200-per-report late fee"}
          :{" "}
          {feePayments.map((p, i) => (
            <span key={p.pdfFile}>
              {i > 0 && "; "}
              {p.pdfUrl ? (
                <a
                  href={p.pdfUrl}
                  className="underline hover:text-neutral-900"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {"\""}{p.annotationCleaned}{"\""}
                </a>
              ) : (
                <>{"\""}{p.annotationCleaned}{"\""}</>
              )}
            </span>
          ))}
          .
          {feePayments.some((p) => p.outcome === "paid") &&
            " The amount paid is not disclosed in the filing."}
        </div>
      )}
      {(official.sourceFilings?.length ?? 0) > 1 && (
        <p className="text-xs text-neutral-400 mb-10">
          This total aggregates every source filing listed below. Public
          trackers focused on a single disclosure may report smaller counts for
          the same official.
        </p>
      )}
      {HIGH_VOLUME && (
        <p className="text-xs text-neutral-400 mb-10">
          Trade-value totals (e.g. on the dashboard) sum the midpoints of OGE
          disclosure ranges, not exact amounts. Federal law requires only
          ranges. Treat all dollar estimates as range midpoints.
        </p>
      )}

      {buys === 0 && sells > 0 && (
        <p className="text-xs text-neutral-400 mb-6">
          The counted trades include sales and no purchases. This is the pattern you would
          expect from an official liquidating positions to comply with an
          ethics agreement, but Open Cabinet does not yet ingest the
          entry-disclosure baseline (Nominee 278) needed to confirm which
          holdings have been fully divested.
        </p>
      )}
      {sells === 0 && buys > 0 && (
        <p className="text-xs text-neutral-400 mb-6">
          The counted trades include purchases and no sales.
        </p>
      )}

      <div className="mb-8">
        <AlertSignupForm
          sourcePage="official-profile"
          officialSlug={official.slug}
          officialName={displayName(official.name)}
          title={`Get ${displayName(official.name)} filing alerts`}
          description={`Get an email when Open Cabinet publishes an important update to ${displayName(official.name)}'s disclosure record.`}
        />
      </div>

      <section className="mb-6">
        <div className="flex items-baseline justify-between mb-3 gap-4 flex-wrap">
          <div>
            <h2 className="text-xs uppercase tracking-wider text-neutral-500">
              {chartView === "bars" ? "Trades by month" : "Transaction timeline"}
            </h2>
            <p className="text-xs text-neutral-400 mt-1">
              {chartView === "bars"
                ? "Click any month to zoom in. Sales above midline, purchases below. Amber tick = month with late-filed trades."
                : "One mark per disclosed trade, sized by reported amount range. Circle = sale, square = purchase."}
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {totalTrades > 0 && (
              <ViewToggle
                selected={chartView}
                defaultView={HIGH_VOLUME ? "bars" : "dots"}
              />
            )}
            <RangeFilter selected={range} />
          </div>
        </div>
        {chartView === "bars" || dotsOverCap ? (
          <>
            {dotsOverCap && (
              <p className="text-xs text-neutral-500 mb-2">
                {dotRows.length.toLocaleString()} trades match; the every-trade view
                draws up to {DOT_ROW_CAP.toLocaleString()}. Showing trades by month
                instead. Click a month, or filter by source, to see individual trades.
              </p>
            )}
            <MonthlyBars
              summary={monthlySummary}
              selectedMonth={monthFilter}
              clickToZoom
            />
          </>
        ) : (
          <TransactionTimeline
            transactions={dotRows.map(chartRow)}
            careerEvents={getCareerEvents(official)}
          />
        )}
      </section>

      <AiUseNote className="mb-3" />
      <TransactionFilters
        type={typeFilter}
        monthKey={monthFilter}
        monthLabel={monthLabel}
        totalCount={transactions.length}
        filteredCount={visibleTransactions.length}
        source={sourceFilter}
        showSource={annualLaneCount > 0}
        laneLabel={laneLabel}
      />

      <div id="trades" className="scroll-mt-4">
        {tableNeedsPaging && (
          <Pagination
            page={page}
            totalPages={totalPages}
            perPage={TABLE_PAGE_SIZE}
            totalCount={visibleSorted.length}
            basePath={`/officials/${slug}`}
            searchParams={{
              range,
              type: typeFilter === "all" ? undefined : typeFilter,
              month: monthFilter ?? undefined,
              source: sourceFilter === "all" ? undefined : sourceFilter,
            }}
          />
        )}
      </div>
      <div className="overflow-x-auto -mx-4 px-4">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-neutral-900 text-xs uppercase tracking-wider text-neutral-500">
              <th className="pb-2 pr-4 font-medium">Date</th>
              <th className="pb-2 pr-4 font-medium">Description</th>
              <th className="pb-2 pr-4 font-medium hidden sm:table-cell">
                Ticker
              </th>
              <th className="pb-2 pr-4 font-medium">Type</th>
              <th className="pb-2 pr-4 font-medium text-right">Amount</th>
              <th
                className="pb-2 pr-4 font-medium hidden md:table-cell"
                title="The 278-T's own column: was notification of the trade received more than 30 days before filing. An annual report has no such column."
              >
                Late
              </th>
              <th
                className="pb-2 pr-4 font-medium text-right hidden md:table-cell"
                title="When OGE posted the filing that disclosed this trade, and how many days after the trade that was"
              >
                Disclosed
              </th>
              <th
                className="pb-2 font-medium text-right hidden md:table-cell"
                title="The form that disclosed the row, its physical PDF page and printed row number where known"
              >
                Source
              </th>
            </tr>
          </thead>
          <tbody>
            {tableSlice.map((tx, i) => {
              const rowVerification = verificationByTransaction.get(tx) ?? null;
              const notes = rowNotes.byRow.get(tx);
              const sourceFiling = getSourceFilingForTransaction(
                tx,
                official.sourceFilings
              );
              const kind = sourceKindOf(tx);
              const periodic = kind === "278-T";
              const status = periodicStatusOf(tx);
              const evidence = evidenceStripPath(slug, tx);
              // The "before second term" scope label and the lane's
              // "Dated before taking office" label say the same thing; the
              // lane's own label wins on its rows.
              const scopeLabel =
                !official.formerOfficial && !(status === "pre-service") ? transactionScopeLabel(tx) : null;
              const sourceText = [
                SOURCE_KIND_SHORT[kind],
                tx.sourcePage != null ? `p.${tx.sourcePage}` : null,
                tx.sourceRow != null ? `#${tx.sourceRow}` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              const sourceHref =
                sourceFiling?.url && tx.sourcePage != null
                  ? `${sourceFiling.url}#page=${tx.sourcePage}`
                  : sourceFiling?.url ?? null;
              return (
              <Fragment key={`${tx.date}-${tx.description}-${i}`}>
              <tr
                className={`border-b border-neutral-100 ${
                  rowVerification?.score === 0
                    ? "bg-amber-50"
                    : i % 2 === 1 ? "bg-neutral-50/60" : ""
                }`}
              >
                <td className="py-2.5 pr-4 tabular-nums text-neutral-500 whitespace-nowrap">
                  {tx.date ? formatDate(tx.date) : "N/A"}
                  {scopeLabel && (
                    <span className="block text-xs text-neutral-500 whitespace-normal">
                      {scopeLabel}
                    </span>
                  )}
                  <NoteMark numbers={marksFor(notes, "date")} />
                </td>
                <td className="py-2.5 pr-4 text-neutral-900">
                  {tx.description}
                  {(() => {
                    const a = assetByTransaction.get(tx);
                    return a && a.instrumentType !== "common_stock" && a.instrumentType !== "unknown" ? (
                      <span className="ml-2 text-[11px] text-neutral-500 whitespace-nowrap" title={a.issuerLabel ?? INSTRUMENT_LABEL[a.instrumentType]}>
                        {INSTRUMENT_LABEL[a.instrumentType]}
                      </span>
                    ) : null;
                  })()}
                  {tx.lateFilingFlag && (
                    <span className="ml-2 text-xs text-amber-700 font-medium uppercase md:hidden">
                      Late
                    </span>
                  )}
                  {!periodic && (
                    // Annual-report lane. Muted, no colour: the sub-label
                    // says where the row stands with the periodic-report
                    // rule, not what to think of the filer.
                    <span
                      className="block mt-0.5 text-[11px] text-neutral-500"
                      title={PERIODIC_STATUS_EXPLANATION[status]}
                    >
                      {PERIODIC_STATUS_LABEL[status]}
                      {tx.accountLabel && (
                        <span className="text-neutral-400"> · {tx.accountLabel}</span>
                      )}
                    </span>
                  )}
                  <NoteMark numbers={marksFor(notes, "row")} />
                  <VerificationMarker verification={rowVerification} />
                  {evidence && (
                    // The toggle only. The strip itself is the next table
                    // row (full table width), shown by the :has() rule in
                    // globals.css while this <details> is open: no script,
                    // and closed by default so the table stays a table.
                    <details data-evidence className="mt-1 text-xs text-neutral-500">
                      <summary className="cursor-pointer inline-block underline decoration-dotted underline-offset-2 hover:text-neutral-900">
                        Evidence
                      </summary>
                    </details>
                  )}
                  {/* Below md the Source column is off-screen inside the
                      scroll wrapper; the same string sits under the
                      description instead. */}
                  {sourceHref && (
                    <a
                      href={sourceHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="md:hidden block mt-0.5 text-[11px] font-[family-name:var(--font-dm-mono)] tabular-nums text-neutral-500 underline underline-offset-2 decoration-neutral-200"
                    >
                      {sourceText}
                    </a>
                  )}
                </td>
                <td className="py-2.5 pr-4 font-[family-name:var(--font-dm-mono)] text-neutral-500 hidden sm:table-cell">
                  {(() => {
                    // Same rule as the company pages: the lane's top-tier
                    // ticker with the name gate agreed, linked. A symbol the
                    // filing printed that no list corroborates is shown as
                    // printed, unlinked, so the page never contradicts /companies.
                    const shown = publicTicker(assetByTransaction.get(tx), rowVerification?.gates?.name);
                    if (shown) return <Link href={`/companies/${shown.toLowerCase()}`} className="hover:underline text-neutral-700">{shown}</Link>;
                    if (tx.ticker) return <span title="Printed in the filing; no reference list corroborates it, so it has no company page">{tx.ticker}</span>;
                    return <span className="text-neutral-300">—</span>;
                  })()}
                </td>
                <td className="py-2.5 pr-4 whitespace-nowrap">
                  <span
                    className={
                      isSale(tx.type)
                        ? "text-red-700"
                        : tx.type === "Purchase"
                          ? "text-emerald-700"
                          : "text-neutral-600"
                    }
                  >
                    {tx.type}
                  </span>
                  <NoteMark numbers={marksFor(notes, "type")} />
                </td>
                <td className="py-2.5 pr-4 text-right tabular-nums font-[family-name:var(--font-dm-mono)] text-neutral-600 whitespace-nowrap">
                  {tx.amount ? amountRangeLabel(tx.amount) : "No range stated"}
                  <NoteMark numbers={marksFor(notes, "amount")} />
                </td>
                <td className="py-2.5 pr-4 text-xs hidden md:table-cell">
                  {periodic ? (
                    tx.lateFilingFlag ? (
                      <span className="text-amber-700 font-medium uppercase">Late</span>
                    ) : null
                  ) : (
                    <span className="text-neutral-300" title="The annual report has no late-notification column">
                      —
                    </span>
                  )}
                </td>
                <td className="py-2.5 pr-4 text-right tabular-nums text-neutral-500 whitespace-nowrap hidden md:table-cell">
                  {(() => {
                    if (!sourceFiling) return <span className="text-neutral-300">—</span>;
                    const lag = tx.date ? disclosureLagDays(tx.date, sourceFiling.date) : null;
                    return (
                      <span
                        title={`Posted to OGE ${formatDate(sourceFiling.date)}${
                          lag !== null ? `, ${lag} days after the trade` : ""
                        }${periodic ? "" : ". An annual report is filed once a year, so this lag is expected"}`}
                      >
                        {formatDate(sourceFiling.date)}
                        {lag !== null && (
                          <span
                            className={`ml-1.5 text-xs ${
                              // The 45-day amber applies to rows a 278-T
                              // should have covered; an annual report is
                              // filed once a year, so its lag is expected.
                              lag > 45 && periodic ? "text-amber-700" : "text-neutral-400"
                            }`}
                          >
                            {lag}d
                          </span>
                        )}
                      </span>
                    );
                  })()}
                </td>
                <td className="py-2.5 text-right whitespace-nowrap hidden md:table-cell">
                  <SourceAvailabilityNote url={sourceFiling?.url} />
                  {sourceHref ? (
                    // Form, physical page and printed row number, the whole
                    // cell a link into the PDF at that page.
                    <a
                      href={sourceHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`${sourceFiling?.label} posted ${formatDate(sourceFiling!.date)}${
                        tx.sourcePage != null ? `, page ${tx.sourcePage}` : ""
                      }${tx.sourceRow != null ? `, printed row ${tx.sourceRow}` : ""}`}
                      className="text-xs font-[family-name:var(--font-dm-mono)] tabular-nums text-neutral-500 hover:text-neutral-900 underline underline-offset-2 decoration-neutral-200 hover:decoration-neutral-900"
                    >
                      {sourceText}
                    </a>
                  ) : sourceFiling ? (
                    <span
                      title={`${sourceFiling.label} filed ${formatDate(sourceFiling.date)} is not currently downloadable from OGE`}
                      className="text-xs text-neutral-300"
                    >
                      No PDF
                    </span>
                  ) : (
                    <span className="text-xs text-neutral-300">No PDF</span>
                  )}
                </td>
              </tr>
              {evidence && (
                // The strip: a full-page-width band cropped at 2x. It spans
                // the table; below md the box is pinned to the wrapper's
                // visible width and the image keeps a readable height and
                // scrolls sideways inside it. Tapping opens the PDF page.
                <tr data-evidence-panel className="hidden border-b border-neutral-100 bg-stone-50">
                  <td colSpan={8} className="py-2 pr-4">
                    <div className="sticky left-0 w-[calc(100vw-2rem)] md:w-auto max-w-full">
                      <a
                        href={sourceHref ?? undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open the report at this page"
                        className="block overflow-x-auto"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element -- a static PNG rendered at 2x; next/image would re-encode it */}
                        <img
                          src={evidence}
                          alt={`Row ${tx.sourceRow} of page ${tx.sourcePage} of the report, as printed`}
                          className="block h-12 w-auto max-w-none md:h-auto md:w-full md:max-w-full border border-neutral-200 bg-white"
                          loading="lazy"
                        />
                      </a>
                      <span className="block mt-1 text-xs text-neutral-400">
                        Page {tx.sourcePage}, row {tx.sourceRow}, cropped from the OGE PDF at 2x.
                        Tap the image to open the report at that page.
                      </span>
                    </div>
                  </td>
                </tr>
              )}
              </Fragment>
              );
            })}
          </tbody>
        </table>
        <RowNotesList notes={rowNotes.list} />
      </div>
      {tableNeedsPaging && (
        <Pagination
          page={page}
          totalPages={totalPages}
          perPage={TABLE_PAGE_SIZE}
          totalCount={visibleSorted.length}
          basePath={`/officials/${slug}`}
          searchParams={{
            range,
            type: typeFilter === "all" ? undefined : typeFilter,
            month: monthFilter ?? undefined,
            source: sourceFilter === "all" ? undefined : sourceFilter,
          }}
        />
      )}

      {currentSourceDocs && <SourceDocuments data={currentSourceDocs} />}

      {divestiture && promiseEvidence && (
        <DivestitureLedger data={divestiture} evidence={promiseEvidence} />
      )}

      {news.length > 0 && (
        <section className="mt-12 bg-stone-50 -mx-4 px-4 py-8">
          <div className="mx-auto max-w-5xl">
            <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900 mb-1">
              In the News
            </h2>
            <p className="text-sm text-neutral-500 mb-1">
              Published reporting on {displayName(official.name)}{"'"}s financial
              disclosures from major outlets.
            </p>
            <p className="text-xs text-neutral-400 mb-6">
              AI-assisted search across major outlets.
            </p>
            <div className="space-y-4">
              {news.map((item) => (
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
                  </div>
                  <p className="text-neutral-500 mt-1">{item.relevance}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Source filings */}
      {official.sourceFilings && official.sourceFilings.length > 0 && (
        <section className="mt-12 border-t border-neutral-200 pt-8">
          <h2 className="text-xs uppercase tracking-wider text-neutral-500 font-medium mb-4">
            Source filings
          </h2>
          <p className="text-xs text-neutral-400 mb-3">
            Original PDFs from the U.S. Office of Government Ethics. These are
            the documents Open Cabinet parses.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {official.sourceFilings.map((filing) =>
              filing.url ? (
                <a
                  key={filing.url ?? `${filing.date}-${filing.label}`}
                  href={filing.url}
                  className="border border-neutral-200 px-3 py-2 text-sm hover:bg-neutral-50 transition-colors flex items-center justify-between"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span>
                    <span className="text-neutral-900 font-medium">
                      {filing.label}
                    </span>
                    <span className="text-neutral-400 ml-2">{filing.date}</span>
                  </span>
                  <span className="text-neutral-300 text-xs">PDF</span>
                </a>
              ) : (
                <div
                  key={filing.url ?? `${filing.date}-${filing.label}`}
                  className="border border-neutral-200 px-3 py-2 text-sm flex items-center justify-between text-neutral-500"
                >
                  <span>
                    <span className="text-neutral-900 font-medium">
                      {filing.label}
                    </span>
                    <span className="text-neutral-400 ml-2">{filing.date}</span>
                  </span>
                  <span className="text-neutral-300 text-xs">Unavailable</span>
                </div>
              )
            )}
          </div>
        </section>
      )}

      <p className="text-xs text-neutral-400 mt-8">
        Source: U.S. Office of Government Ethics, {official.filingType}
        {annualLaneCount > 0 ? ` and ${laneNoun.replace(/^the /, "")} (OGE Form 278e, Part 7)` : ""}. Asset
        values and transaction amounts are reported in ranges as required by
        federal law.{" "}
        <a
          href="https://extapps2.oge.gov/201/Presiden.nsf"
          className="underline hover:text-neutral-600"
          target="_blank"
          rel="noopener noreferrer"
        >
          View original filings
        </a>
      </p>
    </div>
  );
}
