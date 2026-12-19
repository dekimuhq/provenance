import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

const REC = new URL("../record.mjs", import.meta.url).pathname
const sha = (s) => createHash("sha256").update(s).digest("hex")

function run(dir, { snap, problems = [] }) {
  const build = join(dir, "build")
  mkdirSync(build, { recursive: true })
  if (snap !== undefined) writeFileSync(join(build, "snapshot.json"), snap)
  for (const f of ["lineage.jsonl", "deletions.jsonl"]) writeFileSync(join(build, f), "")
  writeFileSync(join(build, "report.json"), JSON.stringify({ snapshotSha256: sha(snap ?? "none"), entryCount: 3, rows: 5, unparsedActs: [], problems }))
  const out = execFileSync("node", [REC, "--build", build, "--keep", join(dir, "keep"), "--manifest", join(dir, "m.jsonl")], { encoding: "utf8" })
  return JSON.parse(out)
}

test("record: green run keeps bytes, red run does not break the streak count, sha256 always present", () => {
  const d = mkdtempSync(join(tmpdir(), "rec-"))
  const s1 = JSON.stringify({ fetchedAt: "2026-12-17", entries: [] })
  assert.deepEqual(run(d, { snap: s1 }), { ok: true, changed: true, greenStreak: 1 })
  assert.deepEqual(run(d, { snap: s1 }), { ok: true, changed: false, greenStreak: 2 }) // same bytes: counted green, not a change
  assert.deepEqual(run(d, { snap: s1, problems: ["guard"] }), { ok: false, changed: false, greenStreak: 0 })
  assert.deepEqual(run(d, { snap: undefined }), { ok: false, changed: false, greenStreak: 0 }) // no snapshot at all
  const rows = readFileSync(join(d, "m.jsonl"), "utf8").trim().split("\n").map(JSON.parse)
  assert.ok(rows.every((r) => /^[0-9a-f]{64}$/.test(r.sha256)))
  assert.equal(rows[0].sha256, sha(s1))
  assert.ok(existsSync(join(d, "keep", "snapshot.json")))
  assert.equal(readFileSync(join(d, "keep", "snapshot.json"), "utf8"), s1)
})
