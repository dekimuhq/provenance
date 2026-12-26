#!/usr/bin/env node
// Route-2 condition 6 corpus run (ruling 2026-12-19 §2; business-legal 2026-12-25 C4–C8).
// The same matcher (@dekimuhq/sanctions screenAgainst, threshold 0.85, unchanged) screens the same queries against
//   (1) the EU FSF CSV copy, loaded the way the apps load a stored list (parseFsfCsv → JSON → parseStoredSnapshot), and
//   (2) the route-2 snapshot.json, loaded the same way,
// and the verdicts are compared. Nothing here changes the matcher or the list.
//
//   node scripts/sanctions-oj/corpus/run.mjs --matcher sanctions.bundle.mjs --fsf fsf.csv --snapshot build/snapshot.json
//        --lineage build/lineage.jsonl --out results.json [--names-out names.json] [--seed 20261222] [--now 2026-12-25T12:00:00Z]
// --matcher: an ESM bundle of dekimu-packages/packages/sanctions/src/index.ts, e.g.
//   NODE_PATH=<dir with zod 4>/node_modules esbuild <that file> --bundle --format=esm --platform=node --define:__PKG_VERSION__='"0.6.0"' --outfile=sanctions.bundle.mjs
// --out: counts and ids only (safe for the public repo). --names-out: the same with listed names (private only).
//
// Corpora (fixtures.json holds B and C):
//   A  300 FSF name rows drawn with the seed over all programmes; each queried exact, UPPER-CASE, with a legal form added,
//      word-reversed (2+ words) and with one letter dropped (a word of 4+ letters).
//   B  near-match fixtures.   C  benign names.
//   D  every 2- and 3-letter acronym A–Z (18,252) plus 3,000 random 4-letter ones (seeded).
// Coverage of an FSF entity by route 2 = a route-2 entry holding a name whose normalised form equals one of the entity's FSF names
// ("name"), else a matcher hit on one of its names ("fuzzy"), else "none".
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d)
const need = (n) => arg(n) ?? (console.error(`missing ${n}`), process.exit(2))
const SEED = Number(arg("--seed", "20261222"))
const NOW = Date.parse(arg("--now", "2026-12-25T12:00:00Z"))
const RUN_Q = !process.argv.includes("--skip-corpora") // --skip-corpora: census only (fast)
const sha = (b) => createHash("sha256").update(b).digest("hex")

const M = await import(pathToFileURL(resolve(need("--matcher"))).href)
const { parseFsfCsv, parseStoredSnapshot, screenAgainst, normaliseName } = M

// ---- lists, loaded like the apps load a stored list ----
const fsfBytes = readFileSync(need("--fsf"))
const fsfText = fsfBytes.toString("utf8")
const fsfDate = /(\d{4})(\d{2})(\d{2})-FULL/.exec(need("--fsf"))?.slice(1).join("-") ?? null
const fsfEntries = parseFsfCsv(fsfText)
const stored = (o) => parseStoredSnapshot(JSON.parse(JSON.stringify(o)))
const fsf = stored({ fetchedAt: "2026-12-21T00:00:00.000Z", fileDate: fsfDate, entries: fsfEntries })
const r2Bytes = readFileSync(need("--snapshot"))
const r2Raw = JSON.parse(r2Bytes.toString("utf8"))
const r2 = parseStoredSnapshot(r2Raw)
const lineage = new Map(readFileSync(need("--lineage"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.id, r]))
const screen = (snap, name) => {
  const r = screenAgainst(snap, name, { now: NOW })
  if (r.result === "unavailable") throw new Error(`unavailable (${r.reason}) for a corpus query`)
  return r
}

// ---- FSF entity table (id as the matcher sees it: EU ref number, else logical id) ----
function parseCsv(text) {
  const rows = []
  let row = [], field = "", q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"') (text[i + 1] === '"' ? ((field += '"'), i++) : (q = false))
      else field += c
    } else if (c === '"') q = true
    else if (c === ";") (row.push(field), (field = ""))
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++
      row.push(field)
      field = ""
      if (row.length > 1 || row[0] !== "") rows.push(row)
      row = []
    } else field += c
  }
  if (field !== "" || row.length) rows.push([...row, field])
  return rows
}
const [head, ...body] = parseCsv(fsfText.replace(/^\uFEFF/, ""))
const col = (n) => head.indexOf(n)
const iRef = col("Entity_EU_ReferenceNumber"), iLog = col("Entity_LogicalId"), iProg = col("Entity_Regulation_Programme")
const programmeOf = new Map()
for (const r of body) {
  const id = (r[iRef] ?? "").trim() || (r[iLog] ?? "").trim()
  if (id && !programmeOf.has(id)) programmeOf.set(id, (r[iProg] ?? "").trim())
}
// Every regulation an FSF entity carries (N2 ii): one tuple per distinct (type, number, dates, programme, CELEX) over every "<Table>_Regulation_*"
// column group of the entity's rows (entity, name alias, address, birth date, ...). Entity_Regulation_Programme alone hid second regimes.
const regCols = [...new Set(head.filter((h) => /_Regulation_NumberTitle$/.test(h)).map((h) => h.replace(/_NumberTitle$/, "")))]
const celexOf = (url) => /CELEX(?::|%3A)([0-9A-Z]+)/i.exec(url ?? "")?.[1]?.toUpperCase() ?? null
// The FSF's own "type" is amendment | regulation | repealing and never says Decision; the CELEX letter does (3YYYYR… regulation, 3YYYYD… decision).
const instrumentOf = (celex) => ({ R: "regulation", D: "decision" })[/^\d(\d{4})([A-Z])/.exec(celex ?? "")?.[2]] ?? null
const regsOf = new Map() // id -> Map(key -> reg)
for (const r of body) {
  const id = (r[iRef] ?? "").trim() || (r[iLog] ?? "").trim()
  if (!id) continue
  for (const p of regCols) {
    const g = (f) => (r[col(`${p}_${f}`)] ?? "").trim()
    const number = g("NumberTitle")
    if (!number) continue
    const reg = { type: g("Type") || null, organisation: g("OrganisationType") || null, number, programme: g("Programme") || null, celex: celexOf(g("PublicationUrl")), instrument: instrumentOf(celexOf(g("PublicationUrl"))), publicationDate: g("PublicationDate") || null, entryIntoForce: g("EntryIntoForceDate") || null }
    const key = JSON.stringify(reg)
    ;(regsOf.get(id) ?? regsOf.set(id, new Map()).get(id)).set(key, reg)
  }
}
const regulationsOf = (id) => [...(regsOf.get(id)?.values() ?? [])].sort((x, y) => (x.entryIntoForce ?? "").localeCompare(y.entryIntoForce ?? "") || x.number.localeCompare(y.number))
const fsfNames = new Map() // id -> names
for (const e of fsfEntries) (fsfNames.get(e.id) ?? fsfNames.set(e.id, []).get(e.id)).push(e.name)
const r2Names = new Map() // entry id -> names
for (const e of r2.entries) (r2Names.get(e.id) ?? r2Names.set(e.id, []).get(e.id)).push(e.name)
const r2ByNorm = new Map() // normalised name -> Set(entry id)
for (const e of r2.entries) {
  const n = normaliseName(e.name)
  if (n) (r2ByNorm.get(n) ?? r2ByNorm.set(n, new Set()).get(n)).add(e.id)
}
const fsfByNorm = new Map()
for (const e of fsf.entries) {
  const n = normaliseName(e.name)
  if (n) (fsfByNorm.get(n) ?? fsfByNorm.set(n, new Set()).get(n)).add(e.id)
}

/** How route 2 covers one FSF entity: { by: "name"|"fuzzy"|"none", entries: [route-2 entry ids] } */
function cover(fsfId) {
  const byName = new Set()
  for (const nm of fsfNames.get(fsfId) ?? []) for (const id of r2ByNorm.get(normaliseName(nm)) ?? []) byName.add(id)
  if (byName.size) return { by: "name", entries: [...byName].sort() }
  const fuzzy = new Set()
  for (const nm of fsfNames.get(fsfId) ?? []) {
    if (!normaliseName(nm)) continue
    const r = screen(r2, nm)
    if (r.result === "hit") fuzzy.add(r.entryId)
  }
  return fuzzy.size ? { by: "fuzzy", entries: [...fuzzy].sort() } : { by: "none", entries: [] }
}

// ---- seeded PRNG (mulberry32) ----
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const rand = rng(SEED)
const pick = (n) => Math.floor(rand() * n)

// ---- compare one query ----
const verdict = (r) => (r.result === "hit" ? "hit" : "clear")
function compare(q) {
  const f = screen(fsf, q), g = screen(r2, q)
  const kind = verdict(f) === "hit" ? (verdict(g) === "hit" ? "both" : "fsfOnly") : verdict(g) === "hit" ? "r2Only" : "neither"
  return { q, kind, fsf: f.result === "hit" ? { id: f.entryId, score: +f.score.toFixed(3) } : null, r2: g.result === "hit" ? { id: g.entryId, score: +g.score.toFixed(3) } : null }
}
const tally = (rows) => {
  const t = { queries: rows.length, both: 0, fsfOnly: 0, r2Only: 0, neither: 0 }
  for (const r of rows) t[r.kind]++
  return t
}

// ---- A ----
const LEGAL = ["LLC", "Ltd", "GmbH", "SL", "Inc"]
const rows = fsf.entries.filter((e) => normaliseName(e.name).length >= 3)
const order = rows.map((_, i) => i)
for (let i = order.length - 1; i > 0; i--) { const j = pick(i + 1); [order[i], order[j]] = [order[j], order[i]] }
const drawn = []
const seenName = new Set()
for (const i of order) {
  const e = rows[i]
  if (seenName.has(e.name)) continue
  seenName.add(e.name)
  drawn.push(e)
  if (drawn.length === 300) break
}
const A = []
for (const e of RUN_Q ? drawn : []) {
  const words = e.name.split(/\s+/).filter(Boolean)
  const v = [["exact", e.name], ["upper", e.name.toUpperCase()], ["legal", `${e.name} ${LEGAL[pick(LEGAL.length)]}`]]
  if (words.length >= 2) v.push(["reversed", [...words].reverse().join(" ")])
  const longest = words.reduce((b, w, i) => (w.length > (words[b]?.length ?? 0) ? i : b), 0)
  if ((words[longest]?.length ?? 0) >= 4) {
    const w = words[longest], p = pick(w.length)
    v.push(["dropped", words.map((x, i) => (i === longest ? w.slice(0, p) + w.slice(p + 1) : x)).join(" ")])
  }
  for (const [variant, q] of v) A.push({ ...compare(q), variant, source: e.id, programme: programmeOf.get(e.id) ?? "" })
}
const aDiff = A.filter((r) => r.kind === "fsfOnly" || r.kind === "r2Only")
const aEntities = [...new Set(aDiff.filter((r) => r.kind === "fsfOnly").map((r) => r.source))].sort()
const aCover = Object.fromEntries(aEntities.map((id) => [id, cover(id)]))

// ---- B, C ----
const fx = JSON.parse(readFileSync(join(HERE, "fixtures.json"), "utf8"))
const B = RUN_Q ? fx.B.map(compare) : []
const C = RUN_Q ? fx.C.map(compare) : []

// ---- D ----
const LET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
const D = []
const dq = []
for (const a of LET) for (const b of LET) { dq.push(a + b); for (const c of LET) dq.push(a + b + c) }
const four = new Set()
while (four.size < 3000) four.add([0, 1, 2, 3].map(() => LET[pick(26)]).join(""))
dq.push(...four)
if (!RUN_Q) dq.length = 0
for (const q of dq) {
  const r = compare(q)
  if (r.kind !== "neither") D.push(r)
}
const dTotal = dq.length

// ---- findings ----
const dFsfOnly = D.filter((r) => r.kind === "fsfOnly")
const dR2Only = D.filter((r) => r.kind === "r2Only")
const dCover = Object.fromEntries([...new Set(dFsfOnly.map((r) => r.fsf.id))].sort().map((id) => [id, cover(id)]))
const lin = (id) => {
  const l = lineage.get(id)
  return l ? { act: l.sourceAct, ojDate: l.ojDate, listedOn: l.listedOn ?? null } : null
}
/** Is a route-2 entry's name also an FSF name (the FSF carries the person, under that name)? */
const fsfCarries = (entryId) => (r2Names.get(entryId) ?? []).some((n) => fsfByNorm.has(normaliseName(n)))
const r2OnlyDetail = [...C.filter((r) => r.kind === "r2Only"), ...dR2Only].map((r) => ({
  q: r.q, r2: r.r2, lineage: lin(r.r2.id), fsfCarriesAName: fsfCarries(r.r2.id), newerThanFsfFile: (lin(r.r2.id)?.ojDate ?? "") > (fsfDate ?? "9"),
}))
const cFsfOnly = C.filter((r) => r.kind === "fsfOnly").map((r) => ({ q: r.q, fsf: r.fsf, entityCovered: cover(r.fsf.id) }))

// ---- census: every FSF entity, not a sample ----
const census = { entities: fsfNames.size, byName: 0, fuzzy: [], none: [], namesNotInRoute2: 0, entitiesWithNameNotInRoute2: 0 }
const censusCover = {}
for (const id of [...fsfNames.keys()].sort()) {
  const c = cover(id)
  let missing = 0
  for (const nm of fsfNames.get(id)) if (normaliseName(nm) && !r2ByNorm.has(normaliseName(nm))) missing++
  census.namesNotInRoute2 += missing
  if (missing) census.entitiesWithNameNotInRoute2++
  if (c.by === "name") census.byName++
  else { censusCover[id] = c; census[c.by === "fuzzy" ? "fuzzy" : "none"].push(id) }
}
// Person test (business-legal re-read 25-12, N1): "covered by name" counts one shared name, and a shared generic alias would hide a lost
// entity. An entity passes when a covering entry holds its first-listed name or its longest Latin name, or shares at least half of its
// Latin names. Every failure is read against the Journal by hand; the by-name figure above stays next to it.
const isLatin = (n) => /^[\p{Script=Latin}\p{N}\p{P}\p{Z}]+$/u.test(n)
const person = { tested: 0, pass: 0, fail: [] }
const progRegimes = {}
const regimeOf = (entryId) => entryId.split("|")[0]
const personFailCover = {}
for (const id of [...fsfNames.keys()].sort()) {
  const c = cover(id)
  if (c.by !== "name") continue
  const raw = fsfNames.get(id).filter((n) => normaliseName(n))
  const latin = [...new Set(raw.filter(isLatin).map(normaliseName))]
  const first = normaliseName(raw[0])
  const longest = normaliseName([...raw.filter(isLatin)].sort((a, b) => b.length - a.length)[0] ?? raw[0])
  const ok = c.entries.some((e) => {
    const have = new Set((r2Names.get(e) ?? []).map(normaliseName))
    return have.has(first) || have.has(longest) || latin.filter((n) => have.has(n)).length * 2 >= latin.length
  })
  person.tested++
  if (ok) person.pass++
  else { person.fail.push(id); personFailCover[id] = c.entries }
  if (ok) { // regime table learned from the entities that pass the name test: programme -> regime -> how many entities
    const t = (progRegimes[programmeOf.get(id) ?? ""] ??= {})
    for (const r of new Set(c.entries.map(regimeOf))) t[r] = (t[r] ?? 0) + 1
  }
}
// Programme and regime match (business-legal N1, 26-12): a covering entry whose regime is one the FSF programme never shows among
// the entities that pass is the signature of a coincidental cover. "match" = some covering entry sits in a regime seen for the
// programme in at least 3 passing entities. The table is learned from this run's data, not hand-written; the figures are in the results.
const MIN_REGIME_SUPPORT = 3
person.regimeMatch = { match: [], mismatch: [], minSupport: MIN_REGIME_SUPPORT }
for (const id of person.fail) {
  const t = progRegimes[programmeOf.get(id) ?? ""] ?? {}
  const hit = personFailCover[id].some((e) => (t[regimeOf(e)] ?? 0) >= MIN_REGIME_SUPPORT)
  person.regimeMatch[hit ? "match" : "mismatch"].push(id)
}
// N2: every entity that is not covered by name, with every regulation it carries (type, number, CELEX, publication and entry-into-force date, programme).
census.regulations = Object.fromEntries([...census.fuzzy, ...census.none].sort().map((id) => [id, regulationsOf(id)]))
// N4: for every FSF acronym that route 2 did not match stand-alone (corpus D, fsfOnly), is the acronym printed in brackets in a
// covering route-2 name ("Industrial Factories of Precision (IFP) Machinery", "Aran Modern Devices (AMD)")? yes/no per acronym, with its entity. A covering entry that holds no such print leaves the cause open (read by hand).
const bracketed = (acronym, entryIds) => entryIds.some((e) => (r2Names.get(e) ?? []).some((n) => new RegExp(`\\(\\s*${acronym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\)`, "i").test(n)))
const acronymRows = dFsfOnly.map((r) => ({ acronym: r.q, fsfId: r.fsf.id, coverBy: dCover[r.fsf.id].by, printedInBrackets: bracketed(r.q, dCover[r.fsf.id].entries) }))
const stats = { fsfRows: fsf.entries.length, fsfEntities: fsfNames.size, r2Rows: r2.entries.length, r2Entries: r2Names.size, r2NonLatinRows: r2.entries.filter((e) => /[^\u0000-\u024f\u1e00-\u1eff\s\p{P}\p{N}]/u.test(e.name)).length, fsfNonLatinRows: fsf.entries.filter((e) => /[^\u0000-\u024f\u1e00-\u1eff\s\p{P}\p{N}]/u.test(e.name)).length }
const idsOnly = {
  meta: {
    seed: SEED, now: new Date(NOW).toISOString(), threshold: 0.85,
    matcherSha256: sha(readFileSync(resolve(need("--matcher")))), harnessSha256: sha(readFileSync(fileURLToPath(import.meta.url))),
    fsfFile: need("--fsf").split("/").pop(), fsfSha256: sha(fsfBytes), fsfFileDate: fsfDate,
    snapshotSha256: sha(r2Bytes), snapshotFetchedAt: r2Raw.fetchedAt, ...stats,
    path: "parseFsfCsv|snapshot.json → JSON round trip → parseStoredSnapshot → screenAgainst (as id.dekimu.com / aiterms read a stored list)",
  },
  A: { ...tally(A), drawn: drawn.length, differingEntities: aEntities.length, coverage: Object.fromEntries(Object.entries(aCover).map(([id, c]) => [id, c])), coverageByKind: count(Object.values(aCover).map((c) => c.by)), queriesDifferingByVariant: count(aDiff.map((r) => r.variant)), r2OnlyQueries: aDiff.filter((r) => r.kind === "r2Only").length },
  B: { ...tally(B), differing: B.filter((r) => r.kind === "fsfOnly" || r.kind === "r2Only").map((r) => r.q) },
  C: { ...tally(C), fsfHits: C.filter((r) => r.fsf).length, r2Hits: C.filter((r) => r.r2).length, r2Only: C.filter((r) => r.kind === "r2Only").map((r) => r.q), fsfOnly: C.filter((r) => r.kind === "fsfOnly").map((r) => r.q) },
  D: { acronymBrackets: { queries: acronymRows.length, entities: new Set(acronymRows.map((r) => r.fsfId)).size, printedInBrackets: acronymRows.filter((r) => r.printedInBrackets).length, rows: acronymRows }, queries: dTotal, fsfHits: D.filter((r) => r.fsf).length, r2Hits: D.filter((r) => r.r2).length, fsfOnly: dFsfOnly.length, r2Only: dR2Only.length, both: D.filter((r) => r.kind === "both").length, fsfOnlyCoverage: dCover, fsfOnlyCoverageByKind: count(Object.values(dCover).map((c) => c.by)), r2OnlyEntries: [...new Set(dR2Only.map((r) => r.r2.id))].sort() },
  census: { ...census, person, fuzzyCoverage: Object.fromEntries(census.fuzzy.map((id) => [id, censusCover[id].entries])) },
  r2OnlyDetail: r2OnlyDetail.map(({ q, ...d }) => ({ ...d, query: fx.C.includes(q) ? q : undefined })),
  cFsfOnly: cFsfOnly.map(({ q, ...d }) => ({ ...d, query: q })),
}
function count(a) { const o = {}; for (const x of a) o[x] = (o[x] ?? 0) + 1; return o }
// Ids of unnumbered route-2 entries are name slugs ("2002R0881|I|-|n:oumar-diaby"): in the committed file they are replaced by a short hash of
// the slug, so the file holds no names. --names-out keeps the real ids, and the same hash maps one to the other.
export const publicIds = (text) => text.replace(/\|n:([^"]*)"/g, (_, slug) => `|n:h${sha(slug).slice(0, 10)}"`)
writeFileSync(need("--out"), publicIds(JSON.stringify(idsOnly, null, 1)) + "\n")

if (arg("--names-out")) {
  const nm = (id) => fsfNames.get(id) ?? []
  const names = {
    meta: idsOnly.meta,
    personFail: person.fail.map((id) => ({ id, programme: programmeOf.get(id) ?? "", regimeMatch: person.regimeMatch.match.includes(id), fsfNames: nm(id), coveringEntries: personFailCover[id].map((e) => ({ id: e, names: r2Names.get(e) ?? [] })) })),
    census: Object.fromEntries([...census.fuzzy, ...census.none].map((id) => [id, { programme: programmeOf.get(id) ?? "", by: censusCover[id].by, fsfNames: nm(id), coveringEntries: censusCover[id].entries.map((e) => ({ id: e, names: r2Names.get(e) ?? [] })) }])),
    A: {
      differingEntities: aEntities.map((id) => ({ fsfId: id, programme: programmeOf.get(id) ?? "", fsfNames: nm(id), cover: aCover[id], coveringEntries: aCover[id].entries.map((e) => ({ id: e, names: r2Names.get(e) ?? [] })) })),
      r2OnlyQueries: aDiff.filter((r) => r.kind === "r2Only"),
    },
    D: {
      fsfOnly: dFsfOnly.map((r) => ({ acronym: r.q, fsfId: r.fsf.id, fsfNames: nm(r.fsf.id), cover: dCover[r.fsf.id], coveringEntries: dCover[r.fsf.id].entries.map((e) => ({ id: e, names: r2Names.get(e) ?? [] })) })),
      r2Only: dR2Only.map((r) => ({ acronym: r.q, r2: r.r2, names: r2Names.get(r.r2.id) ?? [], lineage: lin(r.r2.id), fsfCarriesAName: fsfCarries(r.r2.id) })),
    },
    C: { r2Only: C.filter((r) => r.kind === "r2Only").map((r) => ({ q: r.q, r2: r.r2, names: r2Names.get(r.r2.id) ?? [], lineage: lin(r.r2.id), fsfCarriesAName: fsfCarries(r.r2.id) })), fsfOnly: C.filter((r) => r.kind === "fsfOnly").map((r) => ({ q: r.q, fsf: r.fsf, fsfNames: nm(r.fsf.id), cover: cover(r.fsf.id), coveringEntries: cover(r.fsf.id).entries.map((e) => ({ id: e, names: r2Names.get(e) ?? [] })) })) },
  }
  writeFileSync(arg("--names-out"), JSON.stringify(names, null, 1) + "\n")
}
console.log(JSON.stringify({ A: idsOnly.A.queries, Adiff: aDiff.length, Aentities: aEntities.length, AcoverByKind: idsOnly.A.coverageByKind, B: idsOnly.B, C: { ...tally(C) }, D: { queries: dTotal, fsfHits: idsOnly.D.fsfHits, r2Hits: idsOnly.D.r2Hits, fsfOnly: dFsfOnly.length, r2Only: dR2Only.length, fsfOnlyCoverageByKind: idsOnly.D.fsfOnlyCoverageByKind }, stats }, null, 1))
