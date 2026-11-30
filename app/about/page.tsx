import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import FeedbackForm from "../components/feedback-form";
import ResearchContactCta from "../components/research-contact-cta";
import AboutScrolly from "../components/about-scrolly";

export const metadata: Metadata = {
  alternates: { canonical: "/about" },
  title: "About",
  description:
    "About Open Cabinet and the journalist-developer who built it. Open source executive branch financial disclosure tracker.",
};

export default function AboutPage() {
  return (
    <div>
      {/* Hero */}
      <div className="mx-auto max-w-3xl px-4 pt-16 pb-12">
        <h1 className="font-[family-name:var(--font-source-serif)] text-4xl md:text-5xl text-neutral-900 mb-4 leading-tight">
          About Open Cabinet
        </h1>
        <p className="text-neutral-500 max-w-xl leading-relaxed">
          An accountability tool that parses executive branch financial
          disclosure data into searchable, sortable and visual formats,
          tracking stock trades and potential conflicts of interest.
        </p>
        <p className="text-xs text-neutral-400 mt-3">
          For data sourcing and pipeline details, see the{" "}
          <Link href="/methodology" className="underline hover:text-neutral-600">
            methodology
          </Link>
          .
        </p>
      </div>

      <div className="mx-auto max-w-3xl px-4 pb-16 space-y-12">
        {/* About the developer */}
        <section>
          <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900 mb-4">
            About the developer
          </h2>
          <div className="flex items-start gap-5">
            <Image
              src="/photos/trevor-brown.jpg"
              alt="Trevor Brown"
              width={80}
              height={80}
              className="size-20 rounded-full object-cover shrink-0"
            />
            <p className="text-neutral-600 leading-relaxed">
              Built by{" "}
              <a
                href="https://trevorthewebdeveloper.com"
                className="underline hover:text-neutral-900"
                target="_blank"
                rel="noopener noreferrer"
              >
                Trevor Brown
              </a>
              , investigative data journalist turned web developer. 15 years of
              political reporting, most recently six years covering elections,
              dark money, financial disclosures and government accountability
              at{" "}
              <a
                href="https://oklahomawatch.org"
                className="underline hover:text-neutral-900"
                target="_blank"
                rel="noopener noreferrer"
              >
                Oklahoma Watch
              </a>
              . This project bridges both worlds, journalism instinct driving
              a developer tool.
            </p>
          </div>
        </section>

        {/* What this site covers */}
        <section className="border-t border-neutral-200 pt-8">
          <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900 mb-4">
            What this site covers
          </h2>
          <p className="text-neutral-600 leading-relaxed">
            Open Cabinet shows individual-security trades disclosed via OGE
            Form 278-T &mdash; the periodic transaction reports senior
            officials must file within 30 to 45 days of a trade. It does not
            show every financial move an official makes. Fund and ETF trades,
            real-property sales and pre-service trades are exempt from 278-T
            reporting, and any trade an official did not report on a 278-T
            appears only in an annual or termination report; Open Cabinet reads
            those reports too and labels each such row. It does not show holdings,
            exempt trust assets, private equity not actively traded, or
            anything below the statutory $1,000 reporting threshold.
            Entry-disclosure holdings (Nominee 278) exist today only as a
            single pilot ledger; the transactions section of every posted annual
            and termination report (278e) is read into a labeled lane, and the
            holdings sections are not yet parsed. See the{" "}
            <Link href="/methodology#what-we-add" className="underline hover:text-neutral-900">
              methodology
            </Link>{" "}
            for details.
          </p>
        </section>

        {/* The law and the deadlines (moved from Methodology, Sep 6, 2026) */}
        <section id="the-law" className="border-t border-neutral-200 pt-8 scroll-mt-24">
          <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900 mb-2">
            The law
          </h2>
          <p className="text-sm text-neutral-500 mb-2">
            The rules these filings answer to, and what happens when a deadline is missed.
          </p>
        </section>
        <AboutScrolly part="law" />

        {/* Other projects */}
        <section className="border-t border-neutral-200 pt-8">
          <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900 mb-4">
            Other projects
          </h2>
          <p className="text-sm text-neutral-500 mb-5">
            Open Cabinet is one of three accountability tools built to make
            federal government records easier to navigate.
          </p>
          <ul className="space-y-4 text-sm">
            <li>
              <a
                href="https://capitolreleases.com"
                className="underline hover:text-neutral-900 font-medium"
                target="_blank"
                rel="noopener noreferrer"
              >
                Capitol Releases
              </a>
              <span className="text-neutral-500">
                {" "}&mdash; a searchable archive of every press release
                published by all 535 members of Congress, normalized
                and updated four times a day.
              </span>
            </li>
            <li>
              <a
                href="https://delegationdecoded.org"
                className="underline hover:text-neutral-900 font-medium"
                target="_blank"
                rel="noopener noreferrer"
              >
                Delegation Decoded
              </a>
              <span className="text-neutral-500">
                {" "}&mdash; congressional accountability tracking organized by
                state delegation: votes, legislation, committee
                assignments and campaign finance for all 535 members of
                Congress.
              </span>
            </li>
          </ul>
        </section>

        <ResearchContactCta context="about" />

        {/* Related resources */}
        <section className="border-t border-neutral-200 pt-8">
          <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900 mb-4">
            Related resources
          </h2>
          <ul className="space-y-3 text-sm">
            <li>
              <a
                href="https://projects.propublica.org/trump-team-financial-disclosures/"
                className="underline hover:text-neutral-900 font-medium"
                target="_blank"
                rel="noopener noreferrer"
              >
                ProPublica: Trump Team Financial Disclosures
              </a>
              <span className="text-neutral-500">
                {" "}&mdash; searchable access to raw disclosure documents for
                1,500+ appointees.
              </span>
            </li>
            <li>
              <a
                href="https://www.opensecrets.org/trump/executive-branch"
                className="underline hover:text-neutral-900 font-medium"
                target="_blank"
                rel="noopener noreferrer"
              >
                OpenSecrets: Executive Branch
              </a>
              <span className="text-neutral-500">
                {" "}&mdash; financial connections between officials and the
                industries they regulate.
              </span>
            </li>
            <li>
              <a
                href="https://extapps2.oge.gov/201/Presiden.nsf"
                className="underline hover:text-neutral-900 font-medium"
                target="_blank"
                rel="noopener noreferrer"
              >
                OGE Public Disclosure Portal
              </a>
              <span className="text-neutral-500">
                {" "}&mdash; the primary source for all data on this site.
              </span>
            </li>
          </ul>
        </section>

        {/* Open source */}
        <section className="border-t border-neutral-200 pt-8">
          <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900 mb-4">
            Open source
          </h2>
          <p className="text-neutral-600 leading-relaxed">
            Open Cabinet is open source under the{" "}
            <a
              href="https://github.com/tbrown034/open-cabinet/blob/main/LICENSE"
              className="underline hover:text-neutral-900"
              target="_blank"
              rel="noopener noreferrer"
            >
              MIT License
            </a>
            . The code, data pipeline and research are available on{" "}
            <a
              href="https://github.com/tbrown034/open-cabinet"
              className="underline hover:text-neutral-900"
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub
            </a>
            . Found a bug or data error?{" "}
            <a
              href="https://github.com/tbrown034/open-cabinet/issues"
              className="underline hover:text-neutral-900"
              target="_blank"
              rel="noopener noreferrer"
            >
              Open an issue
            </a>{" "}
            or email{" "}
            <a
              href="mailto:trevorbrown.web@gmail.com"
              className="underline hover:text-neutral-900"
            >
              trevorbrown.web@gmail.com
            </a>
            .
          </p>
        </section>

        {/* Feedback */}
        <section className="border-t border-neutral-200 pt-8">
          <h2 className="font-[family-name:var(--font-source-serif)] text-2xl text-neutral-900 mb-2">
            Report an issue
          </h2>
          <p className="text-neutral-500 text-sm mb-6">
            Found a data error, missing official or bug? We review every
            submission. Your feedback helps keep this tool accurate.
          </p>
          <FeedbackForm />
        </section>

        {/* Disclaimers */}
        <section className="border-t border-neutral-200 pt-8">
          <p className="text-sm text-neutral-500">
            This tool is for informational and journalism purposes only. Nothing
            here constitutes investment advice. Asset values and transaction
            amounts are reported in ranges as required by federal law. This
            database may not include all executive branch filers, and covers
            only trades listed on 278-T periodic transaction reports and in the transactions section of annual and termination reports. Data sourced
            from the U.S. Office of Government Ethics under the Ethics in
            Government Act (5 U.S.C. Section 13107). Federal government
            documents carry no copyright (17 U.S.C. Section 105).
          </p>
        </section>
      </div>
    </div>
  );
}
