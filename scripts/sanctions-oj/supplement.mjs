#!/usr/bin/env node
// Official Journal supplement (plan 2026-12-25-sanctions-oj-supplement): the additive rows the apps screen until the EU FSF file
// carries the names. Built from report.json's `added` list after build.mjs and oj-check.mjs, green or red.
//
//   node scripts/sanctions-oj/supplement.mjs [--build DIR] [--state DIR] [--today YYYY-MM-DD] [--suppress FILE]
//   --suppress: JSON array of row ids the founder suppressed (the private repo's suppress.json); absent file = none.
//
// Out: <state>/supplement/supplement.json (names; stays on this box until supplement-push.sh sends it to the PRIVATE repo
//      dekimuhq/sanctions-supplement) and <build>/supplement.json (counts + sha256 only, for record.mjs: no name ever reaches git).
//
// Additive only. The box never looks at the FSF file date or at oj-check's readActs: that is the apps' job (a row leaves the apps'
// view only once the FSF carries every name of it). A row leaves THIS file only at firstSeen + 90 days or by founder suppress,
// never because it is absent from today's `added` (an act dropping out of report.added keeps its rows).
// Row = one name of one entry; rows of one entry share the id `oj:<celex>:<regime>:<annex>:<section>:<no>:<h8>`, h8 = first 8 hex of
// sha256 over the entry's sorted, de-duplicated normalised names joined by "\n".
import { createHash } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { normaliseName } from "./normalise.mjs"
import { expandNames, isJunkName } from "./variants.mjs"

export const WINDOW_DAYS = 30 // an act older than this on first sight is not a "recent addition" (the FSF carries it)
export const KEEP_DAYS = 90
export const MAX_ROWS = 2000
export const MIN_NAME = 3 // normalised length, as the apps refuse shorter names
const DAY = 86_400_000
const days = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY) // whole days from -> to, both YYYY-MM-DD

/**
 * @param {{added: object[], previous?: {rows: object[]}|null, suppress?: Iterable<string>, today: string, buildSha256?: string|null, now?: string}} p
 * @returns {{file: object, counts: {rows: number, newRows: number, droppedJunk: number, nameless: number, aged: number, suppressed: number}}}
 */
export function buildSupplement({ added, previous = null, suppress = [], today, buildSha256 = null, now }) {
  const out = new Map() // id -> rows
  const fresh = new Set() // ids today's `added` list produced
  const prevRows = previous?.rows ?? []
  // A row leaves at firstSeen + 90 days, and an act still in `added` must not bring it back the next day.
  const aged = new Set(prevRows.filter((r) => days(r.firstSeen, today) >= KEEP_DAYS).map((r) => r.id))
  const prevIds = new Set(prevRows.map((r) => r.id).filter((id) => !aged.has(id)))
  const suppressed = new Set(suppress)
  const counts = { rows: 0, newRows: 0, droppedJunk: 0, nameless: 0, aged: 0, suppressed: 0 }
  const firstSeenOf = new Map(prevRows.map((r) => [r.id, r.firstSeen]))

  for (const a of added) {
    if (!a.freeze || a.inBase === true) continue // freeze annexes only; a replaceAll reprint of what the base already carries
    const person = a.section === "P"
    const kept = new Map() // normalised -> first original spelling
    let junk = 0
    for (const n of expandNames(a.names, { person })) {
      const norm = normaliseName(n)
      if (isJunkName(n) || norm.length < MIN_NAME) junk++
      else if (!kept.has(norm)) kept.set(norm, n)
    }
    counts.droppedJunk += junk
    if (!kept.size) {
      counts.nameless++
      continue
    }
    const h8 = createHash("sha256").update([...kept.keys()].sort().join("\n")).digest("hex").slice(0, 8)
    const id = `oj:${a.celex}:${a.regime}:${a.annex}:${a.section ?? ""}:${a.no ?? ""}:${h8}`
    if (out.has(id) || aged.has(id)) continue // the same entry printed twice in one build, or one that aged out
    // An act older than the window is skipped unless an earlier run already took it: a first run must not load months of history.
    if (a.ojDate && days(a.ojDate, today) > WINDOW_DAYS && !prevIds.has(id)) continue
    const firstSeen = firstSeenOf.get(id) ?? today
    fresh.add(id)
    out.set(id, [...kept.values()].map((name) => ({ id, name, celex: a.celex, ojDate: a.ojDate ?? null, firstSeen, regime: a.regime, annex: a.annex, status: a.status === "applied" ? "applied" : "held" })))
  }
  // Rows of an earlier run stay unless they aged out (above): absence from today's list is not removal. An id today's list produced again
  // keeps its rows from today (same names by construction, since the id hashes them).
  for (const r of prevRows) {
    if (aged.has(r.id) || fresh.has(r.id)) continue
    if (!out.has(r.id)) out.set(r.id, [])
    out.get(r.id).push(r)
  }
  counts.aged = aged.size
  for (const id of [...out.keys()]) if (suppressed.has(id)) { out.delete(id); counts.suppressed++ }

  const rows = [...out.values()].flat().sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
  if (rows.length > MAX_ROWS) throw new Error(`refusing to publish: ${rows.length} rows is over the ${MAX_ROWS} cap`)
  counts.rows = rows.length
  counts.newRows = rows.filter((r) => !prevIds.has(r.id)).length
  // buildSha256: the package schema wants a string, so "" when the build gave none.
  return { file: { v: 1, builtAt: now ?? new Date().toISOString(), buildSha256: buildSha256 ?? "", rows }, counts }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const HERE = dirname(fileURLToPath(import.meta.url))
  const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d)
  const BUILD = arg("--build", join(HERE, "../../out/sanctions-oj/build"))
  const STATE = arg("--state", join(HERE, "../../out/sanctions-oj/keep"))
  const TODAY = arg("--today", new Date().toISOString().slice(0, 10))
  const SUPPRESS = arg("--suppress", null)
  const NOW = arg("--now", undefined) // fixes builtAt for tests
  const die = (m) => {
    console.error(`supplement: ${m}`)
    process.exit(1)
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(TODAY)) die(`--today ${TODAY}: expected YYYY-MM-DD`)
  const json = async (p, d) => {
    const t = await readFile(p, "utf8").catch((e) => (e.code === "ENOENT" ? null : die(`${p}: ${e.message}`)))
    if (t === null) return d
    try {
      return JSON.parse(t)
    } catch {
      return die(`${p} is not valid JSON`)
    }
  }
  const report = await json(join(BUILD, "report.json"), null)
  if (!report || !Array.isArray(report.added)) die("no report.json with an added list (the build crashed or predates the check)")
  const dir = join(STATE, "supplement")
  const path = join(dir, "supplement.json")
  const previous = await json(path, null) // absent on the first run: empty. A file that exists but does not parse stops the run, never starts over.
  if (previous && !Array.isArray(previous.rows)) die(`${path} has no rows array`)
  const sup = SUPPRESS ? await json(SUPPRESS, []) : [] // an absent suppress.json is []
  const ids = Array.isArray(sup) ? sup : sup.ids
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string")) die("suppress.json: expected a JSON array of ids")
  let res
  try {
    res = buildSupplement({ added: report.added, previous, suppress: ids, today: TODAY, buildSha256: report.snapshotSha256 ?? null, now: NOW })
  } catch (e) {
    die(e.message)
  }
  if (previous?.builtAt && res.file.builtAt < previous.builtAt) die("builtAt older than the stored copy")
  const body = JSON.stringify(res.file, null, 1) + "\n"
  await mkdir(dir, { recursive: true })
  await writeFile(path + ".tmp", body)
  await rename(path + ".tmp", path)
  // Counts and the file's hash only: this is what record.mjs puts in the public manifest.
  const summary = { ok: true, ...res.counts, sha256: createHash("sha256").update(body).digest("hex") }
  await writeFile(join(BUILD, "supplement.json"), JSON.stringify(summary) + "\n")
  console.log(JSON.stringify(summary))
}
