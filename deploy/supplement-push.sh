#!/usr/bin/env bash
# Build the OJ supplement and send it to the PRIVATE repo dekimuhq/sanctions-supplement (names stay out of this public repo).
# Run by run.sh after oj-check.mjs; a failure here is logged by run.sh and never fails the build or the fetch.
#
#   deploy/supplement-push.sh
#
# 1. keep a clone in out/sanctions-oj/keep/supplement-repo and bring it to origin/main. An EMPTY remote (no commits yet) is fine:
#    the clone is `git init -b main` + remote add, and the first push creates main.
# 2. read suppress.json from the clone (founder suppress; absent = []), build supplement.json with it (supplement.mjs).
# 3. commit `supplement: YYYY-MM-DD (N rows)` only when the file changed, push with the deploy key.
# A failed fetch still builds (the local file feeds record.mjs); a failed push exits non-zero.
#
# Env (tests override these): SUPPLEMENT_REMOTE, SUPPLEMENT_KEY, OJ_KEEP, OJ_BUILD, SUPPLEMENT_TODAY, SUPPLEMENT_NOW. SUPPLEMENT_GAP_FROM = floor of the name-absence rule.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE="${SUPPLEMENT_REMOTE:-git@github.com:dekimuhq/sanctions-supplement.git}"
KEY="${SUPPLEMENT_KEY:-$HOME/.ssh/sanctions-supplement-deploy}"
KEEP="${OJ_KEEP:-$HERE/out/sanctions-oj/keep}"
BUILD="${OJ_BUILD:-$HERE/out/sanctions-oj/build}"
TODAY="${SUPPLEMENT_TODAY:-$(date -u +%F)}"
CLONE="$KEEP/supplement-repo"
export GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes"
g() { git -C "$CLONE" -c user.name="provenance-runner" -c user.email="provenance-runner@users.noreply.github.com" "$@"; }

mkdir -p "$CLONE"
[ -d "$CLONE/.git" ] || git -C "$CLONE" init -q -b main
g remote get-url origin >/dev/null 2>&1 || g remote add origin "$REMOTE"
g remote set-url origin "$REMOTE"

fetched=1
if g fetch -q origin; then
  # Fast-forward to the remote's main when it has one (the founder's suppress.json commits arrive this way). An empty remote has no main yet.
  if g rev-parse -q --verify refs/remotes/origin/main >/dev/null; then g checkout -q -B main origin/main; fi
else
  fetched=0
  echo "supplement-push: fetch failed; building with the last suppress.json this clone saw" >&2
fi

# The clone is already fast-forwarded: if out/ was wiped, its supplement.json is the previous copy (rows are never removed by absence).
args=(--build "$BUILD" --state "$KEEP" --today "$TODAY" --previous-fallback "$CLONE/supplement.json")
[ -f "$CLONE/suppress.json" ] && args+=(--suppress "$CLONE/suppress.json")
[ -n "${SUPPLEMENT_NOW:-}" ] && args+=(--now "$SUPPLEMENT_NOW")
# Name-absence rule (supplement.mjs header): on only when a floor date is set AND out/fsf-<file date>-*.csv is on this box. Unset = off.
[ -n "${SUPPLEMENT_GAP_FROM:-}" ] && args+=(--gap-from "$SUPPLEMENT_GAP_FROM")
node "$HERE/scripts/sanctions-oj/supplement.mjs" "${args[@]}"

cp "$KEEP/supplement/supplement.json" "$CLONE/supplement.json"
g add supplement.json
if ! g diff --cached --quiet; then
  n="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).rows.length)' "$CLONE/supplement.json")"
  g commit -q -m "supplement: $TODAY ($n rows)"
fi
# Nothing new and nothing left over from a push that failed earlier: done. (After a failed fetch we cannot tell, so we push.)
if [ "$fetched" = 1 ] && g rev-parse -q --verify refs/remotes/origin/main >/dev/null && [ "$(g rev-list --count origin/main..HEAD)" = 0 ]; then
  echo "supplement-push: unchanged"
  exit 0
fi
g push -q origin HEAD:main
echo "supplement-push: pushed"
