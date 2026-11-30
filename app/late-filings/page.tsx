import type { Metadata } from "next";
import { getAllOfficials, officialForTotals } from "@/lib/data";
import UnderReviewNote from "../components/under-review-note";
import AiUseNote from "../components/ai-use-note";
import { getFeePayments } from "@/lib/fee-payments";
import { displayName, formatDate } from "@/lib/format";
import { lateStats, periodicFilings, periodicRows } from "@/lib/source-lane";
import Link from "next/link";

/**
 * Title carries the search terms, not just the section name.
 *
 * This page computes late-filing rates for the executive branch, and "Late Filings"
 * matched none of the language a reader would actually type. The ticker
 * pages already do this well ("NVDA: Who in Government Trades This Stock").
 */
export const metadata: Metadata = {
  alternates: { canonical: "/late-filings" },
  title: "Late-Filed Stock Trades by Executive Branch Officials",
  description:
    "Which Trump administration officials certified on their own 278-T filings that stock trades were reported late, how the 30-day rule works, and what the law actually does about it.",
};

function isSale(type: string): boolean {
  return type === "Sale" || type === "Sale (Partial)" || type === "Sale (Full)";
}

export default async function LateFilingsPage() {
  const officials = (await getAllOfficials()).map(officialForTotals);
  const underReviewCount = officials.reduce((sum, o) => sum + o.underReviewCount, 0);
  const feePayments = await getFeePayments();

  // Calculate late filing stats per official
  const officialStats = officials
    .reduce<
      {
        name: string;
        slug: string;
        title: string;
        agency: string;
        total: number;
        late: number;
        lateRate: number;
        lateSales: number;
        latePurchases: number;
        earliest: string;
        latest: string;
      }[]
    >((stats, o) => {
      // Rates are over 278-T rows only; a row from an annual report has no
      // late column and would only dilute the denominator (lib/source-lane.ts).
      const periodic = periodicRows(o.transactions);
      const total = periodic.length;
      let late = 0;
      let lateSales = 0;
      let latePurchases = 0;
      const lateDates: string[] = [];
      for (const t of periodic) {
        if (!t.lateFilingFlag) continue;
        late += 1;
        if (isSale(t.type)) lateSales += 1;
        if (t.type === "Purchase") latePurchases += 1;
        if (t.date) lateDates.push(t.date);
      }
      const lateRate = total > 0 ? (late / total) * 100 : 0;
      lateDates.sort();

      if (late === 0) return stats;
      stats.push({
        name: o.name,
        slug: o.slug,
        title: o.title,
        agency: o.agency,
        total,
        late,
        lateRate,
        lateSales,
        latePurchases,
        earliest: lateDates[0] || "",
        latest: lateDates[lateDates.length - 1] || "",
      });
      return stats;
    }, [])
    .sort((a, b) => b.late - a.late);

  const totalLate = officialStats.reduce((sum, o) => sum + o.late, 0);
  const totalTransactions = officials.reduce(
    (sum, o) => sum + periodicRows(o.transactions).length,
    0
  );
  const annualLaneCount = officials.reduce((sum, o) => sum + lateStats(o.transactions).annualLane, 0);
  const overallRate = totalTransactions > 0 ? ((totalLate / totalTransactions) * 100).toFixed(1) : "0.0";
  const officialsWithLate = officialStats.length;

  // Find officials with 100% late rate
  const allLate = officialStats.filter((o) => o.lateRate === 100);
  // Find officials with >50% late rate
  const mostlyLate = officialStats.filter(
    (o) => o.lateRate > 50 && o.lateRate < 100
  );

  // The $200 fee is charged per report, not per transaction, so the maximum
  // possible fee exposure is report count x $200. Trump's report count makes
  // the flat-fee math concrete against thousands of late-flagged trades.
  const trump = officials.find((o) => o.slug === "trump-donald-j");
  // The fee is per 278-T report; an annual report is not one of them.
  const trumpFeeNotes = feePayments.filter((f) => f.officialSlug === "trump-donald-j" && f.outcome === "paid").length;
  const trumpReports = periodicFilings(trump?.sourceFilings ?? []).filter((f) =>
    (trump?.transactions ?? []).some((t) => t.sourceUrl === f.url && t.lateFilingFlag)
  ).length;
  const trumpLate = trump ? lateStats(trump.transactions).late : 0;

  return (
    <div className="mx-auto max-w-5xl px-4 py-16">
      <header className="mb-12">
        <h1 className="font-[family-name:var(--font-source-serif)] text-4xl md:text-5xl text-neutral-900 mb-4 leading-tight">
          Late filings
        </h1>
        <p className="text-neutral-500 max-w-xl leading-relaxed">
          The{" "}
          <a href="https://www.law.cornell.edu/uscode/text/5/13105" className="underline hover:text-neutral-900" target="_blank" rel="noopener noreferrer">
            STOCK Act
          </a>{" "}
          requires officials to disclose stock trades within 30 days of
          learning of them &mdash; never more than 45 days after the trade
          itself. When that deadline passes, the filing is late. A{" "}
          <a href="https://www.law.cornell.edu/uscode/text/5/13106" className="underline hover:text-neutral-900" target="_blank" rel="noopener noreferrer">
            $200 fee
          </a>{" "}
          applies only once a report runs more than 30 days past due, and the
          filer{"'"}s own agency can waive it.
        </p>
      </header>

      {/* How the system works */}
      <section className="mb-12 bg-stone-50 -mx-4 px-4 py-8">
        <div className="mx-auto max-w-5xl">
          <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900 mb-4">
            How the system works
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 text-sm text-neutral-600">
            <div>
              <div className="font-medium text-neutral-900 mb-1">
                Two clocks
              </div>
              <p>
                A 278-T is due 30 days after the official is notified of a
                trade &mdash; a broker confirmation, a statement &mdash; and
                never later than 45 days after the trade itself (
                <a href="https://www.law.cornell.edu/uscode/text/5/13105" className="underline hover:text-neutral-900" target="_blank" rel="noopener noreferrer">
                  5 U.S.C. Section 13105(l)
                </a>
                ). Whichever deadline comes first governs. Past it, the filing
                is late.
              </p>
            </div>
            <div>
              <div className="font-medium text-neutral-900 mb-1">
                The self-certification
              </div>
              <p>
                Each{" "}
                <a href="https://www.oge.gov/web/OGE.nsf/0/78E3B27A68F437DC852585B6005A23E9/$FILE/OGE%20Form%20278-T%20Dec%202023.pdf" className="underline hover:text-neutral-900" target="_blank" rel="noopener noreferrer">
                  278-T form
                </a>{" "}
                has a column asking whether notification of the trade was
                received more than 30 days ago. A {"\""}Yes{"\""}{" "}means the
                official certified they learned of the trade more than 30 days
                before reporting it &mdash; the form{"'"}s own late-disclosure
                marker. Open Cabinet repeats that certification; it computes
                nothing.
              </p>
            </div>
            <div>
              <div className="font-medium text-neutral-900 mb-1">
                The $200 fee
              </div>
              <p>
                Under{" "}
                <a href="https://www.law.cornell.edu/uscode/text/5/13106" className="underline hover:text-neutral-900" target="_blank" rel="noopener noreferrer">
                  5 U.S.C. Section 13106(d)
                </a>
                , a report filed more than 30 days past its deadline carries a
                $200 fee &mdash; once per report, not per transaction, and
                flat no matter how late. A report a year overdue costs the
                same as one 31 days overdue. The filer{"'"}s agency collects
                the fee and can waive it for {"\""}extraordinary
                circumstances.{"\""} Larger penalties exist only for knowing
                and willful violations, and require the Justice Department.
              </p>
            </div>
            <div>
              <div className="font-medium text-neutral-900 mb-1">
                How a good-faith filer can look late
              </div>
              <p>
                A late filing is not proof of wrongdoing. A slow broker can
                blow the 45-day cap through no fault of the filer. Amended
                reports re-list old trades. Agencies can extend deadlines by
                up to 90 days, and extensions are not visible in this data
                except where a filing carries an extension notice.
                Patterns across many trades tell the story &mdash; not any
                single flag.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Stats */}
      <div className="mb-12 border-b border-neutral-200 pb-6">
        <div className="flex flex-wrap gap-x-8 gap-y-2 text-sm text-neutral-500">
          <div>
            <span className="text-2xl font-semibold text-amber-700 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1.5">
              {totalLate.toLocaleString()}
            </span>
            late-filed transactions
          </div>
          <div>
            <span className="text-2xl font-semibold text-neutral-900 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1.5">
              {overallRate}%
            </span>
            of 278-T transactions
          </div>
          <div>
            <span className="text-2xl font-semibold text-neutral-900 font-[family-name:var(--font-dm-mono)] tabular-nums mr-1.5">
              {officialsWithLate}
            </span>
            officials with late-filed transactions
          </div>
        </div>
        <p className="text-xs text-neutral-400 mt-3">
          All counts come from the officials{"'"} own certifications on OGE
          Form 278-T.
          {annualLaneCount > 0 && (
            <>
              {" "}The {annualLaneCount.toLocaleString()} trades read from annual
              and termination reports are outside these rates: that form has no
              late-notification column.
            </>
          )}
        </p>
      </div>

      <UnderReviewNote count={underReviewCount} />
      <AiUseNote className="mb-8" />
      {/* Key findings */}
      <section className="mb-12 space-y-6">
        <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900">
          Key findings
        </h2>

        {allLate.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 px-4 py-3 text-sm">
            <div className="font-medium text-amber-900 mb-1">
              100% late filing rate
            </div>
            <p className="text-amber-800">
              {allLate.map((o) => displayName(o.name)).join(", ")}{" "}
              {allLate.length === 1 ? "disclosed" : "each disclosed"} every
              278-T transaction late, by their own certification. A filing
              extension can make a flagged report timely.{" "}
              {allLate.map((o) => `${displayName(o.name)}: ${o.late} of ${o.total}`).join("; ")}
              .
            </p>
          </div>
        )}

        {mostlyLate.length > 0 && (
          <div className="bg-stone-50 border border-neutral-200 px-4 py-3 text-sm">
            <div className="font-medium text-neutral-900 mb-1">
              Majority late ({">"}50%)
            </div>
            <p className="text-neutral-600">
              {mostlyLate
                .map(
                  (o) =>
                    `${displayName(o.name)}: ${o.lateRate.toFixed(0)}% (${o.late}/${o.total})`
                )
                .join("; ")}
            </p>
          </div>
        )}

        {trumpReports > 0 && trumpLate > 0 && (
          <div className="bg-stone-50 border border-neutral-200 px-4 py-3 text-sm">
            <div className="font-medium text-neutral-900 mb-1">
              The $200 question
            </div>
            <p className="text-neutral-600">
              Because the fee is charged per report, the math barely registers.
              President Trump{"'"}s {trumpLate.toLocaleString()} late-flagged
              trades arrived in {trumpReports}{" "}reports &mdash; a maximum
              possible exposure of ${(trumpReports * 200).toLocaleString()},
              before any waivers or extensions. He did pay: OGE reviewer notes
              on {trumpFeeNotes} of his reports say he paid late fees. The total amount is not disclosed.
            </p>
          </div>
        )}
      </section>

      {/* Officials table */}
      <section>
        <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900 mb-4">
          By official
        </h2>
        <div className="overflow-x-auto -mx-4 px-4">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-neutral-900 text-xs uppercase tracking-wider text-neutral-500">
                <th className="pb-2 pr-3 font-medium">Official</th>
                <th className="pb-2 pr-3 font-medium text-right">Late</th>
                <th className="pb-2 pr-3 font-medium text-right">Total</th>
                <th className="pb-2 pr-3 font-medium text-right">Rate</th>
                <th className="pb-2 pr-3 font-medium text-right hidden sm:table-cell">
                  Sales
                </th>
                <th className="pb-2 font-medium text-right hidden sm:table-cell">
                  Purchases
                </th>
              </tr>
            </thead>
            <tbody>
              {officialStats.map((o, i) => (
                <tr
                  key={o.slug}
                  className={`border-b border-neutral-100 hover:bg-neutral-100 transition-colors ${
                    i % 2 === 1 ? "bg-neutral-50/50" : ""
                  }`}
                >
                  <td className="py-2.5 pr-3">
                    <Link
                      href={`/officials/${o.slug}`}
                      className="text-neutral-900 hover:underline font-medium"
                    >
                      {displayName(o.name)}
                    </Link>
                    <div className="text-xs text-neutral-400 mt-0.5 hidden sm:block">
                      {o.title}
                    </div>
                  </td>
                  <td className="py-2.5 pr-3 text-right tabular-nums font-[family-name:var(--font-dm-mono)] text-amber-700 font-medium">
                    {o.late}
                  </td>
                  <td className="py-2.5 pr-3 text-right tabular-nums font-[family-name:var(--font-dm-mono)]">
                    {o.total}
                  </td>
                  <td className="py-2.5 pr-3 text-right tabular-nums">
                    <span
                      className={
                        o.lateRate === 100
                          ? "text-red-700 font-medium"
                          : o.lateRate > 50
                          ? "text-amber-700"
                          : "text-neutral-600"
                      }
                    >
                      {o.lateRate.toFixed(0)}%
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 text-right tabular-nums text-red-700 hidden sm:table-cell">
                    {o.lateSales || "0"}
                  </td>
                  <td className="py-2.5 text-right tabular-nums text-emerald-700 hidden sm:table-cell">
                    {o.latePurchases || "0"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* The enforcement record */}
      <section className="mt-12 bg-stone-50 -mx-4 px-4 py-8">
        <div className="mx-auto max-w-5xl">
          <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900 mb-4">
            The enforcement record
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 text-sm text-neutral-600">
            <div>
              <div className="font-medium text-neutral-900 mb-1">
                In Congress
              </div>
              <p>
                Business Insider{"'"}s{" "}
                <a href="https://www.businessinsider.com/conflicted-congress-key-findings-stock-act-violations-exposed-2021-12" className="underline hover:text-neutral-900" target="_blank" rel="noopener noreferrer">
                  Conflicted Congress investigation
                </a>{" "}
                identified at least 72 members of Congress violating the same
                deadline by 2022, and found the{" "}
                <a href="https://www.law.cornell.edu/uscode/text/5/13106" className="underline hover:text-neutral-900" target="_blank" rel="noopener noreferrer">
                  $200 fee
                </a>{" "}
                routinely waived by House and Senate ethics officials. No one
                has ever been criminally prosecuted for a STOCK Act disclosure
                violation.*
              </p>
              <p className="text-xs text-neutral-500 mt-2">
                *Sources:{" "}
                <a href="https://www.law.georgetown.edu/american-criminal-law-review/wp-content/uploads/sites/15/2021/05/58-0-Mesiya-Failures-of-the-Stock-Act-UPDATED.pdf" className="underline hover:text-neutral-700" target="_blank" rel="noopener noreferrer">
                  Georgetown Law (2021)
                </a>
                ;{" "}
                <a href="https://campaignlegal.org/update/stock-act-failed-effort-stop-insider-trading-congress" className="underline hover:text-neutral-700" target="_blank" rel="noopener noreferrer">
                  Campaign Legal Center
                </a>
                ;{" "}
                <a href="https://news.bloomberglaw.com/white-collar-and-criminal-law/hard-lessons-learned-after-a-decade-of-the-stock-act" className="underline hover:text-neutral-700" target="_blank" rel="noopener noreferrer">
                  Bloomberg Law (2022)
                </a>
              </p>
            </div>
            <div>
              <div className="font-medium text-neutral-900 mb-1">
                In the executive branch
              </div>
              <p>
                The only public traces of enforcement are notes on individual
                filings. OGE reviewer annotations on {trumpFeeNotes} of President
                Trump{"'"}s periodic reports say the filer paid late fees, with
                no dollar amount attached, and a note on one of Navy Secretary
                John Phelan{"'"}s reports records the fee being waived for an
                accidental omission. Beyond notations like these, no data
                exists on how often the fee is assessed, collected or waived.
                That gap is itself part of the story: enforcement, when it
                happens, happens mostly out of public view.
              </p>
            </div>
          </div>

          {feePayments.length > 0 && (
            <div className="mt-8">
              <h3 className="font-medium text-neutral-900 text-sm mb-3">
                Fee outcomes found so far
              </h3>
              <p className="text-xs text-neutral-500 mb-3 max-w-2xl">
                Each row is an OGE reviewer annotation found on a filing in
                Open Cabinet{"'"}s archive &mdash; payments and waivers alike.
                The list may be incomplete, because notes on scanned pages can
                be missed. No agency publishes fee statistics.
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-neutral-300 text-xs uppercase tracking-wider text-neutral-500">
                      <th className="pb-2 pr-3 font-medium">Official</th>
                      <th className="pb-2 pr-3 font-medium">Outcome</th>
                      <th className="pb-2 pr-3 font-medium">Filing</th>
                      <th className="pb-2 pr-3 font-medium">Reviewer note</th>
                      <th className="pb-2 font-medium">Noted</th>
                    </tr>
                  </thead>
                  <tbody>
                    {feePayments.map((p) => (
                      <tr
                        key={p.pdfFile}
                        className="border-b border-neutral-200/60"
                      >
                        <td className="py-2 pr-3">
                          {p.officialSlug ? (
                            <Link
                              href={`/officials/${p.officialSlug}`}
                              className="text-neutral-900 hover:underline font-medium"
                            >
                              {displayName(p.officialName)}
                            </Link>
                          ) : (
                            displayName(p.officialName)
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          <span
                            className={
                              p.outcome === "paid"
                                ? "text-amber-700 font-medium"
                                : "text-neutral-500"
                            }
                          >
                            {p.outcome === "paid" ? "Paid" : "Waived"}
                          </span>
                        </td>
                        <td className="py-2 pr-3 text-neutral-600">
                          {p.pdfUrl ? (
                            <a
                              href={p.pdfUrl}
                              className="underline hover:text-neutral-900"
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {p.filingLabel || p.pdfFile}
                            </a>
                          ) : (
                            p.filingLabel || p.pdfFile
                          )}
                        </td>
                        <td className="py-2 pr-3 text-neutral-600">
                          {p.annotationCleaned}
                        </td>
                        <td className="py-2 text-neutral-500 whitespace-nowrap">
                          {p.reviewerDate ? formatDate(p.reviewerDate) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </section>

      <p className="text-xs text-neutral-400 mt-8">
        Source: U.S. Office of Government Ethics, 278-T Periodic Transaction
        Reports. Late filing status is self-reported by filers on each form.
        Agencies may grant filing extensions of up to 90 days; extensions are
        not visible in this data except where a filing carries an extension
        notice.{" "}
        <Link href="/methodology" className="underline hover:text-neutral-600">
          Read more about methodology
        </Link>
        .
      </p>
    </div>
  );
}
