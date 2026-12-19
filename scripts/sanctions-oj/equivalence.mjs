#!/usr/bin/env node
// Condition 6: matcher equivalence. Runs the apps' OWN matcher (@dekimuhq/sanctions, built dist) over
// every name of an FSF copy, against the route-2 snapshot: a name the FSF list would hit (itself, score 1)
// must also hit under route 2. Whole-name aliases the OJ does not print are the expected misses; this
// reports which ENTITIES have no name that screens (a real hole) versus some name (partial).
//   node scripts/sanctions-oj/equivalence.mjs <fsf.csv> --matcher <.../@dekimuhq/sanctions/dist/index.js>
//        [--snapshot out/sanctions-oj/build/snapshot.json] [--out equivalence.json]
import { readFileSync, writeFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { resolve } from "node:path"

const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d)
const fsfPath = process.argv.slice(2).find((a, i, all) => !a.startsWith("--") && !(all[i - 1] ?? "").startsWith("--"))
const matcherPath = arg("--matcher", null)
if (!fsfPath || !matcherPath) {
  console.error("usage: equivalence.mjs <fsf.csv> --matcher <dist/index.js> [--snapshot snapshot.json] [--out file]")
  process.exit(2)
}
const { parseFsfCsv, screenAgainst, normaliseName } = await import(pathToFileURL(resolve(matcherPath)).href)

const fsfEntries = parseFsfCsv(readFileSync(fsfPath, "utf8").replace(/^﻿/, ""))
const snap = JSON.parse(readFileSync(arg("--snapshot", "out/sanctions-oj/build/snapshot.json"), "utf8"))
// Screen as of the snapshot's own date: staleness is the consumer's gate, not a coverage question.
const snapshot = { fetchedAt: new Date().toISOString(), entries: snap.entries }

const byEntity = new Map() // id → { names:number, hit:number, misses:[] }
let namesTotal = 0
let namesHit = 0
const cache = new Map()
for (const e of fsfEntries) {
  const key = normaliseName(e.name)
  if (!key) continue
  let r = cache.get(key)
  if (!r) cache.set(key, (r = screenAgainst(snapshot, e.name)))
  if (r.result === "unavailable") throw new Error(`matcher unavailable: ${r.reason}`)
  const v = byEntity.get(e.id) ?? { names: 0, hit: 0, misses: [] }
  v.names++
  namesTotal++
  if (r.result === "hit") (v.hit++, namesHit++)
  else v.misses.push(e.name)
  byEntity.set(e.id, v)
}
const absent = [...byEntity].filter(([, v]) => v.hit === 0)
const partial = [...byEntity].filter(([, v]) => v.hit > 0 && v.hit < v.names)
const report = {
  fsfEntries: fsfEntries.length,
  fsfEntities: byEntity.size,
  routeEntries: snap.entries.length,
  namesScreened: namesTotal,
  namesHit,
  entitiesNoNameHits: absent.length,
  entitiesPartial: partial.length,
  entitiesFull: byEntity.size - absent.length - partial.length,
  absent: absent.map(([id, v]) => ({ id, names: v.misses.slice(0, 3) })),
}
const out = arg("--out", null)
if (out) writeFileSync(out, JSON.stringify(report, null, 1) + "\n")
console.log(JSON.stringify({ ...report, absent: undefined }, null, 1))
