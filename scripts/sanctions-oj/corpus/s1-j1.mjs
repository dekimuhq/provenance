// S1 + J1 (business-legal, 26 Dec: 2026-12-26-sanctions-route2-n7-floor-reread). Counts only: no name reaches the output file.
//
//   node scripts/sanctions-oj/corpus/s1-j1.mjs --pool-new DIR --pool-old DIR --old-variants FILE --supplement FILE [--supplement FILE ...] --fsf CSV [--out FILE]
//
// J1: the build's final list (gap-pool.json + report.json `added`, freeze entries) run through expandNames with the junk test of
//   the new code (variants.mjs here) and of the old (--old-variants = variants.mjs from before #29, `git show 5462ae0:scripts/sanctions-oj/variants.mjs`).
//   (i) entries nameless (every name junk or under MIN_NAME) old vs new; (ii) distinct strings dropped as junk by the new test and not the old,
//   and how many of those are also an FSF name (normalised).
// S1: one-word names in a supplement.json (the file the apps load), by class: sole name of its entry / script / Latin entity /
//   Latin person (with another multi-word name in the entry) and, for the last, how many the FSF carries as a name itself.
import { readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { fsfNameSet } from "../fsf-names.mjs"
import { normaliseName } from "../normalise.mjs"
import * as V from "../variants.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d)
const all = (n) => args.flatMap((a, i) => (a === n ? [args[i + 1]] : []))
const MIN_NAME = 3 // = supplement.mjs
const rd = async (p) => JSON.parse(await readFile(p, "utf8"))
const fsf = fsfNameSet(await readFile(arg("--fsf"), "utf8")).names
const OLD = await import(pathToFileURL(arg("--old-variants")).href)

async function entriesOf(dir) {
  const pool = await rd(join(dir, "gap-pool.json"))
  const rep = await rd(join(dir, "report.json"))
  return [...pool, ...rep.added].filter((e) => e.freeze)
}
function keptOf(e, isJunk, expand) {
  const kept = new Map()
  const junk = []
  for (const n of expand(e.names, { person: e.section === "P" })) {
    const norm = normaliseName(n)
    if (isJunk(n) || norm.length < MIN_NAME) junk.push(n)
    else if (!kept.has(norm)) kept.set(norm, n)
  }
  return { kept, junk }
}

// J1: same entries (new build), junk test old vs new.
const entries = await entriesOf(arg("--pool-new"))
const oldEntries = await entriesOf(arg("--pool-old"))
const nameless = (list, J) => list.filter((e) => !keptOf(e, J.isJunkName, J.expandNames).kept.size).map((e) => `${e.celex}:${e.regime}:${e.annex}:${e.section}:${e.no}`)
const namelessOldCodeOldBuild = nameless(oldEntries, OLD)
const namelessOldCodeNewBuild = nameless(entries, OLD)
const namelessNewCode = nameless(entries, V)
const newOnly = new Set()
const oldOnly = new Set()
for (const e of entries) {
  const o = keptOf(e, OLD.isJunkName, OLD.expandNames)
  const n = keptOf(e, V.isJunkName, V.expandNames)
  const oldKept = new Set(o.kept.keys())
  const newKept = new Set(n.kept.keys())
  for (const k of oldKept) if (!newKept.has(k)) newOnly.add(k)
  for (const k of newKept) if (!oldKept.has(k)) oldOnly.add(k)
}
const J1 = {
  entries: entries.length,
  namelessOldCodeOldBuild: namelessOldCodeOldBuild.length,
  namelessOldCodeNewBuild: namelessOldCodeNewBuild.length,
  namelessNewCodeNewBuild: namelessNewCode.length,
  newlyNameless: namelessNewCode.filter((x) => !namelessOldCodeNewBuild.includes(x)),
  distinctNamesDroppedByNewTest: newOnly.size,
  ofThoseAlsoAnFsfName: [...newOnly].filter((k) => fsf.has(k)).length,
  distinctNamesOnlyNewCodeKeeps: oldOnly.size,
}

// S1: single-token names of each supplement file.
const LATIN_ONLY = /^[\p{Script=Latin}\p{N}\p{M}\s'’.\-(),]+$/u
const S1 = {}
for (const file of all("--supplement")) {
  const sup = await rd(file)
  const byId = new Map()
  for (const r of sup.rows) byId.set(r.id, [...(byId.get(r.id) ?? []), r.name])
  const c = { rows: sup.rows.length, entries: byId.size, singleToken: 0, soleName: 0, script: 0, latinEntity: 0, latinPerson: 0, latinPersonInFsf: 0, latinPersonDroppable: 0, otherSection: 0, sectionsSeen: {} }
  for (const [id, names] of byId) {
    const section = id.split(":")[4]
    c.sectionsSeen[section] = (c.sectionsSeen[section] ?? 0) + 1
    const single = names.filter((n) => normaliseName(n).split(" ").length === 1)
    for (const n of single) {
      c.singleToken++
      if (names.length === 1) c.soleName++
      else if (!LATIN_ONLY.test(n)) c.script++
      else if (section === "E") c.latinEntity++
      else if (section === "P") {
        c.latinPerson++
        if (fsf.has(normaliseName(n))) c.latinPersonInFsf++
        else if (names.some((m) => normaliseName(m).split(" ").length >= 2)) {
          c.latinPersonDroppable++ // the entry keeps its multi-word name, so it cannot become nameless by this rule
        }
      } else c.otherSection++
    }
  }
  S1[file.split("/").slice(-3).join("/")] = c
}
const out = { at: new Date().toISOString(), J1, S1 }
console.log(JSON.stringify(out, null, 1))
if (arg("--out")) await writeFile(arg("--out"), JSON.stringify(out, null, 1) + "\n")
