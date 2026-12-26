import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { normaliseName } from "../normalise.mjs"
import { buildSupplement, carriedBy, GAP_RESERVE, MAX_ROWS, rowsSha256 } from "../supplement.mjs"

const FILL = MAX_ROWS - GAP_RESERVE // rows the name-absence rule fills to

const TODAY = "2099-03-01"
const ago = (n) => new Date(Date.parse(TODAY) - n * 86_400_000).toISOString().slice(0, 10)
const add = (o) => ({ celex: "32099R0010", ojDate: ago(2), op: "add", regime: "2014R0269", annex: "I", section: "P", no: "1", names: ["Ivan PETROV"], dob: null, listedOn: null, freeze: true, status: "applied", ...o })
const run = (p) => buildSupplement({ today: TODAY, buildSha256: "abc", fsfFileDate: "2099-01-01", now: "2099-03-01T06:00:00.000Z", ...p })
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

test("a carried row whose name the junk test now rejects is dropped, its entry's real names stay", () => {
  const e = add({ names: ["Ivan PETROV", "Khmer)"] })
  const id = `oj:32099R0010:2014R0269:I:P:1:${hashOf(add({ names: ["Ivan PETROV"] }))}`
  const row = (name) => ({ id, name, firstSeen: ago(5), celex: "32099R0010", ojDate: ago(5), regime: "2014R0269", annex: "I", status: "applied" })
  const r = run({ added: [], previous: { rows: [row("Ivan PETROV"), row("Khmer)")] } })
  assert.deepEqual(names(r), ["Ivan PETROV"])
  assert.ok(r.counts.droppedJunk >= 1)
  assert.ok(e)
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
  const later = buildSupplement({ today: "2099-03-02", fsfFileDate: "2099-01-01", added: [add({ names: ["Ivan PETROV"] })], buildSha256: "x" }).file.rows[0].id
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

test("cap: one row over MAX_ROWS throws 'refusing to publish'", () => {
  const added = Array.from({ length: MAX_ROWS + 1 }, (_, i) => add({ no: String(i), names: [`Person${String(i).padStart(4, "0")} UNIQUE`] }))
  assert.throws(() => run({ added }), /refusing to publish/)
  assert.equal(run({ added: added.slice(0, MAX_ROWS) }).file.rows.length, MAX_ROWS)
})

test("firstSeen is kept from previous; status follows today's list; a new row gets today", () => {
  const first = buildSupplement({ today: ago(3), fsfFileDate: "2099-01-01", added: [add({ status: "held" })], buildSha256: "x" })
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

test("file shape: v1, builtAt, a non-empty buildSha256, rows sorted; no build hash means nothing is published", () => {
  const r = run({ added: [add({})] })
  assert.deepEqual(Object.keys(r.file), ["v", "builtAt", "buildSha256", "fsfFileDate", "rows"])
  assert.equal(r.file.fsfFileDate, "2099-01-01")
  assert.equal(r.file.v, 1)
  assert.equal(r.file.buildSha256, "abc")
  assert.deepEqual(Object.keys(r.file.rows[0]).sort(), ["annex", "celex", "firstSeen", "id", "name", "ojDate", "regime", "status"])
  assert.throws(() => run({ added: [add({})], buildSha256: null }), /refusing to publish/)
  assert.throws(() => run({ added: [add({})], buildSha256: "" }), /refusing to publish/)
})

test("retired: an id aged out is never re-added (null ojDate, act still in added), and a suppressed id stays gone when unsuppressed", () => {
  const a = add({ ojDate: null })
  const id = hashOf(a)
  const old = { id: `oj:32099R0010:2014R0269:I:P:1:${id}`, name: "Ivan PETROV", firstSeen: ago(90), celex: "32099R0010", ojDate: null, regime: "2014R0269", annex: "I", status: "applied" }
  const day1 = run({ added: [a], previous: { rows: [old] } })
  assert.equal(day1.file.rows.length, 0)
  assert.equal(day1.counts.aged, 1)
  assert.equal(day1.retired[old.id], TODAY)
  const day2 = run({ added: [a], previous: day1.file, retired: day1.retired })
  assert.equal(day2.file.rows.length, 0, "not re-added with a fresh firstSeen")
  const first = run({ added: [add({ no: "2", names: ["Olga SIDOROVA"] })] })
  const sid = first.file.rows[0].id
  const s1 = run({ added: [add({ no: "2", names: ["Olga SIDOROVA"] })], previous: first.file, suppress: [sid] })
  assert.equal(s1.retired[sid], TODAY)
  const s2 = run({ added: [add({ no: "2", names: ["Olga SIDOROVA"] })], previous: s1.file, retired: s1.retired, suppress: [] })
  assert.equal(s2.file.rows.length, 0, "taking it off suppress.json does not bring it back")
})

test("validation: an invalid row is dropped and counted, new or carried; a datetime ojDate becomes its day; whitespace in an id component is replaced", () => {
  const good = { id: "oj:32099R0001:2014R0269:I:P:9:deadbeef", name: "Gone FROM-LIST", firstSeen: ago(10), celex: "32099R0001", ojDate: ago(12), regime: "2014R0269", annex: "I", status: "held" }
  const prev = { rows: [good, { ...good, id: "oj:has space:1", name: "Space ID" }, { ...good, id: "oj:32099R0001:x:y:z:1:00000000", name: "Bad Date", ojDate: `${ago(12)}T00:00:00Z` }, { ...good, id: "oj:a:b:c:d:2:00000000", name: "Ab" }, { ...good, id: "oj:a:b:c:d:3:00000000", name: "Bad Status", status: "pending" }] }
  const r = run({ added: [add({ ojDate: `${ago(2)}T10:00:00Z`, no: "1 bis" })], previous: prev })
  assert.deepEqual(r.file.rows.map((x) => x.name).sort(), ["Gone FROM-LIST", "Ivan PETROV"])
  assert.equal(r.counts.invalid, 4)
  const mine = r.file.rows.find((x) => x.name === "Ivan PETROV")
  assert.equal(mine.ojDate, ago(2))
  assert.match(mine.id, /^oj:32099R0010:2014R0269:I:P:1_bis:[0-9a-f]{8}$/)
  assert.ok(r.file.rows.every((x) => /^oj:\S+$/.test(x.id)))
  assert.equal(run({ added: [add({ ojDate: "last Tuesday" })] }).file.rows[0].ojDate, null)
})

test("rowsSha256 is the package's supplementRowsSha256: sorted unique id|normalised name, prefixed sha256:", () => {
  const rows = [{ id: "oj:b", name: "Zed ALPHA" }, { id: "oj:a", name: "Ivan PETROV" }, { id: "oj:a", name: "petrov ivan" }]
  assert.match(rowsSha256(rows), /^sha256:[0-9a-f]{64}$/)
  assert.equal(rowsSha256(rows), rowsSha256([...rows].reverse()))
  assert.equal(rowsSha256(rows), rowsSha256([rows[0], rows[1]]), "duplicates by normalised name collapse")
})

function cliSetup(report, fsf = "2099-01-01") {
  const d = mkdtempSync(join(tmpdir(), "sup-"))
  mkdirSync(join(d, "build"))
  if (fsf) {
    mkdirSync(join(d, "keep", "oj-check"), { recursive: true })
    writeFileSync(join(d, "keep", "oj-check", "state.json"), JSON.stringify({ fsfFileDate: fsf, readActs: {}, seen: {} }))
  }
  writeFileSync(join(d, "build", "report.json"), JSON.stringify(report))
  const cli = (...x) => spawnSync("node", [new URL("../supplement.mjs", import.meta.url).pathname, "--build", join(d, "build"), "--state", join(d, "keep"), "--today", TODAY, ...x], { encoding: "utf8" })
  const summary = () => JSON.parse(readFileSync(join(d, "build", "supplement.json"), "utf8"))
  return { d, cli, summary }
}

test("cli: writes the state copy (names) and a build summary with counts and rowsSha256 only; a corrupt previous stops the run", () => {
  const { d, cli, summary } = cliSetup({ snapshotSha256: "f".repeat(64), added: [add({})] })
  const r = cli()
  assert.equal(r.status, 0, r.stderr)
  const file = JSON.parse(readFileSync(join(d, "keep", "supplement", "supplement.json"), "utf8"))
  assert.equal(file.buildSha256, "f".repeat(64))
  assert.ok(!readFileSync(join(d, "build", "supplement.json"), "utf8").includes("PETROV"), "the summary that reaches git carries no name")
  assert.equal(summary().rows, 1)
  assert.equal(summary().rowsSha256, rowsSha256(file.rows))
  assert.equal(cli("--suppress", join(d, "none.json")).status, 0, "an absent suppress.json is []")
  writeFileSync(join(d, "keep", "supplement", "supplement.json"), "{nope")
  assert.equal(cli().status, 1)
  assert.equal(readFileSync(join(d, "keep", "supplement", "supplement.json"), "utf8"), "{nope", "left untouched")
})

test("cli: a failed run leaves {ok:false,error} in the build summary and clears yesterday's; a build without snapshotSha256 publishes nothing", () => {
  const { d, cli, summary } = cliSetup({ snapshotSha256: "f".repeat(64), added: [add({})] })
  assert.equal(cli().status, 0)
  assert.equal(summary().ok, true)
  writeFileSync(join(d, "build", "report.json"), JSON.stringify({ added: [add({})] }))
  const before = readFileSync(join(d, "keep", "supplement", "supplement.json"), "utf8")
  const r = cli()
  assert.equal(r.status, 1)
  assert.equal(summary().ok, false)
  assert.match(summary().error, /snapshotSha256/)
  assert.equal(readFileSync(join(d, "keep", "supplement", "supplement.json"), "utf8"), before, "the stored copy is untouched")
  writeFileSync(join(d, "build", "report.json"), "{}")
  assert.equal(cli().status, 1)
  assert.equal(summary().ok, false)
})

test("cli: with no local previous (out/ wiped) the fallback copy is the previous: a row whose act left added is kept", () => {
  const { d, cli, summary } = cliSetup({ snapshotSha256: "f".repeat(64), added: [] })
  const row = { id: "oj:32099R0001:2014R0269:I:P:9:deadbeef", name: "Gone FROM-LIST", firstSeen: ago(20), celex: "32099R0001", ojDate: ago(25), regime: "2014R0269", annex: "I", status: "held" }
  writeFileSync(join(d, "clone.json"), JSON.stringify({ v: 1, builtAt: "2026-01-01T00:00:00.000Z", buildSha256: "x", rows: [row] }))
  const without = cli()
  assert.equal(without.status, 0, without.stderr)
  assert.equal(summary().rows, 0, "no fallback given: removed by absence is exactly what the fallback prevents")
  rmSync(join(d, "keep", "supplement"), { recursive: true })
  const r = cli("--previous-fallback", join(d, "clone.json"))
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(JSON.parse(readFileSync(join(d, "keep", "supplement", "supplement.json"), "utf8")).rows, [row])
  // The local copy wins once it exists.
  writeFileSync(join(d, "clone.json"), "{garbage")
  assert.equal(cli("--previous-fallback", join(d, "clone.json")).status, 0, "an unreadable fallback is not even read")
})

test("cli: suppress.json as the private repo documents it ([{id,reason,on,by}]), plain ids, and {ids}", () => {
  const { d, cli, summary } = cliSetup({ snapshotSha256: "f".repeat(64), added: [add({}), add({ no: "2", names: ["Olga SIDOROVA"] }), add({ no: "3", names: ["Pavel KOVALEV"] })] })
  assert.equal(cli().status, 0)
  const ids = [...new Set(JSON.parse(readFileSync(join(d, "keep", "supplement", "supplement.json"), "utf8")).rows.map((r) => r.id))]
  writeFileSync(join(d, "s.json"), JSON.stringify([{ id: ids[0], reason: "cleared", on: "2099-02-01", by: "founder" }, ids[1]]))
  assert.equal(cli("--suppress", join(d, "s.json")).status, 0)
  assert.equal(summary().suppressed, 2)
  assert.equal(summary().rows, 1)
  writeFileSync(join(d, "s.json"), JSON.stringify({ ids: [ids[2]] }))
  assert.equal(cli("--suppress", join(d, "s.json")).status, 0)
  assert.equal(summary().suppressed, 1)
  writeFileSync(join(d, "s.json"), JSON.stringify([{ reason: "no id" }]))
  assert.equal(cli("--suppress", join(d, "s.json")).status, 1)
  assert.equal(summary().ok, false)
})

test("fsf date: a NEW row needs ojDate on or after it (inclusive); a null ojDate passes; the 30-day bound still applies", () => {
  const fsf = ago(10)
  const before = add({ ojDate: ago(11), no: "1", names: ["Before FSFDATE"] })
  const on = add({ ojDate: ago(10), no: "2", names: ["Exactly ONDATE"] })
  const after = add({ ojDate: ago(3), no: "3", names: ["After FSFDATE"] })
  const nodate = add({ ojDate: null, no: "4", names: ["Nodate PERSON"] })
  const r = run({ added: [before, on, after, nodate], fsfFileDate: fsf })
  assert.deepEqual(names(r).sort(), ["After FSFDATE", "Exactly ONDATE", "Nodate PERSON"])
  assert.equal(r.file.fsfFileDate, fsf)
  // An old FSF date does not lift the 30-day upper bound.
  assert.equal(run({ added: [add({ ojDate: ago(31) })], fsfFileDate: ago(60) }).file.rows.length, 0)
  assert.throws(() => run({ added: [], fsfFileDate: null }), /FSF file date/)
  assert.throws(() => run({ added: [], fsfFileDate: "2099-13-45" }), /FSF file date/)
})

test("fsf date: an id already in previous is kept, and its status still updates, whatever the date; moving the date never removes a row", () => {
  const a = add({ ojDate: ago(11), status: "held" })
  const first = run({ added: [a], fsfFileDate: ago(30) })
  assert.equal(first.file.rows.length, 1)
  const later = run({ added: [{ ...a, status: "applied" }], previous: first.file, fsfFileDate: ago(5) })
  assert.equal(later.file.rows.length, 1)
  assert.equal(later.file.rows[0].status, "applied")
  assert.equal(later.file.rows[0].firstSeen, TODAY, "firstSeen kept from previous")
  const gone = run({ added: [], previous: first.file, fsfFileDate: ago(1) })
  assert.equal(gone.file.rows.length, 1, "absent from added and older than the date: still kept")
})

test("cli: the FSF date comes from the OJ check state; --fsf-date overrides; a missing or invalid one publishes nothing", () => {
  const rep = { snapshotSha256: "f".repeat(64), added: [add({ ojDate: "2099-02-20" })] }
  const { d, cli, summary } = cliSetup(rep, "2099-02-21")
  assert.equal(cli().status, 0)
  assert.equal(summary().rows, 0, "act dated before the state's FSF date is not a new row")
  const file = () => JSON.parse(readFileSync(join(d, "keep", "supplement", "supplement.json"), "utf8"))
  assert.equal(file().fsfFileDate, "2099-02-21")
  assert.equal(cli("--fsf-date", "2099-02-20").status, 0)
  assert.equal(summary().rows, 1, "--fsf-date overrides the state")
  assert.equal(file().fsfFileDate, "2099-02-20")
  const none = cliSetup(rep, null)
  const r = none.cli()
  assert.equal(r.status, 1)
  assert.match(r.stderr, /FSF file date/)
  assert.equal(none.summary().ok, false)
  assert.equal(none.cli("--fsf-date", "soon").status, 1)
  const bad = cliSetup(rep, "not-a-date")
  assert.equal(bad.cli().status, 1)
  assert.equal(bad.summary().ok, false)
  assert.equal(bad.cli("--fsf-date", "2099-02-20").status, 0, "the override does not need the state")
})

// Name-absence rule (FSF 16-12 gap): entries of the build's final list the FSF copy does not carry become NEW rows, from the floor on.
const fsfOf = (...ns) => new Set(ns.map(normaliseName))
const pe = (o) => ({ id: "2014R0269|I|P|1", celex: "32099R0005", ojDate: ago(60), regime: "2014R0269", annex: "I", section: "P", no: "1", names: ["Missing PERSON"], freeze: true, ...o })
const gap = (pool, o = {}) => run({ added: [], gapPool: pool, gapFrom: ago(90), fsfFileDate: ago(10), fsfNames: fsfOf("Someone ELSE"), ...o })

test("gap rule: a pool entry the FSF does not carry is a new row though its act is older than the FSF file date and the window", () => {
  const r = gap([pe({}), pe({ no: "2", names: ["Carried PERSON"] })], { fsfNames: fsfOf("Carried PERSON") })
  assert.deepEqual(names(r), ["Missing PERSON"])
  assert.equal(r.counts.gapRows, 1)
  assert.equal(r.file.rows[0].celex, "32099R0005")
  assert.equal(r.file.rows[0].ojDate, ago(60))
})

test("gap rule: off without a floor, without the FSF names, and an act before the floor, a null date or a non-freeze entry are not taken", () => {
  assert.equal(gap([pe({})], { gapFrom: null }).file.rows.length, 0)
  assert.equal(gap([pe({})], { fsfNames: null }).file.rows.length, 0)
  assert.equal(gap([pe({ ojDate: ago(91) })]).file.rows.length, 0, "before the floor")
  assert.equal(gap([pe({ ojDate: ago(90) })]).file.rows.length, 1, "on the floor")
  assert.equal(gap([pe({ ojDate: null })]).file.rows.length, 0, "no date, no floor test")
  assert.equal(gap([pe({ freeze: false })]).file.rows.length, 0)
})

test("carriedBy: the first name, or more than half of the names; one shared alias out of many does not hide an entry", () => {
  const F = fsfOf("Alpha ONE", "Beta TWO", "Delta FOUR")
  const k = (...n) => n.map(normaliseName)
  assert.equal(carriedBy(F, k("Alpha ONE", "Gamma THREE", "Epsilon FIVE")), true, "first name carried")
  assert.equal(carriedBy(F, k("Zeta SIX", "Beta TWO", "Delta FOUR", "Eta SEVEN")), false, "exactly half is not enough")
  assert.equal(carriedBy(F, k("Zeta SIX", "Beta TWO", "Delta FOUR")), true, "more than half carried")
  assert.equal(carriedBy(F, k("Zeta SIX", "Beta TWO", "Eta SEVEN")), false, "one alias of three is not enough")
  assert.equal(carriedBy(F, k("Zeta SIX")), false)
})

test("gap rule: an entry the date rule already took is taken once; an entry in both lists with the same names is not doubled", () => {
  const fresh = add({ ojDate: ago(1), regime: "2014R0269", annex: "I", section: "P", no: "1", names: ["Missing PERSON"] })
  const r = gap([pe({ celex: "32099R0010", ojDate: ago(1) })], { added: [fresh], fsfFileDate: ago(10) })
  assert.equal(r.file.rows.length, 1)
  assert.equal(r.counts.gapRows, 0, "counted as a date row")
})

test("gap rule keeps the other filters: a junk-only entry is no row, and suppress and the tombstone still apply", () => {
  const pool = [pe({ no: "3", names: ["a.k.a.", "Ab"] }), pe({ no: "4", names: ["Suppressed PERSON"] }), pe({ no: "5", names: ["Retired PERSON"] })]
  const first = gap(pool)
  const id4 = first.file.rows.find((x) => x.name === "Suppressed PERSON").id
  const id5 = first.file.rows.find((x) => x.name === "Retired PERSON").id
  assert.equal(first.file.rows.length, 2, "the junk-only entry gave no row")
  const r = gap(pool, { suppress: [id4], retired: { [id5]: ago(1) } })
  assert.equal(r.file.rows.length, 0)
  assert.equal(r.counts.suppressed, 1)
})

test("gap rule: the app cap is never breached by the backlog: new gap entries are dropped, today's date-rule rows stay", () => {
  const fresh = Array.from({ length: 5 }, (_, i) => add({ ojDate: ago(1), no: `f${i}`, names: [`Fresh PERSON${String.fromCharCode(65 + i)}`] }))
  const backlog = Array.from({ length: MAX_ROWS + 100 }, (_, i) => pe({ no: `g${i}`, names: [`Backlog PERSON${i}X`] }))
  const r = gap(backlog, { added: fresh })
  assert.equal(r.file.rows.length, FILL, "filled to the cap minus the reserve, not to the brim")
  assert.equal(r.counts.gapRows, FILL - 5)
  assert.equal(r.counts.gapDropped, 405)
  assert.equal(names(r).filter((n) => n.startsWith("Fresh")).length, 5)
})

test("gap rule is additive: a gap row stays when the FSF later carries it; it does NOT age out while the FSF still lacks it, and ages out (tombstoned, never re-added) once the FSF carries it", () => {
  const first = gap([pe({})])
  assert.equal(first.file.rows.length, 1)
  const carried = gap([pe({})], { previous: first.file, fsfNames: fsfOf("Missing PERSON") })
  assert.equal(carried.file.rows.length, 1, "the apps expire it; this file keeps it")
  assert.equal(carried.counts.gapRows, 0, "only NEW ids count")
  const later = new Date(Date.parse(TODAY) + 91 * 86_400_000).toISOString().slice(0, 10)
  const at = (o) => buildSupplement({ added: [], gapPool: [pe({})], gapFrom: ago(90), previous: first.file, today: later, buildSha256: "abc", fsfFileDate: ago(10), retired: {}, ...o })
  assert.equal(at({ fsfNames: fsfOf("Other") }).file.rows.length, 1, "still not in the FSF at day 91: still screened")
  const done = at({ fsfNames: fsfOf("Missing PERSON") })
  assert.equal(done.file.rows.length, 0, "the FSF carries it now: ages out")
  assert.ok(Object.keys(done.retired).length === 1, "tombstoned, so the pool does not bring it back")
})

test("gap rule: over the line the OLDEST acts are held back first", () => {
  const mk = (i, ojDate) => pe({ no: `${ojDate === ago(80) ? "a" : "z"}${i}`, ojDate, names: [`Backlog PERSON${i}X`] }) // ids sort the other way round from age
  const pool = [...Array.from({ length: MAX_ROWS / 2 }, (_, i) => mk(i, ago(80))), ...Array.from({ length: MAX_ROWS / 2 }, (_, i) => mk(MAX_ROWS + i, ago(5)))]
  const r = gap(pool)
  const dates = new Set(r.file.rows.map((x) => x.ojDate))
  assert.ok(dates.has(ago(5)), "the newer listings are kept")
  assert.ok(r.counts.gapDropped > 0)
  assert.ok(r.file.rows.filter((x) => x.ojDate === ago(80)).length < r.file.rows.filter((x) => x.ojDate === ago(5)).length)
})

test("fsfNameSet: whole name, else first+middle+last, normalised like the apps; a BOM and CRLF are fine", async () => {
  const { fsfNameSet } = await import("../fsf-names.mjs")
  const csv = '\uFEFFEntity_LogicalId;NameAlias_WholeName;NameAlias_FirstName;NameAlias_MiddleName;NameAlias_LastName\r\n1;"Acme, Ltd.";;;\r\n2;;Ivan;Ivanovich;PETROV\r\n3;;;;\r\n'
  const { names, rows } = fsfNameSet(csv)
  assert.equal(rows, 3)
  assert.deepEqual([...names].sort(), [normaliseName("Acme Ltd"), normaliseName("Ivan Ivanovich PETROV")].sort())
})

test("cli: floor + FSF copy named for the file date + gap-pool.json switch the rule on; each missing one leaves it off and says so", () => {
  const rep = { snapshotSha256: "f".repeat(64), added: [] }
  const { d, cli, summary } = cliSetup(rep, "2099-02-20")
  const fsfDir = join(d, "fsf")
  mkdirSync(fsfDir)
  writeFileSync(join(d, "build", "gap-pool.json"), JSON.stringify([pe({ ojDate: "2099-01-15", names: ["Gap PERSON"] })]))
  const args = ["--fsf-dir", fsfDir, "--gap-from", "2099-01-01"]
  assert.equal(cli("--fsf-dir", fsfDir).status, 0)
  assert.match(summary().gapRule, /^off: no --gap-from/)
  assert.equal(cli(...args).status, 0)
  assert.match(summary().gapRule, /^off: no FSF copy/)
  writeFileSync(join(fsfDir, "fsf-20990220-FULL-1_1.csv"), "NameAlias_WholeName\nX\n")
  assert.equal(cli(...args).status, 0)
  assert.match(summary().gapRule, /^off: fsf-20990220.*does not read as an FSF file/)
  const lines = ["Entity_LogicalId;NameAlias_WholeName"]
  for (let i = 0; i < 10_000; i++) lines.push(`${i};Listed Name Number${i}`)
  writeFileSync(join(fsfDir, "fsf-20990220-FULL-1_1.csv"), lines.join("\n"))
  const r = cli(...args)
  assert.equal(r.status, 0, r.stderr)
  assert.equal(summary().rows, 1)
  assert.equal(summary().gapRows, 1)
  assert.match(summary().gapRule, /^on from 2099-01-01: fsf-20990220-FULL-1_1\.csv sha256:[0-9a-f]{64}$/)
  assert.ok(!JSON.stringify(summary()).includes("Gap PERSON"), "the summary carries no name")
  assert.equal(cli(...args, "--fsf-date", "2099-03-01").status, 0)
  assert.match(summary().gapRule, /^off: no FSF copy/, "a copy of another date is not used")
  writeFileSync(join(d, "build", "gap-pool.json"), "{}")
  assert.equal(cli(...args, "--fsf-date", "2099-02-20").status, 0)
  assert.match(summary().gapRule, /^off: the build wrote no gap-pool/)
  assert.equal(cli("--gap-from", "soon").status, 1)
})

test("gap rule: the next day's date-rule rows still fit after a full backlog day (the reserve), and nothing is thrown", () => {
  const backlog = Array.from({ length: MAX_ROWS + 100 }, (_, i) => pe({ no: `g${i}`, names: [`Backlog PERSON${i}X`] }))
  const day1 = gap(backlog)
  const fresh = Array.from({ length: 250 }, (_, i) => add({ ojDate: ago(0), no: `n${i}`, names: [`Newact PERSON${i}Y`] }))
  const day2 = gap(backlog, { added: fresh, previous: day1.file })
  assert.equal(names(day2).filter((n) => n.startsWith("Newact")).length, 250)
  assert.ok(day2.file.rows.length <= MAX_ROWS)
})

test("gap rule: an entry already carried, suppressed or retired under ANOTHER id spelling (same regime, annex and names) is not taken again", () => {
  const hashId = (a) => run({ added: [{ ...a, ojDate: ago(1) }] }).file.rows[0].id
  const e = pe({ no: "57", section: "P", names: ["Twin PERSON"] })
  const idOf = hashId(add({ regime: "2014R0269", annex: "I", section: "P", no: "", names: ["Twin PERSON"], celex: "32099R0005" }))
  assert.notEqual(idOf, hashId(add({ regime: "2014R0269", annex: "I", section: "P", no: "57", names: ["Twin PERSON"], celex: "32099R0005" })))
  // carried under the other spelling
  const prev = { rows: [{ id: idOf, name: "Twin PERSON", firstSeen: ago(3), celex: "32099R0005", ojDate: ago(40), regime: "2014R0269", annex: "I", status: "applied" }] }
  assert.equal(gap([e], { previous: prev }).file.rows.length, 1, "no doubling")
  // suppressed under the other spelling
  assert.equal(gap([e], { suppress: [idOf] }).file.rows.length, 0)
  // retired (tombstone) under the other spelling
  assert.equal(gap([e], { retired: { [idOf]: ago(5) } }).file.rows.length, 0)
})

test("gap rule: a day the rule cannot run (no FSF copy yet) ages and tombstones nothing; the next day the row is still there", () => {
  const first = gap([pe({})])
  const later = new Date(Date.parse(TODAY) + 91 * 86_400_000).toISOString().slice(0, 10)
  const at = (o) => buildSupplement({ added: [], gapPool: [pe({})], gapFrom: ago(90), previous: first.file, today: later, buildSha256: "abc", fsfFileDate: ago(10), retired: {}, ...o })
  const down = at({ fsfNames: null })
  assert.equal(down.file.rows.length, 1)
  assert.deepEqual(down.retired, {}, "nothing tombstoned")
  assert.equal(at({ fsfNames: fsfOf("Other"), previous: down.file, retired: down.retired }).file.rows.length, 1)
})

test("gap rule: when exempt rows (past 90 days, still not in the FSF) fill the file, a big new act evicts the OLDEST of them, not tombstoned, instead of the publish being refused", () => {
  const pool = Array.from({ length: FILL }, (_, i) => pe({ no: `${i < FILL / 2 ? "a" : "z"}${i}`, ojDate: i < FILL / 2 ? ago(120) : ago(100), names: [`Backlog PERSON${i}X`] }))
  const old = ago(95)
  const day1 = buildSupplement({ added: [], gapPool: pool, gapFrom: ago(200), fsfNames: fsfOf("Other"), today: old, buildSha256: "abc", fsfFileDate: ago(150) })
  assert.equal(day1.file.rows.length, FILL)
  const fresh = Array.from({ length: 600 }, (_, i) => add({ ojDate: ago(0), no: `n${i}`, names: [`Newact PERSON${i}Y`] }))
  const day2 = buildSupplement({ added: fresh, gapPool: pool, gapFrom: ago(200), fsfNames: fsfOf("Other"), previous: day1.file, today: TODAY, buildSha256: "abc", fsfFileDate: ago(10) })
  assert.equal(day2.file.rows.filter((x) => x.name.startsWith("Newact")).length, 600, "the new act is published whole")
  assert.equal(day2.file.rows.length, MAX_ROWS)
  assert.equal(day2.counts.gapEvicted, 300)
  assert.deepEqual(day2.retired, {}, "evicted entries are not tombstoned")
  assert.equal(day2.file.rows.filter((x) => x.ojDate === ago(120)).length, FILL / 2 - 300, "the 300 oldest went first")
  // the same overflow on a day the rule cannot run (no FSF copy yet)
  const down = buildSupplement({ added: fresh, gapPool: pool, gapFrom: ago(200), fsfNames: null, previous: day1.file, today: TODAY, buildSha256: "abc", fsfFileDate: ago(10) })
  assert.equal(down.file.rows.length, MAX_ROWS)
  assert.deepEqual(down.retired, {})
})

test("gap rule: rows still inside their 90 days are never evicted, the overflow is refused loudly as before", () => {
  const first = Array.from({ length: FILL }, (_, i) => add({ ojDate: ago(2), no: `a${i}`, names: [`Actone PERSON${i}X`] }))
  const day1 = run({ added: first, fsfFileDate: ago(10) })
  const fresh = Array.from({ length: 600 }, (_, i) => add({ ojDate: ago(0), no: `n${i}`, names: [`Newact PERSON${i}Y`] }))
  assert.throws(() => run({ added: [...first, ...fresh], previous: day1.file, fsfFileDate: ago(10) }), /refusing to publish/)
})

test("gap rule: the same entry stored with a section-less id (replaceNamed) keeps its exemption and is not doubled by the pool's person spelling", () => {
  const names1 = ["Ivan Ivanovich PETROV"]
  const asDate = add({ ojDate: ago(1), section: "", no: "", names: names1 }) // what a replaceNamed act printed
  const first = run({ added: [asDate], fsfFileDate: ago(10) })
  assert.equal(first.file.rows.length > 0, true)
  const later = new Date(Date.parse(TODAY) + 91 * 86_400_000).toISOString().slice(0, 10)
  const poolE = pe({ section: "P", no: "57", ojDate: ago(1), names: names1 })
  const r = buildSupplement({ added: [], gapPool: [poolE], gapFrom: ago(90), fsfNames: fsfOf("Other"), previous: first.file, today: later, buildSha256: "abc", fsfFileDate: ago(10), retired: {} })
  assert.equal(r.file.rows.length, first.file.rows.length, "still screened at day 91 and not doubled")
})
