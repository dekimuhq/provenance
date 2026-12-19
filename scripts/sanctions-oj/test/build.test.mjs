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
