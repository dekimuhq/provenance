import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

// Never touches the network: the "remote" is a local bare repo (empty, like dekimuhq/sanctions-supplement before its first push).
const PUSH = new URL("../../../deploy/supplement-push.sh", import.meta.url).pathname
const git = (cwd, ...a) => spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" })
const row = (o) => ({ celex: "32099R0010", ojDate: "2099-03-01", op: "add", regime: "2014R0269", annex: "I", section: "P", no: "1", names: ["Ivan PETROV"], dob: null, listedOn: null, freeze: true, status: "applied", ...o })

function setup(added) {
  const d = mkdtempSync(join(tmpdir(), "supp-push-"))
  const remote = join(d, "remote.git")
  assert.equal(spawnSync("git", ["init", "-q", "--bare", "-b", "main", remote]).status, 0)
  mkdirSync(join(d, "build"))
  mkdirSync(join(d, "keep", "oj-check"), { recursive: true })
  writeFileSync(join(d, "keep", "oj-check", "state.json"), JSON.stringify({ fsfFileDate: "2099-01-01", readActs: {}, seen: {} }))
  writeFileSync(join(d, "build", "report.json"), JSON.stringify({ snapshotSha256: "e".repeat(64), added }))
  const run = (env = {}) => spawnSync("bash", [PUSH], { encoding: "utf8", env: { ...process.env, SUPPLEMENT_REMOTE: remote, OJ_KEEP: join(d, "keep"), OJ_BUILD: join(d, "build"), SUPPLEMENT_TODAY: "2099-03-02", SUPPLEMENT_NOW: "2099-03-02T06:00:00.000Z", ...env } })
  return { d, remote, run }
}
const remoteFile = (remote, f) => git(remote, "show", `main:${f}`).stdout
const subjects = (remote) => git(remote, "log", "--format=%s", "main").stdout.trim().split("\n")

test("push: an EMPTY remote gets main with the first commit; an absent suppress.json is []", () => {
  const { remote, run } = setup([row({}), row({ no: "2", names: ["Olga SIDOROVA"] })])
  const r = run()
  assert.equal(r.status, 0, r.stderr + r.stdout)
  assert.deepEqual(subjects(remote), ["supplement: 2099-03-02 (2 rows)"])
  const file = JSON.parse(remoteFile(remote, "supplement.json"))
  assert.equal(file.rows.length, 2)
  assert.equal(file.buildSha256, "e".repeat(64))
})

test("push: an unchanged file is not committed again; a changed one is; the clone is reused", () => {
  const { remote, run, d } = setup([row({})])
  assert.equal(run().status, 0)
  const again = run()
  assert.equal(again.status, 0, again.stderr)
  assert.match(again.stdout, /unchanged/)
  assert.equal(subjects(remote).length, 1)
  writeFileSync(join(d, "build", "report.json"), JSON.stringify({ snapshotSha256: "e".repeat(64), added: [row({}), row({ no: "2", names: ["Olga SIDOROVA"] })] }))
  assert.equal(run({ SUPPLEMENT_TODAY: "2099-03-03" }).status, 0)
  assert.deepEqual(subjects(remote), ["supplement: 2099-03-03 (2 rows)", "supplement: 2099-03-02 (1 rows)"])
})

test("push: suppress.json in the remote is read after a fast-forward and removes the id", () => {
  const { remote, run, d } = setup([row({})])
  assert.equal(run().status, 0)
  const id = JSON.parse(remoteFile(remote, "supplement.json")).rows[0].id
  // The founder's commit, made in another clone.
  const other = join(d, "founder")
  assert.equal(spawnSync("git", ["clone", "-q", remote, other]).status, 0)
  writeFileSync(join(other, "suppress.json"), JSON.stringify([id]))
  git(other, "add", "suppress.json")
  assert.equal(git(other, "commit", "-q", "-m", "suppress").status, 0)
  assert.equal(git(other, "push", "-q", "origin", "HEAD:main").status, 0)
  const r = run({ SUPPLEMENT_TODAY: "2099-03-03" })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(JSON.parse(remoteFile(remote, "supplement.json")).rows, [])
  assert.match(remoteFile(remote, "suppress.json"), /oj:/, "the founder's file is kept")
})

test("push: an unreachable remote exits non-zero, and the local supplement is still built for record.mjs", () => {
  const { d, run } = setup([row({})])
  const r = run({ SUPPLEMENT_REMOTE: join(d, "does-not-exist.git") })
  assert.notEqual(r.status, 0)
  assert.equal(JSON.parse(readFileSync(join(d, "build", "supplement.json"), "utf8")).rows, 1)
  assert.ok(readFileSync(join(d, "keep", "supplement", "supplement.json"), "utf8").includes("PETROV"))
})

test("push: out/ wiped (no local previous) still keeps the rows the clone holds, after the fast-forward", () => {
  const { remote, run, d } = setup([row({}), row({ no: "2", names: ["Olga SIDOROVA"] })])
  assert.equal(run().status, 0)
  // The act leaves report.added and the box's state is wiped; the remote copy is the only previous.
  writeFileSync(join(d, "build", "report.json"), JSON.stringify({ snapshotSha256: "e".repeat(64), added: [row({})] }))
  rmSync(join(d, "keep", "supplement"), { recursive: true })
  rmSync(join(d, "keep", "supplement-repo"), { recursive: true })
  const r = run({ SUPPLEMENT_TODAY: "2099-03-03" })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(remoteFile(remote, "supplement.json")).rows.length, 2, "Olga SIDOROVA kept")
})
