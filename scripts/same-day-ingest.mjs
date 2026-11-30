/**
 * Same-day ingest. launchd runs this twice a day on the Mac mini, in a
 * clone kept only for it. It asks OGE whether anything new was posted and
 * stops silently if not. If so it runs scripts/weekly-run.sh, pushes the
 * branch, opens a pull request and emails the link.
 *
 * It never pushes main and never merges. The merge is the human check.
 *
 * - An unmerged pull request from an earlier run is added to, so a filing
 *   already paid for is not read again.
 * - Attempts live in .git/same-day-state.json, outside the data, so a held
 *   filing or a closed pull request does not trigger a paid run every day.
 * - Started as `node`, not `bash`: macOS lets node, and not bash, read
 *   .env.local through the clone's link to the Desktop checkout.
 *
 * SAME_DAY_BASE / SAME_DAY_NO_PR are for rehearsals only.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { filingsToRun, openAutoPr, recordAttempts, shouldReportCheckFailure } from "../lib/same-day.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
process.env.PATH = `${path.dirname(process.execPath)}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`;
const OWNER = "tbrown034";
const STATE = ".git/same-day-state.json";
const LOCK = ".git/same-day-lock";
const tmp = mkdtempSync(path.join(os.tmpdir(), "open-cabinet-same-day-"));

// This job resets its checkout, so it refuses to run in a person's.
if (!existsSync(".git/same-day-clone")) {
  console.error("Not the same-day clone; refusing to run here.");
  process.exit(1);
}

function run(cmd, args, { allowFail = false, inherit = false, env } = {}) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    stdio: inherit ? "inherit" : "pipe",
    env: { ...process.env, ...env },
    maxBuffer: 1 << 28,
  });
  if (r.status !== 0 && !allowFail) {
    throw new Error(`${cmd} ${args.slice(0, 3).join(" ")} failed: ${(r.stderr || r.stdout || "see log").trim().slice(-400)}`);
  }
  return { status: r.status, out: (r.stdout ?? "").trim() };
}
const git = (...args) => run("git", args).out;
const tsx = (...args) => run("pnpm", ["exec", "tsx", ...args]);

const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { attempts: {}, checkFailures: 0 };
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2));
function email(kind, title, summary) {
  const headline = process.env.SAME_DAY_NO_PR ? `REHEARSAL, ignore: ${title}` : title;
  const r = run("pnpm", ["exec", "tsx", "scripts/send-notice.ts", kind, headline, summary], { allowFail: true });
  console.log(r.status === 0 ? `emailed: ${headline}` : `EMAIL FAILED: ${headline}\n${summary}`);
}

function main() {
  console.log(`\n=== ${new Date().toISOString()} same-day check`);
  let base, pr, found;
  try {
    run("git", ["fetch", "--quiet", "--prune", "origin"]);
    const noPr = Boolean(process.env.SAME_DAY_NO_PR);
    if (!noPr) {
      const login = run("gh", ["api", "user", "-q", ".login"]).out;
      if (login !== OWNER) throw new Error(`gh is signed in as ${login}, not ${OWNER}`);
      pr = openAutoPr(JSON.parse(run("gh", ["pr", "list", "--state", "open", "--limit", "100", "--json", "number,url,headRefName,isCrossRepository"]).out));
    }
    base = process.env.SAME_DAY_BASE || "origin/main";
    // Checking out a main without this job would delete the job.
    if (run("git", ["cat-file", "-e", `${base}:scripts/same-day-ingest.mjs`], { allowFail: true }).status !== 0) {
      console.log(`${base} does not have this job yet; waiting for its pull request to be merged`);
      return 0;
    }
    git("checkout", "--quiet", "--force", "--detach", pr ? `origin/${pr.headRefName}` : base);
    if (pr) git("merge", "--quiet", "--no-edit", base);
    run("pnpm", ["install", "--frozen-lockfile", "--silent"]);
    const list = path.join(tmp, "found.json");
    tsx("scripts/find-new-filings.ts", list);
    found = JSON.parse(readFileSync(list, "utf8"));
    state.checkFailures = 0;
  } catch (err) {
    run("git", ["merge", "--abort"], { allowFail: true });
    state.checkFailures += 1;
    save();
    console.log(`check failed (${state.checkFailures} in a row): ${err.message}`);
    if (shouldReportCheckFailure(state.checkFailures)) {
      email("problem", "Same-day ingest cannot check OGE", `Three checks in a row failed. Latest: ${err.message}`);
    }
    return 1;
  }

  const todo = filingsToRun(found, state.attempts);
  save();
  if (todo.length === 0) {
    console.log(`nothing new (${found.length} not imported, all already handled)`);
    return 0;
  }

  const names = [...new Set(todo.map((f) => f.name))].join("; ");
  console.log(`new: ${todo.map((f) => `${f.name} ${f.docDate.slice(0, 10)}`).join(" | ")}`);
  // Counted before any money is spent, so a crash cannot loop.
  state.attempts = recordAttempts(state.attempts, todo, false, true);
  save();

  const stamp = new Date().toLocaleString("sv-SE").replace(/[-: ]/g, "").slice(0, 12);
  const branch = pr ? pr.headRefName : `auto/ingest-${stamp}`;
  try {
    run("bash", ["scripts/weekly-run.sh"], {
      allowFail: true,
      inherit: true,
      env: { RUN_BRANCH: "detached", RESULT_DIR: tmp, OPEN_CABINET_AUTOPILOT: "on" },
    });
    if (!existsSync(path.join(tmp, "title"))) throw new Error("the run ended without a commit; see the log");
    const title = readFileSync(path.join(tmp, "title"), "utf8").trim();
    const bodyFile = path.join(tmp, "body");
    // A named, non-force push to the auto branch. Main is never a target.
    git("push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
    let url = pr?.url ?? "(rehearsal, no pull request)";
    const held = title.startsWith("HOLD");
    if (!process.env.SAME_DAY_NO_PR) {
      if (pr) {
        run("gh", ["pr", "edit", String(pr.number), "--title", title, "--body-file", bodyFile]);
        run("gh", ["pr", "ready", String(pr.number), ...(held ? ["--undo"] : [])], { allowFail: true });
      } else {
        url = run("gh", ["pr", "create", "--base", "main", "--head", branch, "--title", title, "--body-file", bodyFile, ...(held ? ["--draft"] : [])]).out;
      }
    }
    if (!existsSync(path.join(tmp, "ingest-failed"))) state.attempts = recordAttempts(state.attempts, todo, true, false);
    save();
    email(held ? "problem" : "ready", held ? `Filing needs you: ${names}` : `Ready to merge: ${names}`,
      `${held ? "A check failed, so this is a draft. Do not merge it yet." : "Merging this publishes it."}\n\n${url}\n\n${readFileSync(bodyFile, "utf8")}`);
    return 0;
  } catch (err) {
    console.log(`run failed: ${err.message}`);
    email("problem", `Same-day ingest failed: ${names}`, `${err.message}\n\nNothing was published. Log: ~/Library/Logs/open-cabinet-same-day.log`);
    return 1;
  }
}

try {
  mkdirSync(LOCK);
} catch {
  // A lock left by a reboot must not stop the job forever.
  const old = Date.now() - (await import("node:fs")).statSync(LOCK).mtimeMs > 6 * 3600_000;
  if (!old) {
    console.log("another run is in progress");
    process.exit(0);
  }
}
let code = 1;
try {
  code = main();
} finally {
  rmSync(LOCK, { recursive: true, force: true });
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(code);
