#!/bin/bash
# One command from "OGE posted something" to "a pull request is waiting."
#
#   pnpm weekly            ingest, rebuild, check, commit on a new branch
#   pnpm weekly --push     the same, then push the branch and open the PR
#
# It never touches main and never deploys. Merging the pull request is the
# one human step: the PR body lists the rows added per official, anything
# the gate held for a person, the model spend and every check's result.
# When a check fails the PR opens as a draft titled HOLD, so a failure
# arrives in the same place as a success instead of in a log nobody reads.
#
# Spend is capped by CEILING (default $8); the month's brakes in
# lib/spend-ledger.ts still apply on top.
set -uo pipefail
cd "$(dirname "$0")/.."

PUSH=0
[ "${1:-}" = "--push" ] && PUSH=1
CEILING="${CEILING:-8}"
TODAY="$(date +%F)"
BRANCH="auto/ingest-$TODAY"
LOG="$(mktemp -t open-cabinet-weekly)"

# The same-day clone may hold untracked caches from a run that broke after
# paying for a read; they are kept so the retry does not pay again.
UNTRACKED="-unormal"
[ "${RUN_BRANCH:-}" = "detached" ] && UNTRACKED="-uno"
if [ -n "$(git status --porcelain $UNTRACKED)" ]; then
  echo "Working tree has uncommitted changes. Commit or stash them first." >&2
  exit 1
fi

# RUN_BRANCH=detached: scripts/same-day-ingest.mjs already checked out the
# commit to build on, and pushes and opens the pull request itself.
if [ "${RUN_BRANCH:-}" = "detached" ]; then
  BRANCH="(detached)"
else
git fetch --quiet origin
git switch --quiet -c "$BRANCH" origin/main || { echo "Branch $BRANCH already exists." >&2; exit 1; }
fi

FAILED=()
run() { # run <label> <command...>: record a failure and keep going
  local label="$1"; shift
  echo "== $label" | tee -a "$LOG"
  if ! "$@" >>"$LOG" 2>&1; then FAILED+=("$label"); echo "   FAILED" | tee -a "$LOG"; fi
}

run "ingest" pnpm ingest-filings --ceiling "$CEILING"

if [ ${#FAILED[@]} -gt 0 ] && [ -n "${RESULT_DIR:-}" ]; then touch "$RESULT_DIR/ingest-failed"; fi

# A failed ingest is never "nothing new", and a hold lives in data/meta.
if [ ${#FAILED[@]} -eq 0 ] && [ -z "$(git status --porcelain data)" ]; then
  echo "Nothing new to publish and nothing held."
  [ "$BRANCH" = "(detached)" ] || { git switch --quiet - && git branch --quiet -D "$BRANCH"; }
  exit 0
fi

run "rebuild index"      pnpm rebuild-index
run "row verification"   pnpm row-verification
run "asset resolution"   pnpm asset-resolution
run "asset registry"     pnpm seed-assets
run "exports"            pnpm generate-exports
run "readme stats"       pnpm readme-stats
run "filing log"         env DIGEST_SINCE="$TODAY" pnpm tsx scripts/publish-filing-log.ts --write
run "row-count baseline" pnpm test:data --rebaseline
run "validate"           pnpm validate
run "tests"              pnpm test
run "typecheck"          pnpm typecheck
run "lint"               pnpm lint

# What a person reads before merging.
ADDED="$(git diff --numstat -- data/officials | awk '{printf "- %s: +%s -%s lines\n", $3, $1, $2}')"
BASELINE="$(git diff -U0 -- data/meta/regression-baseline.json | grep '^[+-] ' || true)"
HELD="$(grep -iE 'held for a person|HELD' "$LOG" | head -20 || true)"
SPEND_AFTER="$(cat data/meta/spend-ledger.json)"

BODY="$(cat <<EOF
OGE ingest, $TODAY. Merging this deploys it.

**Official files changed**
$ADDED

**Row totals (before / after)**
\`\`\`
$BASELINE
\`\`\`

**Held for a person**
${HELD:-Nothing held.}

**Checks**
${FAILED[*]:+FAILED: ${FAILED[*]}}
$([ ${#FAILED[@]} -eq 0 ] && echo "All passed: validate, row-count baseline (growth only), tests, typecheck, lint.")

**Model spend ledger after this run**
\`\`\`
$SPEND_AFTER
\`\`\`

Summaries are not rewritten by this run; the stale-summary banner covers them.
The subscriber digest is not sent by this run; send it from /admin.
EOF
)"

TITLE="OGE ingest $TODAY"
[ ${#FAILED[@]} -gt 0 ] && TITLE="HOLD: $TITLE (${FAILED[*]} failed)"

if [ -n "${RESULT_DIR:-}" ]; then
  printf '%s\n' "$BODY" > "$RESULT_DIR/body"
fi
git add -A data public README.md
git commit --quiet --allow-empty -m "$TITLE" -m "$BODY" || exit 1
# Written last: its presence tells the caller the commit exists.
[ -n "${RESULT_DIR:-}" ] && printf '%s\n' "$TITLE" > "$RESULT_DIR/title"
echo "$BODY"
echo
echo "Committed on $BRANCH. Full log: $LOG"

if [ "$PUSH" -eq 1 ]; then
  git push --quiet -u origin "$BRANCH"
  if [ ${#FAILED[@]} -gt 0 ]; then
    gh pr create --draft --title "$TITLE" --body "$BODY"
  else
    gh pr create --title "$TITLE" --body "$BODY"
  fi
fi
[ "$BRANCH" = "(detached)" ] || git switch --quiet -
[ ${#FAILED[@]} -eq 0 ]
