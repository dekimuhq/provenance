#!/usr/bin/env node
// After a route-2 build: append one row to manifest/sanctions-route2-runs.jsonl (hash only) and keep the
// snapshot bytes (latest + .prev) in out/sanctions-oj/keep/ on this machine. Bytes never go into git.
//   node scripts/sanctions-oj/record.mjs [--build DIR] [--keep DIR] [--manifest FILE]
// A row per run, green or red, so "three green daily builds" is countable from the manifest alone.
// sha256 is the snapshot's when the build was accepted, else the report's (CI wants a sha256 on every row).
import { createHash } from "node:crypto"
import { appendFile, copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d)
const BUILD = arg("--build", join(HERE, "../../out/sanctions-oj/build"))
const KEEP = arg("--keep", join(HERE, "../../out/sanctions-oj/keep"))
const MANIFEST = arg("--manifest", join(HERE, "../../manifest/sanctions-route2-runs.jsonl"))
const sha = (b) => createHash("sha256").update(b).digest("hex")

// A build that crashed before it wrote report.json (Cellar timeout, 20-12-2026) is still a run: record it red, never die here.
const reportBytes =
  (await readFile(join(BUILD, "report.json")).catch(() => null)) ??
  Buffer.from(JSON.stringify({ problems: ["build wrote no report.json (crashed or timed out; see journalctl --user -u dekimu-provenance)"], entryCount: 0, rows: 0, unparsedActs: [] }))
const report = JSON.parse(reportBytes)
const snapBytes = await readFile(join(BUILD, "snapshot.json")).catch(() => null)
// A refused build writes report.json but no snapshot.json; a stale snapshot from an earlier run must not count as this run's.
const ok = !report.problems.length && snapBytes !== null && sha(snapBytes) === report.snapshotSha256
const rows = (await readFile(MANIFEST, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
const prev = rows.filter((r) => r.ok).at(-1)
const row = {
  id: "sanctions-route2",
  at: new Date().toISOString(),
  ok,
  sha256: ok ? report.snapshotSha256 : sha(reportBytes),
  size: ok ? snapBytes.length : reportBytes.length,
  changed: ok && prev?.sha256 !== report.snapshotSha256,
  fetchedAt: ok ? JSON.parse(snapBytes).fetchedAt : null,
  entries: report.entryCount,
  rows: report.rows,
  unparsedActs: report.unparsedActs.length,
  problems: report.problems.slice(0, 5),
}
// Daily OJ check (oj-check.mjs): counts and CELEX numbers only. Names never go into git.
const oj = JSON.parse((await readFile(join(BUILD, "oj-check.json"), "utf8").catch(() => null)) ?? "null")
if (oj) row.ojCheck = oj.ok ? { new: oj.new, acts: oj.acts, unread: oj.unread, fsfFileDate: oj.fsfFileDate } : { ok: false }
// OJ supplement (supplement.mjs): row count and the hash of the rows (id|normalised name, as the apps compute it), never a name. {ok:false} when the supplement could not be built.
const sup = JSON.parse((await readFile(join(BUILD, "supplement.json"), "utf8").catch(() => null)) ?? "null")
if (sup) row.supplement = sup.ok ? { rows: sup.rows, rowsSha256: sup.rowsSha256, ...(sup.gapRule && { gapRule: String(sup.gapRule).split(/[: ]/)[0], gapRows: sup.gapRows, gapDropped: sup.gapDropped, gapEvicted: sup.gapEvicted }) } : { ok: false }
if (ok && row.changed) {
  await mkdir(KEEP, { recursive: true })
  for (const f of ["snapshot.json", "lineage.jsonl", "report.json", "deletions.jsonl"]) {
    const dest = join(KEEP, f)
    await rename(dest, dest + ".prev").catch(() => {})
    await copyFile(join(BUILD, f), dest)
  }
}
await mkdir(dirname(MANIFEST), { recursive: true })
await appendFile(MANIFEST, JSON.stringify(row) + "\n")
let streak = 0
for (const r of [...rows, row].reverse()) if (r.ok) streak++; else break
console.log(JSON.stringify({ ok, changed: row.changed, greenStreak: streak }))
