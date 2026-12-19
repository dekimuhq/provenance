import assert from "node:assert/strict"
import test from "node:test"
import { parseHtml, text } from "../html.mjs"
import { explodeName, parseRegime, splitHead } from "../parse.mjs"
import { parseAct } from "../act.mjs"
import { applyAct, entriesOf, stateFrom } from "../layer.mjs"

const cell = (...ps) => `<td>${ps.map((p) => `<p class="tbl-norm">${p}</p>`).join("")}</td>`
const row = (no, name, info = "DOB: 1.1.1970", date = "1.1.2026") => `<tr>${cell(no)}${cell(...[].concat(name))}${cell(info)}${cell("reason")}${cell(date)}</tr>`
const head = `<tr>${cell("")}${cell("Name")}${cell("Identifying information")}${cell("Reasons")}${cell("Date of listing")}</tr>`
const mark = (m, celex) => `<tr><td colspan="5"><p class="modref"><a href="http://publications.europa.eu/resource/celex/${celex}" title="x">${m}</a></p></td></tr>`
const annex = (inner) => `<html><body><div id="anx_I"><p class="title-annex-1">ANNEX I</p><p class="title-annex-2">List of natural and legal persons, entities and bodies</p>
<p class="title-gr-seq-level-1">A. Natural persons</p><table>${head}${inner.persons}</table>
<p class="title-gr-seq-level-1">B. Legal persons, entities and bodies</p><table>${head}${inner.entities}</table></div></body></html>`

test("tree parser survives void tags, entities and stray close tags", () => {
  const t = parseHtml("<div><p>a&amp;b<br/>c</p></span><p>d</p></div>")
  assert.equal(text(t), "a&b c d")
})

test("names: aliases, script tags and numbered parts become separate names", () => {
  assert.deepEqual(explodeName("Ivan PETROV (a.k.a. Vanya PETROV; Ivan PETROFF)"), ["Ivan PETROV", "Vanya PETROV", "Ivan PETROFF"])
  assert.deepEqual(explodeName("Aleksandr IVANOV (Russian: Александр ИВАНОВ)"), ["Aleksandr IVANOV", "Александр ИВАНОВ"])
  assert.deepEqual(explodeName("1: ABU 2: ZAYD 3: UMAR"), ["ABU ZAYD UMAR"])
  assert.equal(splitHead("Al Rashid Trust (alias (a) Al-Rasheed Trust, (b) Al Rasheed Trust). Address: Pakistan.").aliases.length, 2)
})

test("table layout: persons and entities restart numbering, sections kept apart, lineage from markers", () => {
  const html = annex({
    persons: mark("▼M1", "32024R0001") + row("1.", ["Ana PEREZ", "a.k.a. Anita PEREZ"]) + row("2.", "Bob ROE"),
    entities: row("1.", "ACME LTD") + row("2.", "BETA GMBH"),
  })
  const { entries } = parseRegime(html, { regime: "2099R0001" })
  assert.equal(entries.length, 4)
  assert.deepEqual(entries.map((e) => e.section + e.no), ["P1", "P2", "E1", "E2"])
  assert.deepEqual(entries[0].names, ["Ana PEREZ", "Anita PEREZ"])
  assert.equal(entries[0].lineage.celex, "32024R0001")
})

test("goods tables in a persons-looking annex are not read as entries", () => {
  const html = `<div id="anx_II"><p class="title-annex-1">ANNEX II</p><p class="title-annex-2">List of goods</p><table><tr><td><p>CN code</p></td><td><p>Name of the good</p></td></tr></table></div>`
  assert.equal(parseRegime(html, { regime: "x" }).entries.length, 0)
})

const act = (instr, table) => `<html><body><p class="oj-doc-ti">COUNCIL IMPLEMENTING REGULATION (EU) 2099/9</p><p class="oj-doc-ti">of 1 January 2099</p><p class="oj-doc-ti">implementing Regulation (EU) No 1/2099 concerning restrictive measures</p>
<p class="oj-doc-ti">ANNEX</p><p class="oj-normal">${instr}</p><p class="oj-ti-grseq-1">Persons</p><table>${table}</table></body></html>`

test("act: add, replace and delete are recognised; unknown wording is unsupported, never silently skipped", () => {
  const body = head + row("3.", "Cy NEW")
  const add = parseAct(act("The following persons are added to the list set out in Annex I to Regulation (EU) No 1/2099:", body), { celex: "32099R0009" })
  assert.equal(add.ops[0].op, "add")
  assert.equal(add.ops[0].regime, "2099R0001")
  const odd = parseAct(act("Annex I is hereby reshuffled in the following manner for reasons:", body), { celex: "32099R0009" })
  assert.equal(odd.ops.length, 0)
  assert.ok(odd.unsupported.length)
})

test("layer: add, replace (accounted), delete, idempotent re-apply, conflicts leave state untouched", () => {
  const base = parseRegime(annex({ persons: row("1.", "Ana PEREZ") + row("2.", "Bob ROE"), entities: row("1.", "ACME LTD") }), { regime: "2099R0001" }).entries
  const state = stateFrom(base)
  const mk = (op, entries, extra = {}) => ({ celex: "32099R0009", ojDate: "2099-01-01", ops: [{ op, regime: "2099R0001", annex: "I", section: "P", entries, ...extra }] })
  const e = (no, ...names) => ({ regime: "2099R0001", annex: "I", section: "P", no, names, table: 1 })
  assert.deepEqual(applyAct(state, mk("add", [e("3", "Cy NEW")])).added, 1)
  assert.equal(applyAct(state, mk("add", [e("3", "Cy NEW")])).already, 1) // idempotent
  assert.equal(applyAct(state, mk("replace", [e("2", "Bob ROE-SMITH")])).replaced, 1)
  const before = entriesOf(state).length
  const bad = applyAct(state, mk("replace", [e("9", "Nobody")]))
  assert.ok(bad.conflicts.length && entriesOf(state).length === before) // all-or-nothing
  assert.equal(applyAct(state, mk("add", [e("1", "Someone ELSE")])).conflicts.length, 1) // slot taken by a different entry
  assert.equal(applyAct(state, { celex: "x", ops: [{ op: "delete", regime: "2099R0001", annex: "I", section: "P", numbers: ["1"] }] }).deleted, 1)
})
