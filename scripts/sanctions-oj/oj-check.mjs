#!/usr/bin/env node
// Daily Official Journal check (founder 25-12-2026; ruling Dekimu Labs/docs/legal/2026-12-25-sanctions-fsf-file-date-lag-review.md).
// The apps screen with the Commission's FSF file, whose file date lags the Journal. This lists, ONCE, each asset-freeze entry an
// OJ act newer than the FSF file date adds or replaces, plus each such act route 2 could not read, so the founder reads it against
// the act and the names can be screened. It runs after build.mjs, green or red (report.json is written either way).
//
//   node scripts/sanctions-oj/oj-check.mjs [--build DIR] [--state DIR] [--today YYYY-MM-DD]
//   node scripts/sanctions-oj/oj-check.mjs --init --fsf-date YYYY-MM-DD [--read CELEX,CELEX --note "..."]   # once per box
//   node scripts/sanctions-oj/oj-check.mjs --fsf-date YYYY-MM-DD                                             # FSF caught up
//
// The box has no FSF copy (download behind EU Login since 19-12), so "already in the FSF" is not decided here: an entry is listed
// the first day it appears and never again (key = regime|annex|names), so a re-run or a red day never re-lists it.
// Out: <state>/YYYY-MM-DD.json (+ latest.md) when something is new; <build>/oj-check.json = counts + CELEX only, for record.mjs.
// Names stay on this machine: record.mjs puts counts and CELEX numbers in the public manifest, never a name.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d)
const BUILD = arg("--build", join(HERE, "../../out/sanctions-oj/build"))
const STATE_DIR = arg("--state", join(HERE, "../../out/sanctions-oj/keep/oj-check"))
const TODAY = arg("--today", new Date().toISOString().slice(0, 10))
const FSF_DATE = arg("--fsf-date", null)
const statePath = join(STATE_DIR, "state.json")
const DATE = /^\d{4}-\d{2}-\d{2}$/
const DAILY = !process.argv.includes("--init") && !process.argv.includes("--fsf-date")
// A daily run that cannot check still leaves {ok:false}, so the manifest row says "check failed", not "no check existed".
const die = async (m) => {
  console.error(`oj-check: ${m}`)
  if (DAILY) await writeFile(join(BUILD, "oj-check.json"), JSON.stringify({ ok: false, error: m.slice(0, 200) }) + "\n").catch(() => {})
  process.exit(1)
}
if (FSF_DATE && !DATE.test(FSF_DATE)) await die(`--fsf-date ${FSF_DATE}: expected YYYY-MM-DD`)

const save = async (state) => {
  await mkdir(STATE_DIR, { recursive: true })
  await writeFile(statePath + ".tmp", JSON.stringify(state, null, 1) + "\n")
  await rename(statePath + ".tmp", statePath)
}
let state = JSON.parse((await readFile(statePath, "utf8").catch(() => null)) ?? "null")

if (process.argv.includes("--init")) {
  if (state) await die(`${statePath} exists; --init runs once`)
  if (!FSF_DATE) await die("--init needs --fsf-date (the file date of the FSF copy the apps screen with)")
  const read = (arg("--read", "") || "").split(",").filter(Boolean)
  if (read.some((c) => !/^3\d{4}R\d{4}$/.test(c))) await die(`--read: expected CELEX numbers like 32026R2829`)
  if (read.length && !arg("--note", "")) await die("--read needs --note (where that read is recorded)")
  await save({ fsfFileDate: FSF_DATE, readActs: Object.fromEntries(read.map((c) => [c, { on: TODAY, note: arg("--note") }])), seen: {} })
  console.log(`oj-check: initialised, FSF file date ${FSF_DATE}, ${read.length} act(s) marked read`)
  process.exit(0)
}
if (!state) await die(`no ${statePath}: run once with --init --fsf-date YYYY-MM-DD (see header)`)
if (FSF_DATE) {
  // Only forward: an older date would re-open acts the FSF already carries, and they would be listed again as new.
  if (FSF_DATE < state.fsfFileDate) await die(`--fsf-date ${FSF_DATE} is older than the stored ${state.fsfFileDate}`)
  state.fsfFileDate = FSF_DATE
  await save(state)
  console.log(`oj-check: FSF file date now ${FSF_DATE}`)
  process.exit(0)
}

const report = JSON.parse((await readFile(join(BUILD, "report.json"), "utf8").catch(() => null)) ?? "null")
// A build that crashed before report.json, or one from before this check existed, says nothing: never read as "nothing new".
if (!report || !Array.isArray(report.added)) await die("no report.json with an added list (the build crashed or predates the check)")

const norm = (s) => s.replace(/^Local name:\s*/i, "").replace(/\p{Cf}/gu, "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
// Once per act and entry: a person a later act re-lists (after the FSF dropped them) is listed again, and an entry with no
// readable name keeps its own key (its number) instead of sharing one.
const keyOf = (r) => `${r.celex}|${r.regime}|${r.annex}|${r.section || "-"}|${r.no || ""}|${[...new Set(r.names.map(norm).filter(Boolean))].sort().join(";")}`
// Strictly newer than the FSF file date: a file generated on the morning of an act's publication may not carry it.
const inWindow = (celex, ojDate) => !state.readActs[celex] && !(ojDate && ojDate < state.fsfFileDate)

const newEntries = []
for (const r of report.added) {
  if (!r.freeze || !inWindow(r.celex, r.ojDate)) continue
  const k = keyOf(r)
  if (state.seen[k] || newEntries.some((n) => n.key === k)) continue
  newEntries.push({ key: k, ...r })
}
// Acts route 2 could not read (no English text, or held back): their entries are unknown, so the act itself is the item to read.
// A missing act has no date in the report; it is listed unless the founder marked it read.
const unread = [
  ...(report.missingActs ?? []).map((celex) => ({ celex, ojDate: null, why: "no English XHTML on Cellar (read the PDF)" })),
  ...(report.unparsedActs ?? []).map((u) => ({ celex: u.celex, ojDate: u.ojDate, why: `held back: ${u.reasons?.[0] ?? "?"}` })),
  ...(report.unmatchedActs ?? []).map((u) => ({ celex: u.celex, ojDate: u.ojDate, why: `names no regime in regimes.json (targets ${(u.targets ?? []).join(",") || "none"})` })),
  ...(report.textOnlyActs ?? []).map((u) => ({ celex: u.celex, ojDate: u.ojDate, why: `regulation text amended, no annex list read: ${u.reasons?.[0] ?? "?"}` })),
].filter((u, i, all) => inWindow(u.celex, u.ojDate) && !state.seen[`act|${u.celex}`] && all.findIndex((x) => x.celex === u.celex) === i)

const summary = { ok: true, date: TODAY, fsfFileDate: state.fsfFileDate, new: newEntries.length, acts: [...new Set(newEntries.map((n) => n.celex))], unread: unread.map((u) => u.celex) }
if (newEntries.length || unread.length) {
  // A second run the same day adds to the day's file: what an earlier run listed is already "seen" and must not vanish from it.
  const dayPath = join(STATE_DIR, `${TODAY}.json`)
  const earlier = JSON.parse((await readFile(dayPath, "utf8").catch(() => null)) ?? "null")
  const entries = [...(earlier?.entries ?? []), ...newEntries]
  const unreadAll = [...(earlier?.unreadActs ?? []), ...unread]
  const out = { date: TODAY, fsfFileDate: state.fsfFileDate, new: entries.length, acts: [...new Set(entries.map((n) => n.celex))], unread: unreadAll.map((u) => u.celex), entries, unreadActs: unreadAll }
  await mkdir(STATE_DIR, { recursive: true })
  await writeFile(dayPath, JSON.stringify(out, null, 1) + "\n")
  const eurlex = (c) => `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${c}`
  const ref = (c) => `${c.slice(1, 5)}/${+c.slice(6)}`
  const md = [
    `# OJ check ${TODAY}`,
    "",
    `FSF file date ${state.fsfFileDate}. Read each entry against the act (linked per heading), log \`OJ check:\`, then screen the names (ruling 2026-12-25-sanctions-fsf-file-date-lag-review).`,
    "",
    ...out.acts.flatMap((c) => {
      const es = entries.filter((n) => n.celex === c)
      return [`## ${ref(c)} (OJ ${es[0].ojDate}, ${es[0].regime} Annex ${es[0].annex}): ${es.length} entr${es.length === 1 ? "y" : "ies"}`, "", `${eurlex(c)}`, "", ...es.map((e) => `- ${e.section || "-"} ${e.no || "(unnumbered)"} · ${e.op}${e.status === "held" ? " · NOT applied (held back)" : ""} · ${e.names.join(" / ")}${e.dob ? ` · DOB ${e.dob}` : ""}`), ""]
    }),
    ...(unreadAll.length ? ["## Acts not read by route 2", "", ...unreadAll.map((u) => `- ${ref(u.celex)} ${eurlex(u.celex)}${u.ojDate ? ` (OJ ${u.ojDate})` : ""}: ${u.why}`), ""] : []),
  ].join("\n")
  await writeFile(join(STATE_DIR, "latest.md"), md)
}
// Seen only after the day's file is written: a crash in between lists the same items again tomorrow, never drops them.
for (const n of newEntries) state.seen[n.key] = { on: TODAY, celex: n.celex }
for (const u of unread) state.seen[`act|${u.celex}`] = { on: TODAY, celex: u.celex }
await save(state)
await writeFile(join(BUILD, "oj-check.json"), JSON.stringify(summary) + "\n")
console.log(JSON.stringify(summary))
