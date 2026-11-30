/**
 * Email templates as plain, deterministic HTML/text builders.
 *
 * Why hand-written instead of React Email: (1) the react-email CLI is blocked by
 * a pnpm supply-chain trust check, and (2) the digest send relies on Resend
 * idempotency, which rejects a replay whose body differs byte-for-byte — so the
 * templates MUST be deterministic (no timestamps, no randomness, stable ordering).
 * Plain string builders give us that guarantee directly.
 *
 * Styling mirrors the site: white background, near-black text (neutral-900), a
 * 3px neutral-800 top bar, a serif headline (Georgia — the closest web-safe
 * stand-in for Source Serif, since email clients strip custom fonts), DM-Sans-ish
 * system sans body. Email needs inline styles + table layout to render in Gmail.
 */
import { POSTAL_ADDRESS, siteUrl } from "@/lib/email-config";
import { AI_USE_FEEDBACK_PATH, AI_USE_METHODOLOGY_PATH, AI_USE_NOTE, aiUseNoteText } from "@/lib/ai-use-note";
import { formatDate, displayName } from "@/lib/format";
import { officeLine } from "@/lib/office-line";
import type { AlsoNewOfficial, DigestItem } from "@/lib/digest";

export interface BuiltEmail {
  subject: string;
  html: string;
  text: string;
}

const COLORS = {
  bg: "#ffffff",
  text: "#171717", // neutral-900
  muted: "#737373", // neutral-500
  bar: "#262626", // neutral-800
  border: "#e5e5e5", // neutral-200
};

const SERIF = "Georgia, 'Times New Roman', serif";
const SANS =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Wrap body HTML in the shared shell (top bar, container, footer). `footerExtra`
 * holds the unsubscribe line for mail that needs it (welcome/digest).
 */
function layout(opts: {
  heading: string;
  bodyHtml: string;
  footerExtra?: string;
}): string {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:${COLORS.bg};color:${COLORS.text};font-family:${SANS};">
  <div style="height:3px;background:${COLORS.bar};width:100%;"></div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${COLORS.bg};">
    <tr><td align="center" style="padding:32px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td>
          <div style="font-family:${SANS};font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:${COLORS.muted};margin-bottom:24px;">Open Cabinet</div>
          <h1 style="font-family:${SERIF};font-size:26px;line-height:1.25;font-weight:normal;color:${COLORS.text};margin:0 0 20px;">${escapeHtml(opts.heading)}</h1>
          ${opts.bodyHtml}
        </td></tr>
        <tr><td style="padding-top:32px;margin-top:32px;border-top:1px solid ${COLORS.border};">
          <p style="font-family:${SANS};font-size:12px;line-height:1.6;color:${COLORS.muted};margin:24px 0 0;">
            Open Cabinet tracks 278-T periodic transaction reports filed with the U.S. Office of Government Ethics.<br>
            ${escapeHtml(POSTAL_ADDRESS)}
            ${opts.footerExtra ? `<br>${opts.footerExtra}` : ""}
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function button(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;"><tr><td style="background:${COLORS.bar};">
    <a href="${href}" style="display:inline-block;padding:12px 22px;font-family:${SANS};font-size:15px;color:#ffffff;text-decoration:none;">${escapeHtml(label)}</a>
  </td></tr></table>`;
}

/** Double-opt-in confirmation. No unsubscribe footer (they aren't subscribed yet). */
export function buildConfirmationEmail(confirmLink: string): BuiltEmail {
  const subject = "Confirm your Open Cabinet filing alerts";
  const html = layout({
    heading: "Confirm your filing alerts",
    bodyHtml: `
      <p style="font-family:${SANS};font-size:15px;line-height:1.6;color:${COLORS.text};margin:0 0 20px;">
        You asked to get an email when a tracked official's new 278-T stock trade report is added. Confirm your address to start receiving alerts.
      </p>
      ${button(confirmLink, "Confirm my email")}
      <p style="font-family:${SANS};font-size:13px;line-height:1.6;color:${COLORS.muted};margin:0;">
        Alerts go out only when there's a new filing — most weeks that's nothing. If you didn't request this, ignore this email and you'll receive nothing.
      </p>
      <p style="font-family:${SANS};font-size:12px;line-height:1.6;color:${COLORS.muted};margin:20px 0 0;word-break:break-all;">
        Button not working? Paste this link:<br>${escapeHtml(confirmLink)}
      </p>`,
  });
  const text = `Confirm your Open Cabinet filing alerts

You asked to get an email when a tracked official's new 278-T stock trade report is added. Confirm your address to start receiving alerts:

${confirmLink}

Alerts go out only when there's a new filing. If you didn't request this, ignore this email.

— Open Cabinet
${POSTAL_ADDRESS}`;
  return { subject, html, text };
}

/**
 * One-time re-permission email for legacy single-opt-in signups. Asks them to
 * confirm (so we have clean consent before any real send). Includes unsubscribe.
 */
export function buildRepermissionEmail(
  confirmLink: string,
  unsubscribeLink: string
): BuiltEmail {
  const subject = "Sorry this took a minute — confirm your Open Cabinet alerts";
  const unsubHtml = `Don't want these? <a href="${unsubscribeLink}" style="color:${COLORS.muted};">Unsubscribe</a>.`;
  const html = layout({
    heading: "Thanks for signing up — one quick step",
    bodyHtml: `
      <p style="font-family:${SANS};font-size:15px;line-height:1.6;color:${COLORS.text};margin:0 0 20px;">
        You signed up for Open Cabinet email alerts about executive-branch stock trades, and it took a minute to get the first one ready. Sorry about that, and thanks for your patience.
      </p>
      <p style="font-family:${SANS};font-size:15px;line-height:1.6;color:${COLORS.text};margin:0 0 20px;">
        Alerts are ready to go now. Confirm your address and you'll start getting an email when a tracked official's new 278-T is added.
      </p>
      <p style="font-family:${SANS};font-size:13px;line-height:1.6;color:${COLORS.muted};margin:0 0 20px;">
        (Some of the latest: President Trump's two newest filings added 2,514 trades, and the head of the Federal Highway Administration reported new stock purchases. Browse it all at <a href="${siteUrl()}" style="color:${COLORS.muted};">open-cabinet.org</a>.)
      </p>
      ${button(confirmLink, "Yes, keep me subscribed")}
      <p style="font-family:${SANS};font-size:13px;line-height:1.6;color:${COLORS.muted};margin:0;">
        If you don't confirm, you simply won't get any more emails — no action needed.
      </p>
      <p style="font-family:${SANS};font-size:12px;line-height:1.6;color:${COLORS.muted};margin:20px 0 0;word-break:break-all;">
        Button not working? Paste this link:<br>${escapeHtml(confirmLink)}
      </p>`,
    footerExtra: unsubHtml,
  });
  const text = `Thanks for signing up for Open Cabinet filing alerts — one quick step

You signed up for email alerts about executive-branch stock trades, and it took a minute to get the first one ready. Sorry about that, and thanks for your patience.

Alerts are ready to go now. Confirm your address to start getting an email when a tracked official's new 278-T is added:

${confirmLink}

(Some of the latest: President Trump's two newest filings added 2,514 trades, and the head of the Federal Highway Administration reported new stock purchases. Browse it all at ${siteUrl()}.)

If you don't confirm, you won't get any more emails. No action needed.

Unsubscribe: ${unsubscribeLink}

— Open Cabinet
${POSTAL_ADDRESS}`;
  return { subject, html, text };
}

/**
 * OGE asset descriptions usually already carry the ticker, e.g.
 * "Corning, Inc. (GLW)" — only append ours when the description doesn't,
 * otherwise every line reads "(GLW) (GLW)".
 */
export function showTicker(t: { description: string; ticker: string | null }): boolean {
  return Boolean(t.ticker) && !t.description.includes(`(${t.ticker})`);
}

/**
 * The filing-alert digest. One section per official with a small trades table.
 * Deterministic output (no timestamps) so a crash-safe re-send is byte-identical
 * for Resend idempotency. Sale = red, Purchase = emerald (mirrors the site).
 *
 * `extras.alsoNew` renders a muted "Also filed in the last two weeks" teaser
 * below the main sections — officials with recent filings NOT in this digest —
 * so single-official followers see what they're missing without extra emails.
 * `extras.trackedOfficialCount` (current, non-former officials) powers the
 * follow-all CTA under it. Both come from DigestResult / the frozen payload, so
 * resends stay byte-identical; both optional for pre-existing frozen payloads.
 */
export function buildDigestEmail(
  items: DigestItem[],
  unsubscribeLink: string,
  extras?: {
    alsoNew?: AlsoNewOfficial[];
    trackedOfficialCount?: number;
    /** Optional editorial lede rendered above the per-official sections.
     * Comes from the frozen payload so resumed sends stay byte-identical. */
    lede?: string;
  }
): BuiltEmail {
  const base = siteUrl();
  const alsoNew = extras?.alsoNew ?? [];
  const trackedCount = extras?.trackedOfficialCount ?? 0;
  const lede = extras?.lede?.trim() ?? "";
  // Blank lines in the stored lede become separate paragraphs. A single
  // block of five sentences is a wall in an inbox; the rule everywhere else
  // on this project is one to three sentences a paragraph.
  const ledeParas = lede ? lede.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean) : [];
  const ledeHtml = ledeParas.length
    ? `<div style="margin:0 0 24px;padding-bottom:20px;border-bottom:1px solid ${COLORS.border};">${ledeParas
        .map(
          (p, i) =>
            `<p style="font-family:${SANS};font-size:14px;line-height:1.7;color:${COLORS.text};margin:${i === 0 ? "0" : "14px"} 0 0;">${escapeHtml(p)}</p>`
        )
        .join("")}</div>`
    : "";
  // "Open Cabinet · " prefix matches the admin-notify subjects; the sender
  // name also says Open Cabinet, but the prefix survives forwards and
  // notification previews where the sender column is dropped.
  const subject =
    items.length === 1
      ? `Open Cabinet · New filing: ${displayName(items[0].name)}`
      : `Open Cabinet · ${items.length} new executive-branch filings`;

  // Why-now context, up top. The trades inside a filing are routinely weeks
  // or months older than the email (Burgum's May 12 filing posted Aug. 5
  // with April 8 trades) — without the posting date first, a reader's
  // reaction is "why am I getting this now?".
  const postedDates = [...new Set(items.map((i) => i.postedDate))].sort();
  const postedLine =
    postedDates.length === 1
      ? `New executive-branch financial disclosures, posted by the U.S. Office of Government Ethics on ${formatDate(postedDates[0])}.`
      : `New executive-branch financial disclosures, posted by the U.S. Office of Government Ethics between ${formatDate(postedDates[0])} and ${formatDate(postedDates[postedDates.length - 1])}.`;

  const sections = items
    .map((item) => {
      const rows = item.trades
        .map((t) => {
          const color =
            t.type.startsWith("Sale") ? "#dc2626" : t.type === "Purchase" ? "#059669" : COLORS.text;
          const late = t.lateFilingFlag
            ? ` <span style="background:#fcd34d;color:#451a03;font-size:10px;padding:1px 4px;">LATE</span>`
            : "";
          return `<tr>
            <td style="padding:6px 8px;border-bottom:1px solid ${COLORS.border};font-family:${SANS};font-size:13px;color:${COLORS.text};">${escapeHtml(t.description)}${showTicker(t) ? ` (${escapeHtml(t.ticker as string)})` : ""}${late}</td>
            <td style="padding:6px 8px;border-bottom:1px solid ${COLORS.border};font-family:${SANS};font-size:13px;color:${color};white-space:nowrap;">${escapeHtml(t.type)}</td>
            <td style="padding:6px 8px;border-bottom:1px solid ${COLORS.border};font-family:'SF Mono',Consolas,monospace;font-size:12px;color:${COLORS.text};white-space:nowrap;">${escapeHtml(t.amount ?? "No range stated")}</td>
          </tr>`;
        })
        .join("");

      // A big filing shows only a sample of its trades. Saying so matters:
      // Trump's June filing lists 2,514 and the table shows six, which a
      // reader would otherwise take for the whole disclosure.
      const sampled = item.trades.length < item.newCount;
      const sampleNote = sampled
        ? `<div style="font-family:${SANS};font-size:12px;color:${COLORS.muted};margin:0 0 10px;">Showing ${item.trades.length} of ${item.newCount.toLocaleString("en-US")} new trades. <a href="${base}/officials/${encodeURIComponent(item.slug)}" style="color:${COLORS.muted};">See all ${item.newCount.toLocaleString("en-US")}</a>.</div>`
        : "";
      // A first appearance is news in itself; say so beside the name.
      const newBadge = item.newOfficial
        ? ` <span style="font-family:${SANS};font-size:10px;letter-spacing:0.08em;text-transform:uppercase;background:${COLORS.text};color:#ffffff;padding:2px 6px;vertical-align:middle;">New to Open Cabinet</span>`
        : "";

      return `<div style="margin:0 0 28px;">
        <div style="font-family:${SERIF};font-size:18px;color:${COLORS.text};margin:0 0 2px;">${escapeHtml(displayName(item.name))}${newBadge}</div>
        <div style="font-family:${SANS};font-size:12px;color:${COLORS.muted};margin:0 0 10px;">${escapeHtml(officeLine(item.title, item.agency))} · ${item.newCount.toLocaleString("en-US")} new trade${item.newCount === 1 ? "" : "s"} · posted by OGE ${escapeHtml(formatDate(item.postedDate))}</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid ${COLORS.border};margin-bottom:8px;">${rows}</table>
        ${sampleNote}<a href="${base}/officials/${encodeURIComponent(item.slug)}" style="font-family:${SANS};font-size:13px;color:${COLORS.text};">View on Open Cabinet</a>
        &nbsp;·&nbsp;
        <a href="${escapeHtml(item.primaryFilingUrl)}" style="font-family:${SANS};font-size:13px;color:${COLORS.muted};">OGE filing (PDF)</a>
      </div>`;
    })
    .join("");

  // "Also filed recently" teaser: muted and clearly secondary to the main
  // sections (styled like the footer). One line per official — linked name,
  // en-dash, trade count when known, AP-style posted date — then a follow-all
  // CTA with the computed tracked-officials count.
  const alsoNewHtml =
    alsoNew.length > 0
      ? `<div style="margin:4px 0 0;padding-top:20px;border-top:1px solid ${COLORS.border};">
        <div style="font-family:${SANS};font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:${COLORS.muted};margin:0 0 10px;">Also filed in the last two weeks</div>
        <p style="font-family:${SANS};font-size:13px;line-height:1.8;color:${COLORS.muted};margin:0 0 12px;">
          ${alsoNew
            .map(
              (o) =>
                `<a href="${base}/officials/${encodeURIComponent(o.slug)}" style="color:${COLORS.muted};">${escapeHtml(displayName(o.name))}</a> &ndash; ${o.newTradeCount ? `${o.newTradeCount.toLocaleString("en-US")} new trade${o.newTradeCount === 1 ? "" : "s"}, ` : ""}posted ${escapeHtml(formatDate(o.postedDate))}`
            )
            .join("<br>\n          ")}
        </p>${
          trackedCount > 0
            ? `
        <p style="font-family:${SANS};font-size:12px;line-height:1.6;color:${COLORS.muted};margin:0;">
          Open Cabinet tracks ${trackedCount} officials. <a href="${base}/#alerts" style="color:${COLORS.muted};">Follow all of them</a>.
        </p>`
            : ""
        }
      </div>`
      : "";

  const unsubHtml = `You're getting this because you subscribed. <a href="${unsubscribeLink}" style="color:${COLORS.muted};">Unsubscribe</a>.<br>${escapeHtml(AI_USE_NOTE)} <a href="${base}${AI_USE_METHODOLOGY_PATH}" style="color:${COLORS.muted};">How rows are checked</a> · <a href="${base}${AI_USE_FEEDBACK_PATH}" style="color:${COLORS.muted};">Report an error</a>.`;
  const html = layout({
    heading: items.length === 1 ? "A new filing" : "New filings",
    bodyHtml: `
      <p style="font-family:${SANS};font-size:14px;line-height:1.6;color:${COLORS.muted};margin:0 0 24px;">
        ${postedLine} Officials have up to 45 days to report a trade, and OGE reviews filings before posting them, so trade dates run earlier than today. Amounts are ranges, as filed.
      </p>
      ${ledeHtml}${sections}${alsoNewHtml}`,
    footerExtra: unsubHtml,
  });

  const textSections = items
    .map((item) => {
      const lines = item.trades
        .map((t) => `  - ${t.description}${showTicker(t) ? ` (${t.ticker})` : ""}: ${t.type}, ${t.amount}${t.lateFilingFlag ? " [LATE]" : ""}`)
        .join("\n");
      const sampleNote =
        item.trades.length < item.newCount
          ? `\n  Showing ${item.trades.length} of ${item.newCount.toLocaleString("en-US")} new trades. See all: ${base}/officials/${encodeURIComponent(item.slug)}`
          : "";
      return `${displayName(item.name)}${item.newOfficial ? " (new to Open Cabinet)" : ""} — ${officeLine(item.title, item.agency)} (${item.newCount.toLocaleString("en-US")} new, posted by OGE ${formatDate(item.postedDate)})
${lines}${sampleNote}
  ${base}/officials/${item.slug}
  Filing: ${item.primaryFilingUrl}`;
    })
    .join("\n\n");

  const alsoNewText =
    alsoNew.length > 0
      ? `\n\nAlso filed in the last two weeks:\n${alsoNew
          .map(
            (o) =>
              `  - ${displayName(o.name)} – ${o.newTradeCount ? `${o.newTradeCount.toLocaleString("en-US")} new trade${o.newTradeCount === 1 ? "" : "s"}, ` : ""}posted ${formatDate(o.postedDate)}: ${base}/officials/${o.slug}`
          )
          .join("\n")}${
          trackedCount > 0
            ? `\n\nOpen Cabinet tracks ${trackedCount} officials. Follow all of them: ${base}/#alerts`
            : ""
        }`
      : "";

  const text = `${subject}

${postedLine} Officials have up to 45 days to report a trade, and OGE reviews filings before posting them, so trade dates run earlier than today.
${lede ? `\n${lede}\n` : ""}
${textSections}${alsoNewText}

${aiUseNoteText(base)}

Unsubscribe: ${unsubscribeLink}

— Open Cabinet
${POSTAL_ADDRESS}`;

  return { subject, html, text };
}

/** Sent after a successful confirm. Includes the unsubscribe line. */
export function buildWelcomeEmail(unsubscribeLink: string): BuiltEmail {
  const subject = "You're on the Open Cabinet filing-alert list";
  const unsubHtml = `You can <a href="${unsubscribeLink}" style="color:${COLORS.muted};">unsubscribe</a> anytime.`;
  const html = layout({
    heading: "You're confirmed",
    bodyHtml: `
      <p style="font-family:${SANS};font-size:15px;line-height:1.6;color:${COLORS.text};margin:0 0 20px;">
        You'll get an email when a tracked official's new 278-T is added. No filings, no email — so expect a quiet inbox most of the time.
      </p>
      <p style="font-family:${SANS};font-size:15px;line-height:1.6;color:${COLORS.text};margin:0 0 20px;">
        Browse the data anytime at <a href="https://open-cabinet.org" style="color:${COLORS.text};">open-cabinet.org</a>.
      </p>
      <p style="font-family:${SANS};font-size:13px;line-height:1.6;color:${COLORS.muted};margin:0;">— Trevor Brown, Open Cabinet</p>`,
    footerExtra: unsubHtml,
  });
  const text = `You're confirmed

You'll get an email when a tracked official's new 278-T is added. No filings, no email.

Browse the data anytime: https://open-cabinet.org

Unsubscribe anytime: ${unsubscribeLink}

— Trevor Brown, Open Cabinet
${POSTAL_ADDRESS}`;
  return { subject, html, text };
}
