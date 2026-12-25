import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { buildSupplement } from "../supplement.mjs"

const TODAY = "2099-03-01"
const ago = (n) => new Date(Date.parse(TODAY) - n * 86_400_000).toISOString().slice(0, 10)
const add = (o) => ({ celex: "32099R0010", ojDate: ago(2), op: "add", regime: "2014R0269", annex: "I", section: "P", no: "1", names: ["Ivan PETROV"], dob: null, listedOn: null, freeze: true, status: "applied", ...o })
const run = (p) => buildSupplement({ today: TODAY, buildSha256: "abc", now: "2099-03-01T06:00:00.000Z", ...p })
const names = (r) => r.file.rows.map((x) => x.name)

test("freeze only: a non-freeze annex row is excluded", () => {
  const r = run({ added: [add({}), add({ no: "2", names: ["Trade RESTRICTION"], freeze: false })] })
  assert.deepEqual(names(r), ["Ivan PETROV"])
})

test("30-day window: 31 days old is excluded unless already in previous; a null ojDate is included", () => {
  const old = add({ ojDate: ago(31), no: "2", names: ["Olga SIDOROVA"] })
  const edge = add({ ojDate: ago(30), no: "3", names: ["Pavel KOVALEV"] })
  const nodate = add({ ojDate: null, no: "4", names: ["Dmitri ORLOV"] })
  const first = run({ added: [old, edge, nodate] })
  assert.deepEqual(names(first).sort(), ["Dmitri ORLOV", "Pavel KOVALEV"])
  const again = run({ added: [old], previous: { rows: [{ id: `oj:32099R0010:2014R0269:I:P:2:${hashOf(old)}`, name: "Olga SIDOROVA", firstSeen: ago(5), celex: "32099R0010", ojDate: ago(31), regime: "2014R0269", annex: "I", status: "applied" }] } })
  assert.deepEqual(names(again), ["Olga SIDOROVA"])
})
const hashOf = (a) => run({ added: [{ ...a, ojDate: ago(1) }] }).file.rows[0].id.split(":").pop()

test("readActs is not an input: the function takes no oj-check state, an entry an act printed is a row", () => {
  assert.equal(run({ added: [add({})], readActs: { "32099R0010": { on: TODAY } } }).file.rows.length, 1)
})

test("replaceAll inBase: true is excluded, false is included", () => {
  const r = run({ added: [add({ op: "replaceAll", inBase: true, names: ["Known PERSON"] }), add({ op: "replaceAll", inBase: false, no: "2", names: ["Fresh PERSON"] })] })
  assert.deepEqual(names(r), ["Fresh PERSON"])
})

test("names expanded: spelling variants are rows, junk and short names are dropped and counted", () => {
  const r = run({ added: [add({ names: ["Alexander (Alexandr) BASTRYKIN", "a.k.a.", "Li"] })] })
  assert.deepEqual(names(r).sort(), ["Alexander (Alexandr) BASTRYKIN", "Alexander BASTRYKIN", "Alexandr BASTRYKIN"].sort())
  assert.ok(r.counts.droppedJunk >= 2)
  assert.equal(new Set(r.file.rows.map((x) => x.id)).size, 1, "all names of one entry share one id")
})

test("an entry with no usable name is counted as nameless, not a row", () => {
  const r = run({ added: [add({ names: ["a.k.a.", "Ab"] })] })
  assert.equal(r.file.rows.length, 0)
  assert.equal(r.counts.nameless, 1)
})

test("id hash: same key + different names differ; the same entry on two days is the same id", () => {
  const a = run({ added: [add({ names: ["Ivan PETROV"] })] }).file.rows[0].id
  const b = run({ added: [add({ names: ["Boris SMIRNOV"] })] }).file.rows[0].id
  assert.notEqual(a, b)
  const later = buildSupplement({ today: "2099-03-02", added: [add({ names: ["Ivan PETROV"] })], buildSha256: "x" }).file.rows[0].id
  assert.equal(a, later)
  assert.match(a, /^oj:32099R0010:2014R0269:I:P:1:[0-9a-f]{8}$/)
  // normalised: a legal form or case difference does not change the hash
  assert.equal(run({ added: [add({ names: ["ivan   petrov"] })] }).file.rows[0].id, a)
})

test("never removed by absence: a previous row not in today's added is kept, with its firstSeen and status", () => {
  const prev = { id: "oj:32099R0001:2014R0269:I:P:9:deadbeef", name: "Gone FROM-LIST", firstSeen: ago(40), celex: "32099R0001", ojDate: ago(45), regime: "2014R0269", annex: "I", status: "held" }
  const r = run({ added: [], previous: { rows: [prev] } })
  assert.deepEqual(r.file.rows, [prev])
  assert.equal(r.counts.newRows, 0)
})

test("90-day age-out: firstSeen 91 days ago leaves, 89 stays; an act still listed does not bring it back", () => {
  const mk = (n, no) => ({ id: `oj:32099R0010:2014R0269:I:P:${no}:00000000`, name: "Old ENTRY", firstSeen: ago(n), celex: "32099R0010", ojDate: ago(n), regime: "2014R0269", annex: "I", status: "applied" })
  const r = run({ added: [], previous: { rows: [mk(91, 1), mk(89, 2)] } })
  assert.deepEqual(r.file.rows.map((x) => x.id.split(":")[5]), ["2"])
  assert.equal(r.counts.aged, 1)
  const a = add({ names: ["Ivan PETROV"], ojDate: null })
  const id = hashOf(a)
  const stale = { id: `oj:32099R0010:2014R0269:I:P:1:${id}`, name: "Ivan PETROV", firstSeen: ago(90), celex: "32099R0010", ojDate: null, regime: "2014R0269", annex: "I", status: "applied" }
  assert.equal(run({ added: [a], previous: { rows: [stale] } }).file.rows.length, 0)
})

test("suppress: a suppressed id is excluded and counted, from added and from previous", () => {
  const first = run({ added: [add({}), add({ no: "2", names: ["Olga SIDOROVA"] })] })
  const [x, y] = [...new Set(first.file.rows.map((r) => r.id))]
  const r = run({ added: [add({})], previous: first.file, suppress: [x, y] })
  assert.equal(r.file.rows.length, 0)
  assert.equal(r.counts.suppressed, 2)
})

test("cap: 2,001 rows throws 'refusing to publish'", () => {
  const added = Array.from({ length: 2001 }, (_, i) => add({ no: String(i), names: [`Person${String(i).padStart(4, "0")} UNIQUE`] }))
  assert.throws(() => run({ added }), /refusing to publish/)
  assert.equal(run({ added: added.slice(0, 2000) }).file.rows.length, 2000)
})

test("firstSeen is kept from previous; status follows today's list; a new row gets today", () => {
  const first = buildSupplement({ today: ago(3), added: [add({ status: "held" })], buildSha256: "x" })
  assert.equal(first.file.rows[0].firstSeen, ago(3))
  const r = run({ added: [add({ status: "applied" }), add({ no: "2", names: ["Olga SIDOROVA"] })], previous: first.file })
  const byName = Object.fromEntries(r.file.rows.map((x) => [x.name, x]))
  assert.equal(byName["Ivan PETROV"].firstSeen, ago(3))
  assert.equal(byName["Ivan PETROV"].status, "applied")
  assert.equal(byName["Olga SIDOROVA"].firstSeen, TODAY)
  assert.equal(r.counts.newRows, 1)
})

test("min length: a 2-character normalised name is dropped, and a legal form does not count toward the length", () => {
  assert.equal(run({ added: [add({ names: ["Li"] })] }).file.rows.length, 0)
  assert.equal(run({ added: [add({ names: ["Li Holding Ltd"] })] }).file.rows.length, 0, "normalises to 'li'")
  assert.equal(run({ added: [add({ names: ["Lee"] })] }).file.rows.length, 1)
})

test("file shape: v1, builtAt, buildSha256 string ('' when the build has none), rows sorted", () => {
  const r = run({ added: [add({})], buildSha256: null })
  assert.deepEqual(Object.keys(r.file), ["v", "builtAt", "buildSha256", "rows"])
  assert.equal(r.file.v, 1)
  assert.equal(r.file.buildSha256, "")
  assert.deepEqual(Object.keys(r.file.rows[0]).sort(), ["annex", "celex", "firstSeen", "id", "name", "ojDate", "regime", "status"])
})

test("cli: writes the state copy (names) and a build summary with counts and sha only; a corrupt previous stops the run", () => {
  const d = mkdtempSync(join(tmpdir(), "sup-"))
  mkdirSync(join(d, "build"))
  writeFileSync(join(d, "build", "report.json"), JSON.stringify({ snapshotSha256: "f".repeat(64), added: [add({})] }))
  const cli = (...x) => spawnSync("node", [new URL("../supplement.mjs", import.meta.url).pathname, "--build", join(d, "build"), "--state", join(d, "keep"), "--today", TODAY, ...x], { encoding: "utf8" })
  const r = cli()
  assert.equal(r.status, 0, r.stderr)
  const file = JSON.parse(readFileSync(join(d, "keep", "supplement", "supplement.json"), "utf8"))
  assert.equal(file.buildSha256, "f".repeat(64))
  const sum = readFileSync(join(d, "build", "supplement.json"), "utf8")
  assert.ok(!sum.includes("PETROV"), "the summary that reaches git carries no name")
  assert.equal(JSON.parse(sum).rows, 1)
  assert.match(JSON.parse(sum).sha256, /^[0-9a-f]{64}$/)
  assert.equal(cli("--suppress", join(d, "none.json")).status, 0, "an absent suppress.json is []")
  writeFileSync(join(d, "keep", "supplement", "supplement.json"), "{nope")
  assert.equal(cli().status, 1)
  assert.equal(readFileSync(join(d, "keep", "supplement", "supplement.json"), "utf8"), "{nope", "left untouched")
})
