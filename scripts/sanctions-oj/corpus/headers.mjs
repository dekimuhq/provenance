// N7 (business-legal, 26 Dec): header inventory over every annex table in the route-2 cache.
// The Alias column of 2017/1509 XIII + XV (284 names lost) was found by chance; this lists every column header the parser meets,
// as read (name / info / date) or not read ("other"), so a second unlabelled names column cannot hide.
//
//   node scripts/sanctions-oj/corpus/headers.mjs --cache <out/sanctions-oj> [--out results/headers.json]
//
// Reads cons/<consolidation>.xhtml (regimes.json) and acts/<celex>.xhtml (acts.json) from the cache; no network. Headers are the
// Official Journal's table headings: the output holds no names.
import { readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseRegime, tableProbe, columnKind } from "../parse.mjs"
import { parseAct } from "../act.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d)
const CACHE = arg("--cache", join(HERE, "../../../out/sanctions-oj"))
const OUT = arg("--out", null)

const rd = (p) => readFile(p, "utf8").catch(() => null)
const { regimes } = JSON.parse(await readFile(join(HERE, "../regimes.json"), "utf8"))
const norm = (h) => h.replace(/\s+/g, " ").trim()

// signature = the header row as read: "Names[name] | Identifying information[info] | ..."
const sigs = new Map()
let source = ""
// N7-b (business-legal 26 Dec): the cells of every column no rule reads, searched for alias markers. A count, never the text.
const ALIAS_MARK = /a\.?k\.?a\b|f\.?k\.?a\b|\balias\b|also known as|formerly known as|\bnee\b/i
const unreadCells = new Map() // "header text" -> { cells, aliasMarkerHits }
const docsWithTable = new Set()
let doc = ""
tableProbe.fn = ({ regime, annex, found, hdr, nameCols, rows = [] }) => {
  if (found) {
    docsWithTable.add(doc)
    hdr.forEach((h, i) => {
      if (columnKind(h) !== "other") return
      const u = unreadCells.get(norm(h)) ?? { cells: 0, aliasMarkerHits: 0 }
      for (const r of rows) {
        if (r.mark || !r[i]) continue
        u.cells++
        if (ALIAS_MARK.test(r[i].text ?? "")) u.aliasMarkerHits++
      }
      unreadCells.set(norm(h), u)
    })
  }
  const cells = hdr.map((h) => `${norm(h) || "(blank)"}[${columnKind(h)}]`)
  const key = `${found ? "header" : "NO-HEADER"}: ${cells.join(" | ")}`
  const s = sigs.get(key) ?? { tables: 0, found, nameCols: nameCols.length, where: new Set(), from: new Set() }
  s.tables++
  s.where.add(`${regime}/${annex}`)
  s.from.add(source)
  sigs.set(key, s)
}

let consRead = 0
let consMissing = 0
for (const r of regimes) {
  const html = await rd(join(CACHE, "cons", `${r.consolidation}.xhtml`))
  if (!html) {
    consMissing++
    continue
  }
  source = "cons"
  doc = `cons:${r.consolidation}`
  parseRegime(html, { regime: r.base.slice(1) })
  consRead++
}

const actList = JSON.parse((await rd(join(CACHE, "acts.json"))) ?? "[]")
let actsRead = 0
let actsMissing = 0
const unsupported = new Map()
for (const a of actList) {
  const html = await rd(join(CACHE, "acts", `${a.celex}.xhtml`))
  if (!html) {
    actsMissing++
    continue
  }
  source = "acts"
  doc = `act:${a.celex}`
  const p = parseAct(html, { celex: a.celex })
  for (const u of p.unsupported ?? []) unsupported.set(u.reason, (unsupported.get(u.reason) ?? 0) + 1)
  actsRead++
}
tableProbe.fn = null

// A header cell that no rule reads. These are the ones to look at: a column of names would sit here.
const cellKinds = new Map()
for (const [key, s] of sigs) {
  if (!s.found) continue
  for (const cell of key.slice("header: ".length).split(" | ")) {
    const m = cell.match(/^(.*)\[(name|info|date|other|blank)\]$/s)
    if (!m) continue
    const k = `${m[2]}: ${m[1]}`
    cellKinds.set(k, (cellKinds.get(k) ?? 0) + s.tables)
  }
}

const rows = [...sigs].map(([signature, s]) => ({ signature, tables: s.tables, nameColumns: s.nameCols, annexes: s.where.size, from: [...s.from].sort().join("+") })).sort((a, b) => b.tables - a.tables)
const result = {
  ranOn: new Date().toISOString().slice(0, 10),
  consolidations: { read: consRead, missing: consMissing },
  acts: { read: actsRead, missing: actsMissing, unsupportedInstructions: Object.fromEntries(unsupported) },
  tables: rows.reduce((n, r) => n + r.tables, 0),
  documentsWithATable: { consolidations: [...docsWithTable].filter((d) => d.startsWith("cons:")).length, acts: [...docsWithTable].filter((d) => d.startsWith("act:")).length },
  unreadColumnCells: Object.fromEntries([...unreadCells].sort((a, b) => b[1].cells - a[1].cells)),
  signatures: rows,
  columns: Object.fromEntries([...cellKinds].sort((a, b) => b[1] - a[1])),
}
if (OUT) await writeFile(OUT, JSON.stringify(result, null, 1) + "\n")
console.log(JSON.stringify({ ...result, signatures: undefined, columns: undefined }))
console.log("--- header signatures (tables)")
for (const r of rows) console.log(`${String(r.tables).padStart(4)}  ${r.signature}   [${r.from}, ${r.annexes} annex(es)]`)
console.log("--- columns not read as name/info/date (other)")
for (const [k, n] of cellKinds) if (k.startsWith("other:")) console.log(`${String(n).padStart(4)}  ${k.slice(7)}`)
