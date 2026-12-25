#!/usr/bin/env node
// Build the route-2 screening list from the Official Journal.
//   node scripts/sanctions-oj/build.mjs [--cache DIR] [--out DIR] [--offline] [--refresh] [--prev report.json]
// --refresh: ask Cellar for the act list again (a daily run); consolidations and acts already in the cache never change and are kept.
// base consolidation per regime (parse.mjs) + amending acts newer than it (act.mjs, layer.mjs)
// → snapshot.json {fetchedAt, source, entries:[{id,name}]} (the shape the apps' matcher reads),
//   lineage.jsonl (one row per entry), derived.jsonl (names split out of an alias list, tagged derived-split with parent name + act + entry), report.json (counts, unparsed acts, guards).
// Exit 1 when a guard refuses the build; a refused build never counts as a refresh.
import { createHash } from "node:crypto"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { actMeta, actsSince, fetchXhtml, sparql } from "./cellar.mjs"
import { parseAct } from "./act.mjs"
import { actNewer, applyAct, entriesOf, keyOf, stateFrom } from "./layer.mjs"
import { parseRegime } from "./parse.mjs"
import { expandNames, isJunkName } from "./variants.mjs"
import { normaliseName } from "./normalise.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d)
const CACHE = arg("--cache", join(HERE, "../../out/sanctions-oj"))
const OUT = arg("--out", join(CACHE, "build"))
const OFFLINE = process.argv.includes("--offline")
const REFRESH = process.argv.includes("--refresh") && !OFFLINE
const PREV = arg("--prev", null)
const DAY = 86_400_000

const read = async (p) => readFile(p, "utf8").catch(() => null)
async function cached(path, fetcher) {
  const have = await read(path)
  if (have) return have
  if (OFFLINE) return null
  const got = await fetcher()
  if (got) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, got)
  }
  return got
}

const { regimes: table, knownUnparsedAnnexes = {}, nonFreezeAnnexes = {}, nonFreezeRegimes = {}, supplements = [] } = JSON.parse(await readFile(arg("--regimes", join(HERE, "regimes.json")), "utf8"))
const regimeId = (r) => r.base.slice(1) // "32014R0269" → "2014R0269"
const consDate = (r) => r.consolidation.slice(-8).replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3")
const refOf = (id) => (id.slice(0, 4) >= "2015" ? `${id.slice(0, 4)}/${+id.slice(5)}` : `${+id.slice(5)}/${id.slice(0, 4)}`)

// A crash before the end must not leave the previous run's report and snapshot to be read as this run's.
await Promise.all(["report.json", "snapshot.json", "lineage.jsonl", "deletions.jsonl", "oj-check.json", "supplement.json"].map((f) => rm(join(OUT, f), { force: true })))

const problems = [] // guard failures (build refused)
const droppedJunk = [] // parsed "names" that are stopwords, legal forms or one character (variants.mjs isJunkName); listed in report.json
const warnings = []

// 1. Base consolidations.
const base = {}
for (const r of table) {
  const html = await cached(join(CACHE, "cons", `${r.consolidation}.xhtml`), () => fetchXhtml(r.consolidation))
  if (!html) {
    problems.push(`${regimeId(r)}: consolidation ${r.consolidation} not available`)
    continue
  }
  const parsed = parseRegime(html, { regime: regimeId(r) })
  base[regimeId(r)] = { r, parsed, html: createHash("sha256").update(html).digest("hex") }
  if (!parsed.entries.length && !r.expectEmpty?.reason) problems.push(`${regimeId(r)}: no entries parsed and no expectEmpty reason in regimes.json (condition 3)`)
}

// 2. Amending acts newer than each consolidation (31 days of overlap; applying twice is idempotent).
const since = table.map(consDate).sort()[0]
const sinceDate = new Date(new Date(since).getTime() - 31 * DAY).toISOString().slice(0, 10)
let actList = REFRESH ? null : JSON.parse((await read(join(CACHE, "acts.json"))) ?? "null")
if (!actList && !OFFLINE) {
  const known = JSON.parse((await read(join(CACHE, "acts.json"))) ?? "[]")
  const fresh = await actsSince(sinceDate, table.map((r) => refOf(regimeId(r))))
  // An act Cellar listed once stays listed: a partial or empty answer must not make an act vanish from the build.
  actList = [...fresh, ...known.filter((k) => !fresh.some((f) => f.celex === k.celex))]
  await mkdir(CACHE, { recursive: true })
  await writeFile(join(CACHE, "acts.json"), JSON.stringify(actList))
}
actList ??= []
const acts = []
const missingActs = [] // listed by Cellar but no English XHTML: not read, so not applied
for (const a of actList) {
  const html = await cached(join(CACHE, "acts", `${a.celex}.xhtml`), () => fetchXhtml(a.celex))
  if (!html) {
    missingActs.push(a.celex)
    continue
  }
  acts.push({ ...parseAct(html, { celex: a.celex }), listedDate: a.date })
}

// OJ date, entry-into-force date and ELI per CELEX, cached in act-meta.json (immutable once published).
const meta = {}
const metaPath = join(CACHE, "act-meta.json")
Object.assign(meta, JSON.parse((await read(metaPath)) ?? "{}"))
async function ensureMeta(celexes) {
  const missing = celexes.filter((c) => !meta[c] || (!meta[c].effective && !meta[c].asked))
  if (!missing.length || OFFLINE) return
  // Small batches: an 80-CELEX IN() query timed out at 90 s on Cellar. Saved after each batch so a retry resumes.
  for (let i = 0; i < missing.length; i += 20) {
    const part = missing.slice(i, i + 20)
    for (let attempt = 1; ; attempt++) {
      try {
        const got = await actMeta(part)
        for (const c of part) meta[c] = { ...(got[c] ?? meta[c] ?? {}), asked: true } // asked once: a date Cellar does not have is not asked for again
        break
      } catch (e) {
        if (attempt === 3) throw e
      }
    }
    await writeFile(metaPath, JSON.stringify(meta))
  }
}

// An act that deletes an entry takes effect on entry into force, not on publication: until then the entry is still listed.
// Additions and replacements are applied from publication (listing early is the safe side). --today fixes the date for tests.
const TODAY = arg("--today", new Date().toISOString().slice(0, 10))
await ensureMeta(acts.map((a) => a.celex))
const pendingDeletes = []

// 3. Layer per regime, in publication order.
const result = {}
const unparsed = []
const textOnly = []
const replacements = [] // replaceNamed before/after, per applied act (names lost, dates of birth)
const deletions = [] // every entry an applied act removed (explains an FSF entity route 2 does not carry)
// Daily OJ check (founder 25-12-2026, ruling 2026-12-25-sanctions-fsf-file-date-lag-review): every entry an act adds or replaces,
// applied or held back, so a new listing is visible while the build is red. oj-check.mjs reads it from report.json.
const added = []
for (const [id, b] of Object.entries(base)) {
  const state = stateFrom(b.parsed.entries)
  const inScope = new Set(b.parsed.annexes.map((a) => a.id))
  const known = { other: new Set(b.parsed.known.other), emptyPerson: new Set(b.parsed.known.emptyMarked.filter((x) => !inScope.has(x))) }
  // A person-list annex that parsed to nothing and is not marked empty is a silent hole. Those already looked at are written
  // down in regimes.json (knownUnparsedAnnexes, with the check that cleared them); a new one refuses the build.
  for (const f of b.parsed.known.failed) {
    const msg = `${id}: annex ${f.id} (${f.title || "untitled"}) looks like a person list but parsed to no entries and is not marked empty`
    const why = knownUnparsedAnnexes[`${id}|${f.id}`]
    if (why) warnings.push(`${msg} (known: ${why})`)
    else problems.push(`${msg}; add it to knownUnparsedAnnexes in regimes.json only after comparing it with the FSF`)
  }
  const stats = { added: 0, replaced: 0, deleted: 0, already: 0, acts: [] }
  // Every screenable (expanded, non-junk) normalised name of this regime's base consolidation: supplement.mjs uses it to skip the
  // entries a replaceAll act merely reprints (inBase), so only entries the base does not carry become supplement rows.
  let baseNames = null
  const screened = (names, person) => expandNames(names, { person }).filter((n) => !isJunkName(n)).map(normaliseName).filter(Boolean)
  const inBase = (names, person) => {
    baseNames ??= new Set(b.parsed.entries.flatMap((x) => screened(x.names, x.section === "P")))
    return screened(names, person).every((n) => baseNames.has(n))
  }
  const mine = acts
    .filter((a) => a.targets.includes(id) || a.ops.some((o) => o.regime === id))
    .filter((a) => (a.ojDate ?? a.listedDate) > new Date(new Date(consDate(b.r)).getTime() - 31 * DAY).toISOString().slice(0, 10))
    .sort((x, y) => (x.ojDate ?? "").localeCompare(y.ojDate ?? "") || x.celex.localeCompare(y.celex))
  for (const a of mine) {
    // Every add/replace except on an annex that is not a person list (goods, vessels): held back = "held", set to "applied" below.
    const rowsOf = new Map()
    for (const o of a.ops) {
      if (o.regime !== id || (known.other.has(o.annex) && !inScope.has(o.annex))) continue
      const es = o.op === "replaceNamed" ? [o.entry] : ["add", "replace", "replaceAll"].includes(o.op) ? o.entries ?? [] : []
      const rows = es.map((e) => ({ celex: a.celex, ojDate: meta[a.celex]?.ojDate ?? a.ojDate ?? a.listedDate, op: o.op, regime: id, annex: o.annex, section: e.section || o.section || "", no: e.no, names: e.names, dob: e.dob ?? null, listedOn: e.listedOn || null, freeze: !nonFreezeAnnexes[`${id}|${o.annex}`], status: "held", ...(o.op === "replaceAll" && { inBase: inBase(e.names, (e.section || o.section) === "P") }) }))
      rowsOf.set(o, rows)
      added.push(...rows)
    }
    // A CAS-numbered batch act.mjs set aside as goods, on an annex the consolidation prints as a person list: never trust the
    // guard there (chemical companies could all carry CAS numbers). Held back, so the build is red and oj-check lists the act.
    const goodsOnPersons = (a.notNames ?? []).filter((g) => g.regime === id && (inScope.has(g.annex) || known.emptyPerson.has(g.annex)))
    if (goodsOnPersons.length) {
      unparsed.push({ celex: a.celex, regime: id, ojDate: a.ojDate, reasons: goodsOnPersons.map((g) => `CAS-numbered list on person annex ${g.annex} (points ${g.points.join(",")}): not read as goods, not read as names`) })
      continue
    }
    // An unsupported instruction that names an annex which is not a person list (goods, vessels, ...) is out of scope;
    // it must not hold back the in-scope operations of the same act.
    const unsupported = a.unsupported.filter((u) => !(u.annex && known.other.has(u.annex) && !inScope.has(u.annex)))
    if (unsupported.length) {
      const textual = unsupported.every((u) => /no ANNEX section \(/.test(u.reason))
      ;(textual ? textOnly : unparsed).push({ celex: a.celex, regime: id, ojDate: a.ojDate, reasons: unsupported.map((u) => `${u.reason}${u.annex ? ` (annex ${u.annex})` : ""}`) })
      continue
    }
    if (unsupported.length !== a.unsupported.length) stats.outOfScope = (stats.outOfScope ?? 0) + 1
    // An operation on a person-list annex that parsed empty, or on an annex the consolidation does not have, is a listing
    // we cannot place: hold the act back instead of dropping it.
    // Only additions may go into a person annex the consolidation prints empty ("[…]"); anything else on it cannot be checked.
    const unplaced = a.ops.filter((o) => o.regime === id && !inScope.has(o.annex) && !known.other.has(o.annex) && !(o.op === "add" && known.emptyPerson.has(o.annex)))
    if (unplaced.length) {
      unparsed.push({ celex: a.celex, regime: id, ojDate: a.ojDate, reasons: unplaced.map((o) => `${o.op} on annex ${o.annex}: not a parsed person list in the consolidation`) })
      continue
    }
    let ops = a.ops.filter((o) => o.regime === id && (inScope.has(o.annex) || (o.op === "add" && known.emptyPerson.has(o.annex))))
    const dayAfter = (d) => (d ? new Date(new Date(d).getTime() + DAY).toISOString().slice(0, 10) : null)
    const eif = meta[a.celex]?.effective ?? dayAfter(meta[a.celex]?.ojDate ?? a.ojDate ?? a.listedDate)
    if (eif && eif > TODAY && ops.some((o) => o.op === "delete" || o.op === "deleteNamed")) {
      pendingDeletes.push({ celex: a.celex, regime: id, effective: eif })
      ops = ops.filter((o) => o.op !== "delete" && o.op !== "deleteNamed")
    }
    if (!ops.length) continue // touches an annex that is not a parsed person list (goods, vessels, ...)
    const cDate = consDate(b.r)
    // In force by the consolidation date = already in it (see actNewer); an act published by then but in force later is not.
    const newer = actNewer(a.ojDate, meta[a.celex]?.effective, cDate)
    // A full-list act already in the consolidation; applying it again would remove what later acts added.
    ops = ops.filter((o) => !(o.op === "replaceAll" && !newer))
    // Its removals are deletions: they wait for entry into force like any other.
    if (eif && eif > TODAY && ops.some((o) => o.op === "replaceAll")) {
      pendingDeletes.push({ celex: a.celex, regime: id, effective: eif })
      ops = ops.filter((o) => o.op !== "replaceAll")
    }
    if (!ops.length) continue
    const res = applyAct(state, { ...a, ops, newer }, null)
    if (res.conflicts.length) unparsed.push({ celex: a.celex, regime: id, ojDate: a.ojDate, reasons: res.conflicts.slice(0, 5) })
    else {
      for (const k of ["added", "replaced", "deleted", "already"]) stats[k] += res[k]
      for (const o of ops) for (const r of rowsOf.get(o) ?? []) r.status = "applied"
      for (const r of res.replacements ?? []) replacements.push({ regime: id, ...r })
      for (const r of res.removed ?? []) deletions.push({ ...r, celex: a.celex, ojDate: a.ojDate })
      stats.acts.push(a.celex)
    }
  }
  result[id] = { entries: entriesOf(state), stats, base: b }
}

// Acts Cellar lists for us that no regime of ours claims, and acts we could not read at all: nothing may vanish.
const claimed = new Set()
for (const a of acts) if (Object.keys(base).some((id) => a.targets.includes(id) || a.ops.some((o) => o.regime === id))) claimed.add(a.celex)
const baseActs = new Set(table.map((r) => r.base)) // a regime's own founding regulation is listed by Cellar too; it is not an amendment
const unmatchedActs = acts.filter((a) => !claimed.has(a.celex) && !baseActs.has(a.celex)).map((a) => ({ celex: a.celex, targets: a.targets, ojDate: a.ojDate }))
// A held-back act newer than its regime's consolidation is a change the list does not carry: the build is red until it is read.
for (const u of unparsed) if (actNewer(u.ojDate, meta[u.celex]?.effective, consDate(base[u.regime].r))) problems.push(`${u.celex} (${u.regime}, OJ ${u.ojDate}) is newer than the consolidation and could not be applied: ${u.reasons[0]}`)
for (const c of missingActs) problems.push(`${c}: listed by Cellar but no English text could be read`)
for (const a of unmatchedActs) problems.push(`${a.celex}: names no regime in regimes.json (targets ${a.targets.join(",") || "none"})`)

// 4. Lineage completeness (condition 1): every source act needs OJ date + Cellar URI.
const celexOf = (e) => {
  const c = e.lineage?.celex
  return c ? decodeURIComponent(c).replace(/R\(\d+\)$/, "") : null
}
const need = new Set(Object.keys(result).map((id) => `3${id}`))
for (const { entries } of Object.values(result)) for (const e of entries) if (celexOf(e)) need.add(celexOf(e))
await ensureMeta([...need])

const rows = []
const lineageRows = []
const gapPool = [] // every entry of the final list with its source act: the supplement's name-absence rule reads it (also when the build is red)
const derivedRows = [] // names split out of an alias list the OJ prints as one string (tag derived-split)
let ambiguous = 0
for (const [id, { entries, base: b }] of Object.entries(result)) {
  const seen = new Map()
  for (const e of entries) {
    const k = keyOf(id, e.annex, e.section, e.no)
    seen.set(k, (seen.get(k) ?? 0) + 1)
  }
  for (const e of entries) {
    const k = keyOf(id, e.annex, e.section, e.no)
    const dup = seen.get(k) > 1
    if (dup) ambiguous++
    const eid = dup ? `${k}#${e.table}` : k
    const c = celexOf(e)
    const m = c ? meta[c] : null
    const own = `3${id}` // entries without an amendment marker come from the regulation itself
    const ojDate = e.lineage?.ojDate ?? m?.ojDate ?? (c ? null : meta[own]?.ojDate ?? null)
    const lin = {
      id: eid,
      regime: id,
      annex: e.annex,
      entry: e.no,
      sourceAct: c ?? own,
      ojDate,
      listedOn: e.listedOn || null,
      baseConsolidation: e.lineage?.marker === "act" ? null : b.r.consolidation,
      cellar: `https://publications.europa.eu/resource/celex/${c ?? own}`,
    }
    const absent = ["sourceAct", "ojDate", "cellar"].filter((f) => !lin[f])
    if (absent.length) problems.push(`${eid}: lineage missing ${absent.join(",")}`)
    lineageRows.push(lin)
    gapPool.push({ id: eid, celex: lin.sourceAct, ojDate: lin.ojDate, regime: id, annex: e.annex, section: e.section, no: e.no, names: e.names, freeze: !nonFreezeAnnexes[`${id}|${e.annex}`] && !nonFreezeRegimes[id] })
    const derived = new Map()
    // An entry whose only names are non-names (OJ-redacted "██████") keeps them: it still has lineage and the name never matches anything.
    const all = expandNames(e.names, { person: e.section === "P", derived })
    const real = all.filter((n) => !isJunkName(n))
    for (const name of real.length ? real : all) rows.push({ id: eid, name })
    if (real.length) for (const name of all) if (isJunkName(name)) droppedJunk.push({ id: eid, name })
    for (const [name, parent] of derived) derivedRows.push({ id: eid, name, tag: "derived-split", parent, regime: id, annex: e.annex, entry: e.no, sourceAct: lin.sourceAct })
  }
}
// Supplements (legal re-review 19-12-2026): a name the FSF prints for an entry the OJ lists under another form. It only adds a
// name to an entry that already has full lineage; it never creates, deletes or hides an entry. Listed in report.json.
const have = new Set(rows.map((r) => r.id))
for (const sp of supplements) {
  for (const f of ["fsfEntity", "fsfFileSha256", "name", "target", "reason", "approvedBy", "addedOn"]) if (!sp[f]) problems.push(`supplement ${sp.name ?? "?"}: ${f} missing`)
  if (!have.has(sp.target)) problems.push(`supplement "${sp.name}": target ${sp.target} is not in the list`)
  else rows.push({ id: sp.target, name: sp.name })
}
const seenRow = new Set()
const entries = rows.filter((r) => (seenRow.has(r.id + "\0" + r.name) ? false : seenRow.add(r.id + "\0" + r.name)))

// 5. Count guard vs the previous build.
const prev = PREV ? JSON.parse((await read(PREV)) ?? "null") : null
const counts = Object.fromEntries(Object.entries(result).map(([id, v]) => [id, v.entries.length]))
// More than 2% down AND more than 5 entries gone: a small regime can lose 4 of 88 to one real deletion act.
if (prev) for (const [id, n] of Object.entries(prev.counts ?? {})) if (n > 0 && (counts[id] ?? 0) < n * 0.98 && n - (counts[id] ?? 0) > 5) problems.push(`${id}: ${counts[id] ?? 0} entries vs ${n} in the previous build (more than 2% and 5 entries down)`)
if (ambiguous) warnings.push(`${ambiguous} entries share a key across tables; acts cannot target them`)

const heldBack = new Set(unparsed.filter((u) => u.ojDate && u.ojDate > consDate(base[u.regime].r)).map((u) => u.celex))
const snapshot = {
  // The newest OJ date we actually handled: an act held back (newer than its consolidation) must not make the list look fresher.
  fetchedAt: [...acts.filter((a) => !heldBack.has(a.celex)).map((a) => a.ojDate), ...Object.entries(meta).filter(([c]) => !heldBack.has(c)).map(([, m]) => m.ojDate)].filter(Boolean).sort().at(-1) ?? null,
  source: "route2",
  entries,
}
const snapJson = JSON.stringify(snapshot)
const report = {
  builtAt: new Date().toISOString(),
  snapshotSha256: createHash("sha256").update(snapJson).digest("hex"),
  rows: entries.length,
  derivedSplit: derivedRows.length,
  entryCount: lineageRows.length,
  counts,
  stats: Object.fromEntries(Object.entries(result).map(([id, v]) => [id, v.stats])),
  annexes: Object.fromEntries(Object.entries(result).map(([id, v]) => [id, v.base.parsed.annexes.map((a) => `${a.id}:${a.count}`)])),
  unparsedActs: unparsed,
  replacements,
  textOnlyActs: textOnly,
  unverifiedEmpty: Object.entries(base).filter(([, v]) => !v.parsed.entries.length).map(([id, v]) => ({ regime: id, ...v.r.expectEmpty })),
  unmatchedActs,
  missingActs,
  pendingDeletes, // deletions published but not yet in force on the build date: still screened
  warnings,
  droppedJunk,
  supplements: supplements.map((x) => ({ ...x, flag: "fsf-attested" })),
  notNames: acts.filter((a) => a.notNames?.length).map((a) => ({ celex: a.celex, items: a.notNames })),
  added,
  problems,
}
await mkdir(OUT, { recursive: true })
await writeFile(join(OUT, "gap-pool.json"), JSON.stringify(gapPool) + "\n") // names: stays in out/ with report.json, never in git
await writeFile(join(OUT, "report.json"), JSON.stringify(report, null, 1) + "\n")
if (problems.length) {
  console.error(`REFUSED: ${problems.length} problem(s)\n` + problems.slice(0, 20).join("\n"))
  process.exit(1)
}
await writeFile(join(OUT, "snapshot.json"), snapJson)
await writeFile(join(OUT, "deletions.jsonl"), deletions.map((r) => JSON.stringify(r)).join("\n") + "\n")
await writeFile(join(OUT, "derived.jsonl"), derivedRows.map((r) => JSON.stringify(r)).join("\n") + (derivedRows.length ? "\n" : ""))
await writeFile(join(OUT, "lineage.jsonl"), lineageRows.map((r) => JSON.stringify(r)).join("\n") + "\n")
console.log(`ok: ${report.entryCount} entries, ${report.rows} rows, fetchedAt ${snapshot.fetchedAt}, unparsed acts ${unparsed.length}`)
