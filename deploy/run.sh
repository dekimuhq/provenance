#!/usr/bin/env bash
# One run of the private-tier fetcher on its own box (minipc-1). Fetches the sources
# pinned to RUNNER, keeps the bytes (latest + .prev) in out/ of THIS clone only, and
# pushes the new manifest rows to main. Bytes never leave the machine: out/ is gitignored.
#
#   deploy/run.sh [--no-push]      # --no-push: fetch + commit locally, do not push
set -euo pipefail
RUNNER="${PROVENANCE_RUNNER:-minipc-1}"
REPO="${PROVENANCE_DIR:-$HOME/.local/share/dekimu-provenance}"
STATE="${PROVENANCE_STATE:-$HOME/.config/dekimu/provenance-last-run}"
PUSH=1; [ "${1:-}" = "--no-push" ] && PUSH=0
cd "$REPO"

mark() { mkdir -p "$(dirname "$STATE")"; printf '{"at":"%s","ok":%s,"detail":"%s"}\n' "$(date -u +%FT%TZ)" "$1" "$2" > "$STATE"; }
trap 'mark false "run failed (see journalctl --user -u dekimu-provenance)"' ERR

git checkout -q main
# A run whose push failed leaves a local manifest commit; rebase it onto whatever the GitHub run pushed meanwhile.
git -c user.name="provenance-runner" -c user.email="provenance-runner@users.noreply.github.com" pull -q --rebase origin main

rc=0
node scripts/fetch.mjs --runner "$RUNNER" --fill || rc=$?   # a failed file must not drop the rows fetched before it

# Route 2: the sanctions screening list built from the Official Journal. The bytes stay in out/ on this box;
# only one hash row per run goes to git (manifest/sanctions-route2-runs.jsonl, green or red).
b=0
node scripts/sanctions-oj/build.mjs --refresh --prev out/sanctions-oj/keep/report.json || b=$?
# Daily OJ check (ruling 2026-12-25-sanctions-fsf-file-date-lag-review): each asset-freeze entry the Journal added after the
# FSF file date, listed once in out/sanctions-oj/keep/oj-check/ (names stay here; the manifest row carries counts only).
node scripts/sanctions-oj/oj-check.mjs || b=$?
# OJ supplement: the rows the apps screen until the FSF file carries them, built here and pushed to the PRIVATE repo
# dekimuhq/sanctions-supplement. Names stay in out/ and that repo; the manifest row gets a count and a hash. A failure is
# logged (journal) and never fails the build or the fetch: the apps page when the supplement goes stale.
bash deploy/supplement-push.sh || {
  echo "supplement-push failed (exit $?): the apps' supplement is not refreshed today" >&2
  # Failed before supplement.mjs ran: say so in the manifest row instead of leaving it blank.
  mkdir -p out/sanctions-oj/build
  [ -f out/sanctions-oj/build/supplement.json ] || echo '{"ok":false,"error":"supplement-push failed before the build"}' > out/sanctions-oj/build/supplement.json
}
node scripts/sanctions-oj/record.mjs || b=$?
[ "$rc" = 0 ] && rc=$b

git add manifest
if git diff --cached --quiet; then echo "manifest unchanged"; else
  git -c user.name="provenance-runner" -c user.email="provenance-runner@users.noreply.github.com" \
    commit -q -m "manifest: $(date -u +%F) ($RUNNER)"
  if [ "$PUSH" = 1 ]; then
    git pull -q --rebase origin main   # the GitHub run commits other sources' rows to the same branch
    git push -q origin HEAD:main
  fi
fi
trap - ERR
[ "$rc" = 0 ] && mark true "ok" || { mark false "fetch exit $rc"; exit "$rc"; }
