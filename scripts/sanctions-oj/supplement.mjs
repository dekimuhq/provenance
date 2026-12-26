#!/usr/bin/env node
// Official Journal supplement (plan 2026-12-25-sanctions-oj-supplement): the additive rows the apps screen until the EU FSF file
// carries the names. Built from report.json's `added` list after build.mjs and oj-check.mjs, green or red.
//
//   node scripts/sanctions-oj/supplement.mjs [--build DIR] [--state DIR] [--today YYYY-MM-DD] [--suppress FILE] [--previous-fallback FILE] [--fsf-date YYYY-MM-DD]
//   --fsf-date: the FSF file date the apps screen with; default <state>/oj-check/state.json fsfFileDate (a missing or invalid one
//     stops the run). NEW rows come only from entries dated on or after it (an act the apps' FSF already carries is not a new
//     addition); rows already in the file are never filtered by it, so moving the date can never remove one.
//   --gap-from: YYYY-MM-DD, the floor of the name-absence rule below. No floor = the rule is off.
//   --fsf-dir: where the FSF CSV copies are (default <repo>/out). The copy named fsf-<fsf file date as YYYYMMDD>-*.csv is the one the
//     rule compares with; none there (or one that does not read as an FSF file) = the rule is off and the run says so.
//   --suppress: the private repo's suppress.json: [{"id":"oj:…","reason":"…","on":"YYYY-MM-DD","by":"founder"}] (plain id strings
//     and {"ids":[…]} also work); absent file = none.
//   --previous-fallback: the clone's supplement.json (already fast-forwarded). Used as `previous` only when the local
//     <state>/supplement/supplement.json is missing, so a wiped out/ never removes rows by absence.
//
// Out: <state>/supplement/supplement.json (names; stays on this box until supplement-push.sh sends it to the PRIVATE repo
//      dekimuhq/sanctions-supplement), <state>/supplement/retired.json (id -> date, local only) and <build>/supplement.json
//      (counts + rowsSha256 only, for record.mjs: no name ever reaches git; {ok:false,error} when nothing could be built).
//
// Name-absence rule (FSF 16-12 gap, LOG 2026-12-25): the FSF file can lack listings the Journal printed BEFORE its own file date,
// so "the act is older than the file" does not mean "the FSF carries it". Given the FSF copy dated like the apps' file AND an
// explicit floor (--gap-from, the first OJ date the gap is known to reach), every entry of the build's final list (gap-pool.json:
// freeze annexes, source act on or after the floor) that the FSF does not carry (carriedBy) is a NEW row, bypassing the FSF-date test
// and the 30-day window and nothing else (junk and min length, suppress, tombstones, the cap all still apply; a pool entry has no
// inBase flag). The floor is on the entry's CURRENT source act, so a replaceAll act dated after it re-stamps every entry it reprints:
// those are taken too when the FSF lacks them (measured in the dry run, not hidden). Being read from the FINAL list, an entry a later
// act removed is not in it. A tombstone is forgotten after RETIRED_DAYS, so an entry the FSF still lacks a year later can come back:
// move the floor, or suppress, before then. It only adds rows: a spelling variant that makes the FSF look
// short of a name over-screens, it never clears anyone. Off unless all three inputs are there; the summary says which.
// Additive only. The FSF file date (oj-check state) only gates NEW rows: an act older than it is in the FSF the apps hold. It never
// removes a row, and oj-check's readActs is ignored. Expiry is the apps' job (a row leaves the apps' view only once the FSF carries
// every name of it). A row leaves THIS file only at firstSeen + 90 days or by founder suppress,
// never because it is absent from today's `added` (an act dropping out of report.added keeps its rows). An id that left that way is
// retired (tombstone): it is never added again.
// Row = one name of one entry; rows of one entry share the id `oj:<celex>:<regime>:<annex>:<section>:<no>:<h8>`, h8 = first 8 hex of
// sha256 over the entry's sorted, de-duplicated normalised names joined by "\n".
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { fsfNameSet } from "./fsf-names.mjs"
import { normaliseName } from "./normalise.mjs"
import { expandNames, isJunkName } from "./variants.mjs"

export const WINDOW_DAYS = 30 // an act older than this on first sight is not a "recent addition" (upper bound next to the FSF file date)
export const KEEP_DAYS = 90
export const RETIRED_DAYS = 365 // a tombstone older than this is forgotten (the build's `added` list never reaches back that far)
export const MAX_ROWS = 3000 // = SUPPLEMENT_MAX_ROWS in @dekimuhq/sanctions 0.8.0 (id + aiterms bumped 26-12); room for the gap back to 2026-05-01
export const GAP_RESERVE = 300 // rows the name-absence rule never takes: date-rule rows of the next acts need room (they cannot be dropped)
export const MIN_FSF_NAMES = 10_000 // a copy with fewer distinct names is not an FSF file (the 16-12 copy has ~30,000): the rule stays off
export const MIN_NAME = 3 // normalised length, as the apps refuse shorter names
const DAY = 86_400_000
const DATE = /^\d{4}-\d{2}-\d{2}$/
const isDay = (d) => typeof d === "string" && DATE.test(d) && !Number.isNaN(Date.parse(d)) && new Date(Date.parse(d)).toISOString().slice(0, 10) === d
const days = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY) // whole days from -> to, both YYYY-MM-DD

// Cellar may hand over a datetime ("2026-12-20T00:00:00Z"): the day is its first 10 characters. Anything else is "no date".
const dayOf = (d) => (typeof d === "string" && isDay(d.slice(0, 10)) && (d.length === 10 || /^[T ]/.test(d[10])) ? d.slice(0, 10) : null)
const text = (s) => typeof s === "string" && s.trim().length > 0

// The apps' row schema (@dekimuhq/sanctions OjSupplementSchema): a row failing it would make the apps refuse the WHOLE file.
export const validRow = (r) =>
  !!r &&
  typeof r.id === "string" && /^oj:\S+$/.test(r.id) &&
  typeof r.name === "string" && normaliseName(r.name).length >= MIN_NAME &&
  text(r.celex) && text(r.regime) && text(r.annex) &&
  (r.ojDate === null || isDay(r.ojDate)) &&
  isDay(r.firstSeen) &&
  (r.status === "applied" || r.status === "held")

/** Same as the package's supplementRowsSha256: sha256 over the sorted, unique `id|normaliseName(name)` lines. */
export const rowsSha256 = (rows) =>
  `sha256:${createHash("sha256").update([...new Set(rows.map((r) => `${r.id}|${normaliseName(r.name)}`))].sort().join("\n"), "utf8").digest("hex")}`

/**
 * "The FSF carries this entry": it holds the entry's first screened name, or at least half of its screened names. Looser ("any one
 * name") would let a shared generic alias hide a whole entry; stricter ("every name") takes nearly every old entry, because the
 * variant spellings we add are rarely printed by the FSF (4,597 rows against the apps' cap of 2,000 on the 25-12 build).
 * Business-legal's person test (re-read 25-12, N1) is the model.
 */
export const carriedBy = (fsfNames, keys) => fsfNames.has(keys[0]) || keys.filter((n) => fsfNames.has(n)).length * 2 >= keys.length

/**
 * regime|annex|h8 of an `added`-shaped entry: its identity apart from the id's celex/section/number spelling (h8 hashes the screened
 * names). Two values, one with person-only variants and one without: a replaceNamed act does not print the section, so the date rule
 * may have hashed the same entry as a non-person while the pool knows it is one.
 */
export function twinsOf(a) {
  return [true, false].map((person) => {
    const keys = new Set()
    for (const n of expandNames(a.names ?? [], { person })) {
      const norm = normaliseName(n)
      if (!isJunkName(n) && norm.length >= MIN_NAME) keys.add(norm)
    }
    return `${a.regime}|${a.annex}|${createHash("sha256").update([...keys].sort().join("\n")).digest("hex").slice(0, 8)}`
  })
}

/** The pool entries the FSF does not carry, in the shape of an `added` row (gap: true). Freeze annexes with a source act dated on/after the floor only. */
export function gapRowsOf(pool, fsfNames, gapFrom) {
  const rows = []
  for (const e of pool ?? []) {
    const ojDate = dayOf(e.ojDate)
    if (!e.freeze || !ojDate || ojDate < gapFrom) continue
    const keys = [...new Set(expandNames(e.names ?? [], { person: e.section === "P" }).filter((n) => !isJunkName(n)).map(normaliseName).filter((n) => n.length >= MIN_NAME))]
    if (!keys.length || carriedBy(fsfNames, keys)) continue
    rows.push({ celex: e.celex, ojDate, op: "pool", regime: e.regime, annex: e.annex, section: e.section, no: e.no, names: e.names, freeze: true, status: "applied", gap: true })
  }
  return rows
}

/**
 * @param {{added: object[], previous?: {rows: object[]}|null, suppress?: Iterable<string>, retired?: Record<string,string>, today: string, buildSha256: string, fsfFileDate: string, now?: string, fsfNames?: Set<string>|null}} p
 *   fsfNames: normalised names of the FSF copy dated fsfFileDate; gapPool: build's gap-pool.json; gapFrom: the rule's floor date. Any of
 *   fsfNames/gapFrom missing = the name-absence rule is off.
 * @returns {{file: object, counts: object, retired: Record<string,string>}} counts: rows, newRows, gapRows, gapDropped, gapEvicted, droppedJunk, nameless, aged, suppressed, invalid
 */
export function buildSupplement({ added, previous = null, suppress = [], retired = {}, today, buildSha256, fsfFileDate, now, fsfNames = null, gapPool = [], gapFrom = null }) {
  // The apps need a non-empty buildSha256: without the build's hash there is nothing to publish.
  if (typeof buildSha256 !== "string" || !buildSha256) throw new Error("refusing to publish: the build gave no snapshotSha256")
  if (!isDay(fsfFileDate)) throw new Error("refusing to publish: no valid FSF file date")
  const counts = { rows: 0, newRows: 0, gapRows: 0, gapDropped: 0, gapEvicted: 0, droppedJunk: 0, nameless: 0, aged: 0, suppressed: 0, invalid: 0 }
  // Rows carried forward are checked like new ones: a bad row in the stored copy must not poison the file.
  const prevRows = (previous?.rows ?? []).filter((r) => validRow(r) || (counts.invalid++, false))
  const out = new Map() // id -> rows
  const fresh = new Set() // ids today's `added` list produced
  const gapIds = new Set() // new ids taken by the name-absence rule only (the date test would have skipped them)
  const gone = { ...retired } // tombstones: id -> date it left
  // The name-absence entries the FSF still does not carry today. Their rows do NOT age out: the live clause says a listing is screened
  // "until that list includes them", so one the FSF never carries must not drop at day 90 (legal review 25-12). They leave when the FSF
  // carries them (the apps expire the row, and the entry leaves the pool), a later act deletes them, or the founder suppresses them.
  const pool = fsfNames && isDay(gapFrom) ? gapRowsOf(gapPool, fsfNames, gapFrom) : []
  const poolTwins = new Set(pool.flatMap(twinsOf))
  // A row leaves at firstSeen + 90 days, and an act still in `added` must not bring it back the next day.
  // A day the rule is configured but cannot run (no FSF copy for the new file date yet, no pool) has no pool to exempt from: age nothing
  // that day, or every gap row of 90 days would be tombstoned for a year by a missing file. Over-screening for a day is the safe side.
  const ruleDown = isDay(gapFrom) && !fsfNames
  const aged = new Set(ruleDown ? [] : prevRows.filter((r) => days(r.firstSeen, today) >= KEEP_DAYS && !poolTwins.has(`${r.regime}|${r.annex}|${r.id.split(":").at(-1)}`)).map((r) => r.id))
  for (const id of aged) gone[id] ??= today
  // An entry's identity apart from its id: the date rule and the pool can spell the same entry's id differently (the section and
  // number a replaceNamed act does not print), but both hash the same names. regime|annex|h8 of every id already carried, aged out,
  // suppressed or retired keeps a name-absence entry from coming back (or doubling) under its other spelling.
  const twinOfId = (id) => {
    const p = id.split(":")
    return `${p[2]}|${p[3]}|${p.at(-1)}`
  }
  const prevIds = new Set(prevRows.map((r) => r.id).filter((id) => !aged.has(id)))
  const suppressed = new Set(suppress)
  const knownTwins = new Set([...prevRows.map((r) => r.id), ...Object.keys(gone), ...suppressed].map(twinOfId))
  const suppressedHit = new Set()
  const firstSeenOf = new Map(prevRows.map((r) => [r.id, r.firstSeen]))
  const skip = (id) => {
    if (suppressed.has(id)) suppressedHit.add(id)
    return !!gone[id] || suppressed.has(id)
  }

  // Name-absence rows follow the date rule's rows, so an entry both produce is taken once (as a date row).
  const taken = new Set() // regime|annex|h8 of an entry already taken
  for (const a of [...added, ...pool]) {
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
    const part = (x) => String(x ?? "").replace(/\s+/g, "_") // an id must have no whitespace (the apps' schema)
    const id = `oj:${part(a.celex)}:${part(a.regime)}:${part(a.annex)}:${part(a.section)}:${part(a.no)}:${h8}`
    if (out.has(id)) continue // the same entry printed twice in one build
    const ojDate = dayOf(a.ojDate)
    // A NEW row needs an act dated on or after the FSF file date (the same inclusive test as oj-check's inWindow: the FSF the apps
    // screen with carries older acts) and within the window (a first run must not load months of history). An id an earlier
    // run already took skips both, so its status still updates and a later FSF date never removes it.
    // The name-absence rule takes an entry the date test would skip, once, when the FSF copy lacks one of its names.
    const byGap = a.gap === true
    const byDate = !byGap && (!ojDate || (ojDate >= fsfFileDate && days(ojDate, today) <= WINDOW_DAYS))
    if (!prevIds.has(id) && !byDate && !byGap) continue
    const twins = [`${a.regime}|${a.annex}|${h8}`, ...twinsOf(a)]
    if (skip(id)) continue // retired (aged out or suppressed earlier) or suppressed now
    if (byGap && twins.some((t) => taken.has(t) || knownTwins.has(t))) continue // already carried, taken today, suppressed or retired, maybe under another id spelling
    const firstSeen = firstSeenOf.get(id) ?? today
    const rows = [...kept.values()].map((name) => ({ id, name, celex: a.celex, ojDate, firstSeen, regime: a.regime, annex: a.annex, status: a.status === "applied" ? "applied" : "held" }))
    const good = rows.filter(validRow)
    counts.invalid += rows.length - good.length
    if (!good.length) continue
    fresh.add(id)
    for (const t of twins) taken.add(t)
    if (byGap && !prevIds.has(id)) gapIds.add(id)
    out.set(id, good)
  }
  // Rows of an earlier run stay unless they aged out (above) or were suppressed: absence from today's list is not removal. An id
  // today's list produced again keeps its rows from today (same names by construction, since the id hashes them).
  for (const r of prevRows) {
    if (aged.has(r.id) || fresh.has(r.id) || gone[r.id]) continue
    if (isJunkName(r.name)) {
      counts.droppedJunk++ // a row an earlier build took before the junk test knew its label ("spelling", "Japanese)") is re-judged, not carried 90 days
      continue
    }
    if (suppressed.has(r.id)) {
      suppressedHit.add(r.id)
      continue
    }
    if (!out.has(r.id)) out.set(r.id, [])
    out.get(r.id).push(r)
  }
  for (const id of suppressedHit) gone[id] ??= today
  for (const [id, d] of Object.entries(gone)) if (isDay(d) && days(d, today) > RETIRED_DAYS) delete gone[id]
  counts.aged = aged.size
  counts.suppressed = suppressedHit.size

  // The apps refuse a file over the cap outright (SUPPLEMENT_MAX_ROWS in @dekimuhq/sanctions), so a backlog of name-absence entries
  // must never push out today's rows: drop NEW gap entries (oldest act first) until the file is GAP_RESERVE under the cap, so the date
  // rule of a later day (which cannot be dropped) still fits. The OLDEST acts are held back first (newer listings matter more); they are
  // tried again tomorrow. gapDropped counts entries, not rows.
  let total = [...out.values()].reduce((n, v) => n + v.length, 0)
  const oldestFirst = (x, y) => String(out.get(x)[0].ojDate ?? "").localeCompare(String(out.get(y)[0].ojDate ?? "")) || (x < y ? -1 : 1)
  for (const id of [...gapIds].sort(oldestFirst)) {
    if (total <= MAX_ROWS - GAP_RESERVE) break
    total -= out.get(id).length
    out.delete(id)
    gapIds.delete(id)
    counts.gapDropped++
  }
  // Rows only the exemption kept (carried rows past KEEP_DAYS: on a normal day they would have aged out, and on a day the rule is down
  // ageing is skipped) yield before the file is refused: a new listing of a later act cannot wait, they come back when there is room
  // if the pool still has them (not tombstoned). Oldest act first. gapEvicted counts entries. Rows inside their 90 days never yield.
  const evictable = [...out.keys()].filter((id) => prevIds.has(id) && out.get(id).every((r) => days(r.firstSeen, today) >= KEEP_DAYS)).sort(oldestFirst)
  for (const id of evictable) {
    if (total <= MAX_ROWS) break
    total -= out.get(id).length
    out.delete(id)
    counts.gapEvicted++
  }
  const rows = [...out.values()].flat().sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
  if (rows.length > MAX_ROWS) throw new Error(`refusing to publish: ${rows.length} rows is over the ${MAX_ROWS} cap`)
  counts.rows = rows.length
  counts.newRows = rows.filter((r) => !prevIds.has(r.id)).length
  counts.gapRows = rows.filter((r) => gapIds.has(r.id)).length
  return { file: { v: 1, builtAt: now ?? new Date().toISOString(), buildSha256, fsfFileDate, rows }, counts, retired: gone }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const HERE = dirname(fileURLToPath(import.meta.url))
  const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d)
  const BUILD = arg("--build", join(HERE, "../../out/sanctions-oj/build"))
  const STATE = arg("--state", join(HERE, "../../out/sanctions-oj/keep"))
  const TODAY = arg("--today", new Date().toISOString().slice(0, 10))
  const SUPPRESS = arg("--suppress", null)
  const FALLBACK = arg("--previous-fallback", null)
  const FSF_ARG = arg("--fsf-date", null)
  const FSF_DIR = arg("--fsf-dir", join(HERE, "../../out"))
  const GAP_FROM = arg("--gap-from", null)
  const NOW = arg("--now", undefined) // fixes builtAt for tests
  const summaryPath = join(BUILD, "supplement.json")
  // A summary from an earlier day must never be read as today's: clear it first, and leave {ok:false} when nothing is built.
  await rm(summaryPath, { force: true })
  const die = async (m) => {
    console.error(`supplement: ${m}`)
    await mkdir(BUILD, { recursive: true }).then(() => writeFile(summaryPath, JSON.stringify({ ok: false, error: m.slice(0, 200) }) + "\n")).catch(() => {})
    process.exit(1)
  }
  if (!DATE.test(TODAY)) await die(`--today ${TODAY}: expected YYYY-MM-DD`)
  if (GAP_FROM !== null && !isDay(GAP_FROM)) await die(`--gap-from ${GAP_FROM}: expected YYYY-MM-DD`)
  const json = async (p, d) => {
    const t = await readFile(p, "utf8").catch(async (e) => (e.code === "ENOENT" ? null : await die(`${p}: ${e.message}`)))
    if (t === null) return d
    try {
      return JSON.parse(t)
    } catch {
      return await die(`${p} is not valid JSON`)
    }
  }
  const report = await json(join(BUILD, "report.json"), null)
  if (!report || !Array.isArray(report.added)) await die("no report.json with an added list (the build crashed or predates the check)")
  if (typeof report.snapshotSha256 !== "string" || !report.snapshotSha256) await die("report.json has no snapshotSha256: nothing to publish")
  // The FSF file date the box's OJ check works from (the apps' FSF is at or near it). Without it nothing is published.
  const fsfFileDate = FSF_ARG ?? (await json(join(STATE, "oj-check", "state.json"), null))?.fsfFileDate
  if (!isDay(fsfFileDate)) await die("no valid FSF file date (--fsf-date, or fsfFileDate in <state>/oj-check/state.json)")
  // The name-absence rule needs the FSF copy dated fsfFileDate (the one the apps screen with). Without it, or with one that does not
  // read as an FSF file, the rule is off and the date rule runs alone: today's behaviour. The summary says which, so the manifest
  // row and the journal show a rule that silently stopped.
  let fsfNames = null
  let gapPool = []
  let gapRule = GAP_FROM ? "off: no FSF copy" : "off: no --gap-from"
  const stamp = fsfFileDate.replaceAll("-", "")
  const fsfFile = !GAP_FROM ? undefined : (await readdir(FSF_DIR).catch(() => [])).filter((f) => f.startsWith(`fsf-${stamp}-`) && f.endsWith(".csv")).sort()[0]
  if (fsfFile) {
    const text = await readFile(join(FSF_DIR, fsfFile), "utf8").catch(() => null)
    const got = text === null ? null : fsfNameSet(text)
    if (got && got.names.size >= MIN_FSF_NAMES) {
      const pool = await json(join(BUILD, "gap-pool.json"), null)
      if (Array.isArray(pool) && pool.length === 0) gapRule = "off: gap-pool.json is empty"
      else if (Array.isArray(pool)) {
        gapPool = pool
        fsfNames = got.names
        gapRule = `on from ${GAP_FROM}: ${fsfFile} sha256:${createHash("sha256").update(text).digest("hex")}`
      } else gapRule = "off: the build wrote no gap-pool.json"
    } else gapRule = `off: ${fsfFile} does not read as an FSF file (${got ? got.names.size : "unreadable"} names)`
  }
  console.error(`supplement: name-absence rule ${gapRule}`)
  const dir = join(STATE, "supplement")
  const path = join(dir, "supplement.json")
  // The local copy when there is one; else the clone's (fast-forwarded by supplement-push.sh); else the first run. A file that exists
  // but does not parse stops the run, never starts over.
  let previous = await json(path, null)
  if (!previous && FALLBACK) previous = await json(FALLBACK, null)
  if (previous && !Array.isArray(previous.rows)) await die("the stored supplement has no rows array")
  const retired = await json(join(dir, "retired.json"), {})
  if (!retired || typeof retired !== "object" || Array.isArray(retired)) await die("retired.json: expected an object of id -> date")
  const sup = SUPPRESS ? await json(SUPPRESS, []) : [] // an absent suppress.json is []
  const list = Array.isArray(sup) ? sup : sup?.ids
  const ids = Array.isArray(list) ? list.map((x) => (typeof x === "string" ? x : typeof x?.id === "string" ? x.id : null)) : null
  if (!ids || ids.includes(null)) await die("suppress.json: expected an array of ids or of {id,…} objects")
  let res
  try {
    res = buildSupplement({ added: report.added, previous, suppress: ids, retired, today: TODAY, buildSha256: report.snapshotSha256, fsfFileDate, now: NOW, fsfNames, gapPool, gapFrom: GAP_FROM })
  } catch (e) {
    await die(e.message)
  }
  if (previous?.builtAt && res.file.builtAt < previous.builtAt) await die("builtAt older than the stored copy")
  const write = async (p, body) => {
    await writeFile(p + ".tmp", body)
    await rename(p + ".tmp", p)
  }
  await mkdir(dir, { recursive: true })
  await write(join(dir, "retired.json"), JSON.stringify(res.retired, null, 1) + "\n")
  await write(path, JSON.stringify(res.file, null, 1) + "\n")
  // Counts and the rows' hash only: this is what record.mjs puts in the public manifest.
  const summary = { ok: true, ...res.counts, gapRule, rowsSha256: rowsSha256(res.file.rows) }
  await writeFile(summaryPath, JSON.stringify(summary) + "\n")
  console.log(JSON.stringify(summary))
}
