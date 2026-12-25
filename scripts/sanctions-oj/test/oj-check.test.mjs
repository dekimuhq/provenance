import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

const CHECK = new URL("../oj-check.mjs", import.meta.url).pathname
const row = (o) => ({ celex: "32099R0010", ojDate: "2099-01-10", op: "add", regime: "2014R0269", annex: "I", section: "P", no: "1", names: ["Ivan PETROV"], dob: null, listedOn: null, freeze: true, status: "applied", ...o })

function setup(report) {
  const d = mkdtempSync(join(tmpdir(), "ojc-"))
  mkdirSync(join(d, "build"))
  if (report) writeFileSync(join(d, "build", "report.json"), JSON.stringify({ missingActs: [], unparsedActs: [], ...report }))
  const run = (...extra) => spawnSync("node", [CHECK, "--build", join(d, "build"), "--state", join(d, "st"), "--today", "2099-01-11", ...extra], { encoding: "utf8" })
  const summary = () => JSON.parse(readFileSync(join(d, "build", "oj-check.json"), "utf8"))
  return { d, run, summary }
}

test("oj-check: refuses without state, and --init needs the FSF file date", () => {
  const { run } = setup({ added: [] })
  assert.equal(run().status, 1)
  assert.match(run("--init").stderr, /needs --fsf-date/)
  assert.match(run("--init", "--fsf-date", "2099-01-01", "--read", "32099R0010").stderr, /needs --note/)
  assert.equal(run("--init", "--fsf-date", "2099-01-01").status, 0)
  assert.match(run("--init", "--fsf-date", "2099-01-01").stderr, /runs once/)
})

test("oj-check: lists each new freeze entry once; skips acts the FSF date covers, acts marked read and non-freeze annexes", () => {
  const added = [
    row({}),
    row({ no: "2", names: ["Local name: ООО Ромашка", "Romashka LLC"], section: "E", status: "held" }),
    row({ celex: "32098R0001", ojDate: "2098-12-31", names: ["Old LISTING"] }), // on or before the FSF file date: the FSF carries it
    row({ celex: "32099R0011", names: ["Already READ"] }), // read by the founder
    row({ annex: "V", regime: "2006R0765", freeze: false, names: ["Trade RESTRICTION"] }),
    row({ celex: "32099R0012", op: "replace", names: ["ivan petrov"] }), // printed again by a LATER act: listed once for that act (review 25-12: a re-listing must show)
    row({ names: ["IVAN  Petrov"] }), // same act, same entry, same names after normalising: not listed twice
  ]
  const { d, run, summary } = setup({ added, missingActs: ["32099R0013", "32099R0011"] })
  assert.equal(run("--init", "--fsf-date", "2099-01-01", "--read", "32099R0011", "--note", "test").status, 0)
  const r = run()
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(summary(), { ok: true, date: "2099-01-11", fsfFileDate: "2099-01-01", new: 3, acts: ["32099R0010", "32099R0012"], unread: ["32099R0013"] })
  assert.ok(!JSON.stringify(summary()).includes("PETROV"), "the summary that reaches git carries no name")
  const day = JSON.parse(readFileSync(join(d, "st", "2099-01-11.json"), "utf8"))
  assert.deepEqual(day.entries.map((e) => e.names[0]), ["Ivan PETROV", "Local name: ООО Ромашка", "ivan petrov"])
  const md = readFileSync(join(d, "st", "latest.md"), "utf8")
  assert.match(md, /NOT applied \(held back\)/)
  assert.match(md, /CELEX:32099R0013/)
  // Second run of the same day (or a red day): nothing is listed again.
  assert.equal(run().status, 0)
  assert.deepEqual(summary(), { ok: true, date: "2099-01-11", fsfFileDate: "2099-01-01", new: 0, acts: [], unread: [] })
})

test("oj-check: a new alias on a known entry is new; the FSF date only moves forward", () => {
  const { d, run, summary } = setup({ added: [row({})] })
  run("--init", "--fsf-date", "2099-01-01")
  run()
  writeFileSync(join(d, "build", "report.json"), JSON.stringify({ missingActs: [], unparsedActs: [], added: [row({}), row({ celex: "32099R0014", op: "replaceNamed", names: ["Ivan PETROV", "Ivan PETROFF"] })] }))
  run()
  assert.equal(summary().new, 1)
  assert.match(run("--fsf-date", "2098-01-01").stderr, /older than the stored/)
  assert.equal(run("--fsf-date", "2099-01-20").status, 0)
  assert.equal(JSON.parse(readFileSync(join(d, "st", "state.json"), "utf8")).fsfFileDate, "2099-01-20")
})

test("oj-check: a report without the added list (crashed or old build) is an error, never 'nothing new'", () => {
  const { d, run, summary } = setup({ problems: ["x"] })
  run("--init", "--fsf-date", "2099-01-01")
  assert.equal(run().status, 1)
  assert.equal(summary().ok, false)
  assert.match(summary().error, /no report.json with an added list/)
  assert.ok(!existsSync(join(d, "st", "2099-01-11.json")))
})

test("oj-check (review fixes): a same-day re-run keeps the earlier list; a re-listing by a later act is new; unmatched acts are listed", () => {
  const { d, run } = setup({ added: [row({})] })
  run("--init", "--fsf-date", "2099-01-01")
  run()
  writeFileSync(join(d, "build", "report.json"), JSON.stringify({ missingActs: [], unparsedActs: [], unmatchedActs: [{ celex: "32099R0020", targets: ["2099R0099"], ojDate: "2099-01-10" }], added: [row({}), row({ celex: "32099R0015" })] }))
  assert.equal(run().status, 0)
  const day = JSON.parse(readFileSync(join(d, "st", "2099-01-11.json"), "utf8"))
  assert.deepEqual(day.acts, ["32099R0010", "32099R0015"], "the first run's entry stays in the day file")
  assert.deepEqual(day.unread, ["32099R0020"])
  assert.match(readFileSync(join(d, "st", "latest.md"), "utf8"), /2099\/10[\s\S]*2099\/15/)
})

test("oj-check (review fixes): an act published ON the FSF file date is listed; no state still leaves ok:false", () => {
  const { run, summary } = setup({ added: [row({ ojDate: "2099-01-01" })] })
  assert.equal(run().status, 1)
  assert.equal(summary().ok, false)
  run("--init", "--fsf-date", "2099-01-01")
  run()
  assert.equal(summary().new, 1)
})
