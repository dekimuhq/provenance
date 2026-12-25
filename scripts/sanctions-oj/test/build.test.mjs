import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const BUILD = join(dirname(fileURLToPath(import.meta.url)), "..", "build.mjs")
const cell = (...ps) => `<td>${ps.map((p) => `<p>${p}</p>`).join("")}</td>`
const rows = (n) => Array.from({ length: n }, (_, i) => `<tr>${cell(`${i + 1}.`)}${cell(`Person Number${i + 1}`)}${cell("DOB: 1.1.1970")}${cell("r")}${cell("1.1.2026")}</tr>`).join("")
const doc = (n) => `<html><body><div id="anx_I"><p class="title-annex-1">ANNEX I</p><p class="title-annex-2">List of natural persons</p><table><tr>${cell("")}${cell("Name")}${cell("Identifying information")}${cell("Reasons")}${cell("Date of listing")}</tr>${rows(n)}</table></div></body></html>`

function setup({ entries = 100, regimes, withMeta = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "oj-build-"))
  mkdirSync(join(dir, "cons"), { recursive: true })
  writeFileSync(join(dir, "cons", "02099R0001-20990101.xhtml"), doc(entries))
  writeFileSync(join(dir, "acts.json"), "[]")
  if (withMeta) writeFileSync(join(dir, "act-meta.json"), JSON.stringify({ "32099R0001": { ojDate: "2099-01-01", effective: "2099-01-01", eli: null } }))
  const table = regimes ?? [{ base: "32099R0001", title: "t", consolidation: "02099R0001-20990101" }]
  writeFileSync(join(dir, "regimes.json"), JSON.stringify({ regimes: table }))
  return dir
}
const run = (dir, extra = []) => spawnSync("node", [BUILD, "--cache", dir, "--offline", "--regimes", join(dir, "regimes.json"), ...extra], { encoding: "utf8" })

test("a clean build emits snapshot in the matcher's {id,name} shape plus lineage", () => {
  const dir = setup()
  const r = run(dir)
  assert.equal(r.status, 0, r.stderr)
  const snap = JSON.parse(readFileSync(join(dir, "build", "snapshot.json"), "utf8"))
  assert.equal(snap.source, "route2")
  assert.ok(snap.entries.every((e) => e.id && e.name))
  const lin = readFileSync(join(dir, "build", "lineage.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  assert.equal(lin.length, 100)
  assert.ok(lin.every((l) => l.sourceAct && l.ojDate && l.cellar))
  assert.equal(readFileSync(join(dir, "build", "derived.jsonl"), "utf8"), "", "no alias list in the fixture, nothing derived")
  assert.equal(JSON.parse(readFileSync(join(dir, "build", "report.json"), "utf8")).derivedSplit, 0)
})

test("guard: lineage missing a field refuses the build", () => {
  const r = run(setup({ withMeta: false }))
  assert.equal(r.status, 1)
  assert.match(r.stderr, /lineage missing/)
})

test("guard: a regime that parses to nothing needs a written reason (condition 3)", () => {
  const dir = setup({ regimes: [{ base: "32099R0001", title: "t", consolidation: "02099R0001-20990101" }, { base: "32099R0002", title: "t2", consolidation: "02099R0002-20990101" }] })
  writeFileSync(join(dir, "cons", "02099R0002-20990101.xhtml"), "<html><body><div id='anx_II'><p class='title-annex-1'>ANNEX II</p></div></body></html>")
  const r = run(dir)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /2099R0002: no entries parsed/)
})

test("guard: more than 2% fewer entries than the previous build refuses the build", () => {
  const first = setup({ entries: 100 })
  assert.equal(run(first).status, 0)
  const second = setup({ entries: 90 })
  const r = run(second, ["--prev", join(first, "build", "report.json")])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /more than 2% and 5 entries down/)
})

test("a deletion takes effect on entry into force: still screened before, gone after", () => {
  const mk = () => {
    const dir = setup({ entries: 100 })
    const pp = (t, c = "oj-normal") => `<p class="${c}">${t}</p>`
    const act = `<html><body>${pp("COUNCIL IMPLEMENTING REGULATION (EU) 2099/9 of 2 January 2099 implementing Regulation (EU) No 1/2099", "oj-doc-ti")}
<div>${pp("ANNEX", "oj-doc-ti")}${pp("Annex I to Regulation (EU) No 1/2099 is amended as follows:")}
<table><tr><td>${pp("(1)")}</td><td>${pp("the following entries are added under the heading ‘A. Persons’:")}
<table><tr><td>${pp("‘101.")}</td><td>${pp("Extra ADDED")}${pp("Designation: Colonel DOB: 1975.")}</td></tr></table></td></tr></table>
<table><tr><td>${pp("(2)")}</td><td>${pp("in the section ‘A. Persons’, entries 3 and 4 are deleted;")}</td></tr></table></div></body></html>`
    mkdirSync(join(dir, "acts"), { recursive: true })
    writeFileSync(join(dir, "acts", "32099R0009.xhtml"), act)
    writeFileSync(join(dir, "acts.json"), JSON.stringify([{ celex: "32099R0009", date: "2099-01-02", title: "x" }]))
    writeFileSync(join(dir, "act-meta.json"), JSON.stringify({ "32099R0001": { ojDate: "2099-01-01", effective: "2099-01-01", eli: null }, "32099R0009": { ojDate: "2099-01-02", effective: "2099-01-10", eli: null } }))
    return dir
  }
  const names = (dir) => JSON.parse(readFileSync(join(dir, "build", "snapshot.json"), "utf8")).entries.map((e) => e.name)
  const before = mk()
  assert.equal(run(before, ["--today", "2099-01-05"]).status, 0)
  assert.ok(names(before).includes("Person Number3"), "still listed before entry into force")
  assert.equal(JSON.parse(readFileSync(join(before, "build", "report.json"), "utf8")).pendingDeletes[0].effective, "2099-01-10")
  const after = mk()
  assert.equal(run(after, ["--today", "2099-01-10"]).status, 0)
  assert.ok(!names(after).includes("Person Number3"), "gone once in force")
})

const withEmptyPersonAnnex = (dir) => {
  const f = join(dir, "cons", "02099R0001-20990101.xhtml")
  writeFileSync(f, readFileSync(f, "utf8").replace("</body>", `<div id="anx_II"><p class="title-annex-1">ANNEX II</p><p class="title-annex-2">List of natural persons</p></div></body>`))
}

test("guard: a person-list annex that parsed to nothing refuses the build unless it is written down as known", () => {
  const dir = setup()
  withEmptyPersonAnnex(dir)
  const r = run(dir)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /2099R0001: annex II .*parsed to no entries/)
  writeFileSync(join(dir, "regimes.json"), JSON.stringify({ knownUnparsedAnnexes: { "2099R0001|II": "checked" }, regimes: [{ base: "32099R0001", title: "t", consolidation: "02099R0001-20990101" }] }))
  const ok = run(dir)
  assert.equal(ok.status, 0, ok.stderr)
  assert.match(readFileSync(join(dir, "build", "report.json"), "utf8"), /known: checked/)
})

test("supplement: adds a name to an existing entry, is reported, and a target that is not in the list refuses the build", () => {
  const dir = setup()
  const sp = { fsfEntity: "EU.1.1", fsfFileSha256: "x", name: "Extra Alias", target: "2099R0001|I|P|1", reason: "r", approvedBy: "f", addedOn: "2099-01-01" }
  const reg = (supplements) => writeFileSync(join(dir, "regimes.json"), JSON.stringify({ supplements, regimes: [{ base: "32099R0001", title: "t", consolidation: "02099R0001-20990101" }] }))
  reg([sp])
  assert.equal(run(dir).status, 0)
  const snap = JSON.parse(readFileSync(join(dir, "build", "snapshot.json"), "utf8"))
  assert.ok(snap.entries.some((e) => e.id === "2099R0001|I|P|1" && e.name === "Extra Alias"))
  assert.equal(JSON.parse(readFileSync(join(dir, "build", "report.json"), "utf8")).supplements[0].flag, "fsf-attested")
  reg([{ ...sp, target: "2099R0001|I|P|999" }])
  const r = run(dir)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /target 2099R0001\|I\|P\|999 is not in the list/)
  reg([{ ...sp, approvedBy: "" }])
  assert.match(run(dir).stderr, /approvedBy missing/)
})

test("a CAS-numbered batch on a person-list annex is held back (red), never dropped as goods", () => {
  const dir = setup({ entries: 100 })
  const pp = (t, c = "oj-normal") => `<p class="${c}">${t}</p>`
  const act = `<html><body>${pp("COUNCIL IMPLEMENTING REGULATION (EU) 2099/9 of 2 January 2099 implementing Regulation (EU) No 1/2099", "oj-doc-ti")}
<div>${pp("ANNEX", "oj-doc-ti")}${pp("In Annex I to Regulation (EU) No 1/2099, the following entries are added:")}
<table><tr><td>${pp("‘101.")}</td><td>${pp("Acme Chemicals LLC, producer of EDTA (CAS 60-00-4)’")}</td></tr></table></div></body></html>`
  mkdirSync(join(dir, "acts"), { recursive: true })
  writeFileSync(join(dir, "acts", "32099R0009.xhtml"), act)
  writeFileSync(join(dir, "acts.json"), JSON.stringify([{ celex: "32099R0009", date: "2099-01-02", title: "x" }]))
  writeFileSync(join(dir, "act-meta.json"), JSON.stringify({ "32099R0001": { ojDate: "2099-01-01", effective: "2099-01-01", eli: null }, "32099R0009": { ojDate: "2099-01-02", effective: "2099-01-02", eli: null } }))
  const r = run(dir)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /32099R0009.*CAS-numbered list on person annex I/)
})

test("replaceAll rows carry inBase: an entry the consolidation already prints is true, a new one false; the snapshot is unchanged by the flag", () => {
  const dir = setup({ entries: 100 })
  const pp = (t, c = "oj-normal") => `<p class="${c}">${t}</p>`
  const item = (no, n) => `<table><tbody><tr><td></td><td>${pp(`${no}.`)}</td><td><span>${n}</span></td></tr></tbody></table>`
  const act = `<html><body>${pp("COUNCIL IMPLEMENTING REGULATION (EU) 2099/9 of 2 January 2099", "oj-doc-ti")}${pp("implementing Regulation (EU) No 1/2099", "oj-doc-ti")}
${pp("The list of persons in Annex I to Regulation (EU) No 1/2099 is set out in the Annex to this Regulation.")}${pp("2.1.2099")}
<div id="anx_1">${pp("ANNEX", "oj-doc-ti")}${pp("A. Natural persons", "oj-ti-grseq-1")}${item(1, "Person Number1, born 1.1.1970")}${item(101, "Brand NEWPERSON, born 2.2.1980")}</div></body></html>`
  mkdirSync(join(dir, "acts"), { recursive: true })
  writeFileSync(join(dir, "acts", "32099R0009.xhtml"), act)
  writeFileSync(join(dir, "acts.json"), JSON.stringify([{ celex: "32099R0009", date: "2099-01-02", title: "x" }]))
  writeFileSync(join(dir, "act-meta.json"), JSON.stringify({ "32099R0001": { ojDate: "2099-01-01", effective: "2099-01-01", eli: null }, "32099R0009": { ojDate: "2099-01-02", effective: "2099-01-02", eli: null } }))
  run(dir, ["--today", "2099-01-05"]) // may be refused (the new list drops 99 entries): the report is written either way
  const added = JSON.parse(readFileSync(join(dir, "build", "report.json"), "utf8")).added
  const by = Object.fromEntries(added.filter((r) => r.op === "replaceAll").map((r) => [r.names[0], r.inBase]))
  assert.equal(by["Person Number1"], true)
  assert.equal(by["Brand NEWPERSON"], false)
  assert.ok(added.every((r) => r.op === "replaceAll" || !("inBase" in r)), "only replaceAll rows carry the flag")
})

test("gap-pool.json: every entry of the final list with its source act, names, freeze flag; written on a refused build too", () => {
  const dir = setup({ entries: 100 })
  const r = run(dir)
  assert.equal(r.status, 0, r.stderr)
  const pool = JSON.parse(readFileSync(join(dir, "build", "gap-pool.json"), "utf8"))
  assert.equal(pool.length, 100)
  const p3 = pool.find((e) => e.id === "2099R0001|I|P|3")
  assert.deepEqual([p3.celex, p3.ojDate, p3.regime, p3.annex, p3.section, p3.no, p3.names, p3.freeze], ["32099R0001", "2099-01-01", "2099R0001", "I", "P", "3", ["Person Number3"], true])
  const first = setup({ entries: 100 })
  assert.equal(run(first).status, 0)
  const second = setup({ entries: 90 })
  assert.equal(run(second, ["--prev", join(first, "build", "report.json")]).status, 1)
  assert.equal(JSON.parse(readFileSync(join(second, "build", "gap-pool.json"), "utf8")).length, 90, "a red build still writes it")
  const reg = (extra) => writeFileSync(join(dir, "regimes.json"), JSON.stringify({ ...extra, regimes: [{ base: "32099R0001", title: "t", consolidation: "02099R0001-20990101" }] }))
  reg({ nonFreezeRegimes: { "2099R0001": "why" } })
  assert.equal(run(dir).status, 0)
  assert.ok(JSON.parse(readFileSync(join(dir, "build", "gap-pool.json"), "utf8")).every((e) => e.freeze === false), "a non-freeze regime is not a freeze entry")
})
