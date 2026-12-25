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

test("record: a build that crashed before writing report.json is recorded red, not a crash", () => {
  const d = mkdtempSync(join(tmpdir(), "rec-"))
  const build = join(d, "build")
  mkdirSync(build, { recursive: true }) // empty: no report.json, no snapshot.json
  const out = JSON.parse(execFileSync("node", [REC, "--build", build, "--keep", join(d, "keep"), "--manifest", join(d, "m.jsonl")], { encoding: "utf8" }))
  assert.deepEqual(out, { ok: false, changed: false, greenStreak: 0 })
  const row = readFileSync(join(d, "m.jsonl"), "utf8").trim().split("\n").map(JSON.parse)[0]
  assert.equal(row.ok, false)
  assert.match(row.sha256, /^[0-9a-f]{64}$/)
  assert.match(row.problems[0], /no report\.json/)
})

test("record: the OJ check summary goes into the row as counts and CELEX only", () => {
  const d = mkdtempSync(join(tmpdir(), "rec-"))
  mkdirSync(join(d, "build"), { recursive: true })
  writeFileSync(join(d, "build", "oj-check.json"), JSON.stringify({ ok: true, date: "2099-01-11", fsfFileDate: "2099-01-01", new: 2, acts: ["32099R0010"], unread: [] }))
  run(d, { snap: JSON.stringify({ fetchedAt: "2099-01-10", entries: [] }) })
  const r = JSON.parse(readFileSync(join(d, "m.jsonl"), "utf8").trim())
  assert.deepEqual(r.ojCheck, { new: 2, acts: ["32099R0010"], unread: [], fsfFileDate: "2099-01-01" })
})

test("record: the supplement summary goes into the row as a row count and a hash, nothing else", () => {
  const d = mkdtempSync(join(tmpdir(), "rec-"))
  mkdirSync(join(d, "build"), { recursive: true })
  const rowsSha256 = "sha256:" + "a".repeat(64)
  writeFileSync(join(d, "build", "supplement.json"), JSON.stringify({ ok: true, rows: 4, newRows: 1, droppedJunk: 2, nameless: 0, aged: 0, suppressed: 0, invalid: 0, rowsSha256 }))
  run(d, { snap: JSON.stringify({ fetchedAt: "2099-01-10", entries: [] }) })
  const r = JSON.parse(readFileSync(join(d, "m.jsonl"), "utf8").trim())
  assert.deepEqual(r.supplement, { rows: 4, rowsSha256 })
})

test("record: a supplement that could not be built is {ok:false} in the row, with no error text", () => {
  const d = mkdtempSync(join(tmpdir(), "rec-"))
  mkdirSync(join(d, "build"), { recursive: true })
  writeFileSync(join(d, "build", "supplement.json"), JSON.stringify({ ok: false, error: "refusing to publish: 2001 rows" }))
  run(d, { snap: JSON.stringify({ fetchedAt: "2099-01-10", entries: [] }) })
  const r = JSON.parse(readFileSync(join(d, "m.jsonl"), "utf8").trim())
  assert.deepEqual(r.supplement, { ok: false })
})

test("record: the name-absence rule shows as on/off plus counts, never the FSF file name or hash", () => {
  const d = mkdtempSync(join(tmpdir(), "rec-"))
  mkdirSync(join(d, "build"), { recursive: true })
  const rowsSha256 = "sha256:" + "a".repeat(64)
  writeFileSync(join(d, "build", "supplement.json"), JSON.stringify({ ok: true, rows: 9, gapRows: 5, gapDropped: 2, gapEvicted: 1, gapRule: "on from 2099-01-01: fsf-20990101-FULL-1_1.csv sha256:" + "b".repeat(64), rowsSha256 }))
  run(d, { snap: JSON.stringify({ fetchedAt: "2099-01-10", entries: [] }) })
  const r = JSON.parse(readFileSync(join(d, "m.jsonl"), "utf8").trim())
  assert.deepEqual(r.supplement, { rows: 9, rowsSha256, gapRule: "on", gapRows: 5, gapDropped: 2, gapEvicted: 1 })
})
