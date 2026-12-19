#!/usr/bin/env node
// Condition 2: coverage of the route-2 snapshot against an FSF CSV copy.
//   node scripts/sanctions-oj/compare-fsf.mjs <fsf.csv> [snapshot.json] [--out report.json] [--deletions deletions.jsonl]
// Names only (the apps' matcher reads names): every FSF name (whole name, else first+middle+last)
// is looked up by normalised form in the route-2 snapshot. Reports missing names grouped by FSF
// programme and by the regulation that listed them, plus names only route 2 has.
import { readFileSync, writeFileSync } from "node:fs"

const [fsfPath, snapPath = "out/sanctions-oj/build/snapshot.json"] = process.argv.slice(2).filter((a) => !a.startsWith("--"))
const outPath = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : null

/** `;`-delimited, `"`-quoted FSF CSV → array of objects keyed by header. */
function parseCsv(text) {
  const rows = []
  let row = [], field = "", q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"') (text[i + 1] === '"' ? ((field += '"'), i++) : (q = false))
      else field += c
    } else if (c === '"') q = true
    else if (c === ";") (row.push(field), (field = ""))
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++
      row.push(field)
      field = ""
      if (row.length > 1 || row[0] !== "") rows.push(row)
      row = []
    } else field += c
  }
  if (field || row.length) rows.push([...row, field])
  const [h, ...rest] = rows
  return rest.map((r) => Object.fromEntries(h.map((k, i) => [k, (r[i] ?? "").trim()])))
}

// Same folding as the matcher's normaliseName, minus legal-form removal (both sides get the same treatment).
const norm = (s) =>
  s.replace(/\p{Cf}/gu, "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\./g, "").replace(/[^\p{L}\p{N}]+/gu, " ").split(" ").filter(Boolean).sort().join(" ")

const fsf = parseCsv(readFileSync(fsfPath, "utf8").replace(/^﻿/, ""))
const snap = JSON.parse(readFileSync(snapPath, "utf8"))
const have = new Map() // normalised name → route-2 ids
for (const e of snap.entries) {
  const k = norm(e.name)
  if (!have.has(k)) have.set(k, new Set())
  have.get(k).add(e.id)
}

const fsfNames = new Map() // normalised → { name, entities:Set, programmes:Set, regs:Set }
const entityNames = new Map() // entity → { programme, reg, norms:Set, name }
for (const r of fsf) {
  const name = r.NameAlias_WholeName || [r.NameAlias_FirstName, r.NameAlias_MiddleName, r.NameAlias_LastName].filter(Boolean).join(" ")
  if (!name) continue
  const k = norm(name)
  if (!k) continue
  const eid = r.Entity_EU_ReferenceNumber || r.Entity_LogicalId
  if (!entityNames.has(eid)) entityNames.set(eid, { programme: r.Entity_Regulation_Programme, reg: r.Entity_Regulation_NumberTitle, norms: new Set(), name })
  entityNames.get(eid).norms.add(k)
  if (!fsfNames.has(k)) fsfNames.set(k, { name, entities: new Set(), programmes: new Set(), regs: new Set() })
  const v = fsfNames.get(k)
  v.entities.add(r.Entity_EU_ReferenceNumber || r.Entity_LogicalId)
  v.programmes.add(r.Entity_Regulation_Programme)
  v.regs.add(r.Entity_Regulation_NumberTitle)
}

const missing = [...fsfNames].filter(([k]) => !have.has(k))
const extra = [...have].filter(([k]) => !fsfNames.has(k))
const byProgramme = {}
for (const [, v] of missing) for (const p of v.programmes) byProgramme[p || "(none)"] = (byProgramme[p || "(none)"] ?? 0) + 1
const fsfEntities = new Set([...fsfNames.values()].flatMap((v) => [...v.entities]))
const entitiesMissing = new Set(missing.flatMap(([, v]) => [...v.entities]))

// Entity level: absent = none of its names is in route 2 (a real hole); partial = some names only
// (the FSF carries per-language transliterations and translated company names the OJ does not print).
const entityStats = {}
const absentEntities = []
for (const [eid, e] of entityNames) {
  const hit = [...e.norms].filter((n) => have.has(n)).length
  const st = (entityStats[e.programme || "(none)"] ??= { total: 0, absent: 0, partial: 0 })
  st.total++
  if (!hit) (st.absent++, absentEntities.push({ entity: eid, programme: e.programme, reg: e.reg, name: e.name }))
  else if (hit < e.norms.size) st.partial++
}
// An absent entity may still be caught by the apps' matcher (bigram dice >= 0.85 on the normalised
// name), e.g. "Organization" vs the OJ's "Organisation". Report the entities that are absent even so.
const bigrams = (t) => new Set(Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2)))
const dice = (a, b) => (a.size && b.size ? (2 * [...a].filter((x) => b.has(x)).length) / (a.size + b.size) : 0)
const byToken = new Map()
for (const k of have.keys()) for (const t of new Set(k.split(" "))) (byToken.get(t) ?? byToken.set(t, []).get(t)).push(k)
const fuzzyBest = (norm1) => {
  const g = bigrams(norm1)
  let best = 0
  const cand = new Set(norm1.split(" ").flatMap((t) => byToken.get(t) ?? []))
  for (const k of cand) best = Math.max(best, dice(g, bigrams(k)))
  return best
}
for (const a of absentEntities) a.fuzzy = Math.max(...[...entityNames.get(a.entity).norms].map(fuzzyBest))
// An FSF entity the OJ deleted (an applied act removed it) is not a hole of route 2: the FSF lags the Official Journal.
const delPath = process.argv.includes("--deletions") ? process.argv[process.argv.indexOf("--deletions") + 1] : null
const deleted = new Map() // normalised name → { celex, ojDate }
if (delPath) for (const l of readFileSync(delPath, "utf8").split("\n").filter(Boolean)) { const d = JSON.parse(l); for (const n of d.names) deleted.set(norm(n), { celex: d.celex, ojDate: d.ojDate }) }
for (const a of absentEntities) {
  // The act's name may be shorter than the FSF's ("Ilunga KAMPETE" vs "Hugues Raston Ilunga Kampete"): every token of it inside an FSF name counts.
  const hit = [...entityNames.get(a.entity).norms].flatMap((n) => [...deleted].filter(([d]) => d === n || (d.includes(" ") && d.split(" ").every((t) => n.split(" ").includes(t)))).map(([, v]) => v))[0]
  if (hit) a.ojDeleted = hit
}
const trulyAbsent = absentEntities.filter((a) => a.fuzzy < 0.85 && !a.ojDeleted)
const absentByReg = {}
for (const a of absentEntities) absentByReg[`${a.programme} ${a.reg}`] = (absentByReg[`${a.programme} ${a.reg}`] ?? 0) + 1

const report = {
  entities: { total: entityNames.size, absent: absentEntities.length, ojDeleted: absentEntities.filter((a) => a.ojDeleted).length, absentEvenFuzzy: trulyAbsent.length, trulyAbsentByProgramme: Object.fromEntries(Object.entries(trulyAbsent.reduce((m, a) => ((m[a.programme] = (m[a.programme] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1])), partial: Object.values(entityStats).reduce((n, s) => n + s.partial, 0) },
  entityStatsByProgramme: Object.fromEntries(Object.entries(entityStats).sort((a, b) => b[1].absent - a[1].absent)),
  absentByRegulation: Object.fromEntries(Object.entries(absentByReg).sort((a, b) => b[1] - a[1]).slice(0, 40)),
  fsfRows: fsf.length,
  fsfEntities: fsfEntities.size,
  fsfDistinctNames: fsfNames.size,
  route2DistinctNames: have.size,
  missingNames: missing.length,
  entitiesWithAMissingName: entitiesMissing.size,
  missingByProgramme: Object.fromEntries(Object.entries(byProgramme).sort((a, b) => b[1] - a[1])),
  extraNames: extra.length,
  missingSample: missing.slice(0, 40).map(([, v]) => ({ name: v.name, entities: [...v.entities].slice(0, 2), programmes: [...v.programmes], regs: [...v.regs].slice(0, 2) })),
  extraSample: extra.slice(0, 20).map(([k, ids]) => ({ norm: k, ids: [...ids].slice(0, 2) })),
}
if (outPath) writeFileSync(outPath, JSON.stringify({ ...report, absentEntities, missing: missing.map(([, v]) => ({ name: v.name, entities: [...v.entities], programmes: [...v.programmes], regs: [...v.regs] })) }, null, 1) + "\n")
console.log(JSON.stringify(report, null, 1))
