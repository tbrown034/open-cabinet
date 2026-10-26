/**
 * Email sending via Resend.
 *
 * Two paths:
 *  - sendTransactional: a single email (confirmation, welcome, re-permission)
 *    via resend.emails.send. Writes its own emailSends audit row on success so
 *    callers never have to remember to log.
 *  - sendDigestBatch: chunked resend.batch.send with per-recipient unsubscribe
 *    headers + deterministic per-chunk idempotency keys. Pure send — the digest
 *    POST persists the per-recipient emailSends rows and the notified-filings
 *    ledger once a send is confirmed.
 *
 * All subscriber mail sends from DIGEST_FROM with REPLY_TO set so replies reach
 * a real inbox. If RESEND_API_KEY is missing, getResend() logs once and returns
 * null, and every send path no-ops (so local dev and previews don't crash).
 */
import { Resend } from "resend";
import {
  DIGEST_FROM,
  REPLY_TO,
  unsubscribePageUrl,
  unsubscribeUrl,
} from "@/lib/email-config";
import { mintToken } from "@/lib/tokens";
import { buildDigestEmail } from "@/lib/emails";
import { chunkKey, type AlsoNewOfficial, type DigestItem } from "@/lib/digest";

/** Audit-log kinds; mirrors emailSends.kind (excludes "admin", which notify.ts owns).
 * "digest_test" is a one-off preview mailed only to the admin — it writes this
 * audit row and NOTHING else (no ledger, no lastNotifiedAt). */
export type EmailKind =
  | "confirmation"
  | "welcome"
  | "digest"
  | "digest_test"
  | "repermission";

let warnedMissingKey = false;

/**
 * Single source of truth for the Resend client. Returns null (warning logged
 * once per process) when RESEND_API_KEY is unset, so callers can no-op instead
 * of throwing. Previously three copies of this drifted — sendDigestBatch even
 * no-oped silently, contradicting its own header comment.
 */
export function getResend(): Resend | null {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    if (!warnedMissingKey) {
      console.warn("[email] RESEND_API_KEY not set — email sending is disabled (no-op).");
      warnedMissingKey = true;
    }
    return null;
  }
  return new Resend(apiKey);
}

/**
 * Best-effort audit row for a single send. A failed insert must NEVER fail the
 * send itself (the email already went out), so we log and swallow. The database
 * client is requested only when recording a send.
 */
async function logEmailSend(
  email: string,
  kind: EmailKind,
  resendMessageId?: string
): Promise<void> {
  try {
    const { getDb } = await import("@/lib/db");
    const { emailSends } = await import("@/lib/schema");
    await getDb().insert(emailSends).values({
      email,
      kind,
      resendMessageId: resendMessageId ?? null,
      status: "sent",
    });
  } catch (err) {
    console.error("[email-send] audit log insert failed:", (err as Error).message);
  }
}

export interface TransactionalEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Extra headers, e.g. List-Unsubscribe for the welcome/digest mail. */
  headers?: Record<string, string>;
  /**
   * Audit-log category. Optional for call-site compatibility; defaults to
   * "confirmation". FLAG: the confirm/welcome/repermission call sites (owned by
   * other files) should be reconciled by the orchestrator to pass an explicit
   * kind so the audit log is accurate.
   */
  kind?: EmailKind;
  /**
   * Optional Resend idempotency key (SDK option, not a header — Resend only
   * honors it via the request-options arg). A unique key per call means every
   * send delivers; a repeated key dedupes within Resend's 24h window.
   */
  idempotencyKey?: string;
}

export interface SendResult {
  ok: boolean;
  id?: string;
  error?: string;
}

export async function sendTransactional(
  email: TransactionalEmail
): Promise<SendResult> {
  const resend = getResend();
  if (!resend) {
    return { ok: false, error: "RESEND_API_KEY not set" };
  }

  try {
    const { data, error } = await resend.emails.send(
      {
        from: DIGEST_FROM,
        to: [email.to],
        replyTo: REPLY_TO,
        subject: email.subject,
        html: email.html,
        text: email.text,
        headers: email.headers,
      },
      email.idempotencyKey ? { idempotencyKey: email.idempotencyKey } : undefined
    );
    if (error) {
      console.error("[email-send] Resend error:", error);
      return { ok: false, error: error.message };
    }
    // Audit AFTER a confirmed accept; failure here never fails the send.
    await logEmailSend(email.to, email.kind ?? "confirmation", data?.id);
    return { ok: true, id: data?.id };
  } catch (err) {
    console.error("[email-send] Failed:", (err as Error).message);
    return { ok: false, error: (err as Error).message };
  }
}

export interface DigestRecipient {
  id: number;
  email: string;
}

export interface DigestChunkResult {
  /** 0-based chunk index. */
  n: number;
  idempotencyKey: string;
  ok: boolean;
  error?: string;
  /** Per-recipient {email, messageId} for the rows we successfully sent. */
  sent: { email: string; messageId: string }[];
}

export interface DigestBatchResult {
  ok: boolean;
  chunks: DigestChunkResult[];
  /** Flattened successful sends across all chunks ATTEMPTED this run. */
  sent: { email: string; messageId: string }[];
  error?: string;
}

const BATCH_MAX = 100; // Resend batch ceiling
/** Placeholder swapped for each recipient's unsubscribe link (see below). */
const UNSUB_PLACEHOLDER = "__OPEN_CABINET_UNSUB_URL__";

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Pair a batch response's ids back to the recipients it was sent for, and
 * refuse to call the chunk sent unless every recipient got one.
 *
 * The absence of an `error` used to be the whole test, and the ids were
 * mapped positionally with `ids[i]?.id ?? ""`. If Resend ever accepted
 * part of a batch and truncated the rest, or returned a short or ragged
 * id list, the run flipped to "sent", the notified-filings ledger was
 * written, and the recipients who got nothing were recorded as mailed.
 * They would never receive that digest, and nothing would say so.
 *
 * So: the count must match the group exactly, and every id must be a
 * non-empty string. Anything else fails the chunk, which leaves the
 * ledger unwritten and the run resumable under the same deterministic
 * idempotency key.
 */
export function confirmBatchIds(
  group: DigestRecipient[],
  ids: Array<{ id?: string | null }> | null | undefined
): { ok: true; sent: { email: string; messageId: string }[] } | { ok: false; error: string } {
  if (!Array.isArray(ids)) {
    return { ok: false, error: `Resend accepted the batch but returned no message ids for ${group.length} recipient(s); treating the chunk as failed` };
  }
  if (ids.length !== group.length) {
    return { ok: false, error: `Resend returned ${ids.length} message id(s) for ${group.length} recipient(s); treating the chunk as failed rather than recording an unsent recipient as mailed` };
  }
  const sent: { email: string; messageId: string }[] = [];
  for (let i = 0; i < group.length; i++) {
    const id = ids[i]?.id;
    if (typeof id !== "string" || id.trim() === "") {
      return { ok: false, error: `Resend returned no message id for recipient ${i + 1} of ${group.length}; treating the chunk as failed` };
    }
    sent.push({ email: group[i].email, messageId: id });
  }
  return { ok: true, sent };
}

/**
 * Send the digest to all recipients via chunked resend.batch.send.
 *
 * Crash-safety: each chunk gets a DETERMINISTIC idempotency key from `sendKey`
 * (a hash of the filing set) + chunk index, so a retry re-sends with the same
 * key and Resend dedupes already-delivered chunks within its 24h window — no
 * double-send. The payload must therefore be deterministic: buildDigestEmail is
 * pure given `items`, and the only per-recipient variation (the unsubscribe
 * link) is a stable HMAC of the recipient id.
 *
 * Resume: `skipChunks` names chunk indices already confirmed sent (from the
 * digest_runs row). Their indices stay stable so idempotency keys and chunk
 * boundaries are unchanged; the digest POST merges this run's results with the
 * previously-persisted chunk state.
 *
 * Efficiency: the email body is identical across recipients except for the
 * unsubscribe link, so we render it ONCE with a placeholder and string-replace
 * per recipient instead of calling buildDigestEmail N times.
 *
 * Stops at the first failing chunk and reports which chunks/recipients
 * succeeded so the caller persists state and never writes the notified-filings
 * ledger for an incomplete send.
 */
export async function sendDigestBatch(
  recipients: DigestRecipient[],
  items: DigestItem[],
  sendKey: string,
  opts: {
    skipChunks?: number[];
    /** "Also filed recently" teaser + follow-all CTA count, from the frozen
     * payload so a resume renders the identical body. */
    alsoNew?: AlsoNewOfficial[];
    trackedOfficialCount?: number;
    /** Editorial lede, from the frozen payload for the same reason. */
    lede?: string;
  } = {}
): Promise<DigestBatchResult> {
  const resend = getResend();
  if (!resend) {
    // getResend already warned; surface the reason so the caller can report it.
    return { ok: false, chunks: [], sent: [], error: "RESEND_API_KEY not set" };
  }

  // Render once; only the unsubscribe link differs between recipients.
  const template = buildDigestEmail(items, UNSUB_PLACEHOLDER, {
    alsoNew: opts.alsoNew,
    trackedOfficialCount: opts.trackedOfficialCount,
    lede: opts.lede,
  });
  const skip = new Set(opts.skipChunks ?? []);
  const groups = chunk(recipients, BATCH_MAX);
  const chunks: DigestChunkResult[] = [];
  const allSent: { email: string; messageId: string }[] = [];

  for (let n = 0; n < groups.length; n++) {
    if (skip.has(n)) continue; // already confirmed sent on a prior run
    const group = groups[n];
    const idempotencyKey = chunkKey(sendKey, n);
    const emails = group.map((r) => {
      const unsubToken = mintToken(r.id, "unsubscribe");
      // Body link is the human interstitial page (a bare GET must never
      // mutate — link scanners prefetch it); the header targets the API
      // route for RFC 8058 one-click providers, which POST.
      const pageLink = unsubscribePageUrl(unsubToken);
      return {
        from: DIGEST_FROM,
        to: [r.email],
        replyTo: REPLY_TO,
        subject: template.subject,
        html: template.html.replaceAll(UNSUB_PLACEHOLDER, pageLink),
        text: template.text.replaceAll(UNSUB_PLACEHOLDER, pageLink),
        headers: {
          "List-Unsubscribe": `<${unsubscribeUrl(unsubToken)}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      };
    });

    try {
      const { data, error } = await resend.batch.send(emails, { idempotencyKey });
      if (error) {
        chunks.push({ n, idempotencyKey, ok: false, error: error.message, sent: [] });
        return { ok: false, chunks, sent: allSent, error: error.message };
      }
      const confirmed = confirmBatchIds(group, data?.data);
      if (!confirmed.ok) {
        chunks.push({ n, idempotencyKey, ok: false, error: confirmed.error, sent: [] });
        return { ok: false, chunks, sent: allSent, error: confirmed.error };
      }
      allSent.push(...confirmed.sent);
      chunks.push({ n, idempotencyKey, ok: true, sent: confirmed.sent });
    } catch (err) {
      const message = (err as Error).message;
      chunks.push({ n, idempotencyKey, ok: false, error: message, sent: [] });
      return { ok: false, chunks, sent: allSent, error: message };
    }
  }

  return { ok: true, chunks, sent: allSent };
}
