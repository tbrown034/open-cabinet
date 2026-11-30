/** Email the admin one notice: tsx scripts/send-notice.ts <ready|problem> <headline> <summary> */
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

async function main() {
  // Imported after dotenv so the mail settings are read with the env loaded.
  const { notify } = await import("../lib/notify");
  const [kind, headline, summary] = process.argv.slice(2);
  const sent = await notify({ type: kind === "ready" ? "new_filings" : "pipeline_error", headline, summary });
  process.exit(sent ? 0 : 1);
}
main();
