#!/usr/bin/env node
// Prepare out/ for publishing: keep only sources with licenceChecked=true, and in each
// of those only the latest copy plus the one previous (<name>.prev). Everything else is
// removed, so what lands on the `snapshots` branch is exactly what we may republish.
//
//   node scripts/publish.mjs [--dry]
//
// Also writes out/NOTICE.md: where each source comes from and under what terms.

import { readFile, readdir, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = join(ROOT, "out")
const dry = process.argv.includes("--dry")
const { sources } = JSON.parse(await readFile(join(ROOT, "sources.public.json"), "utf8"))
const allowed = new Set(sources.filter((s) => s.licenceChecked).map((s) => s.id))

for (const entry of await readdir(OUT, { withFileTypes: true }).catch(() => [])) {
  if (entry.name === ".git" || entry.name === "NOTICE.md") continue
  if (entry.isDirectory() && allowed.has(entry.name)) continue
  console.log(`${dry ? "would remove" : "remove"} ${entry.name}`)
  if (!dry) await rm(join(OUT, entry.name), { recursive: true, force: true })
}

const lines = [
  "# Notice",
  "",
  "These are unmodified copies of public documents, kept so anyone can check what a source said on a given day.",
  "Each file's SHA-256 is in `manifest/` on the `main` branch. A file `X.prev` is the copy before the latest change.",
  "We do not own these documents. Official status belongs to the original publisher; for EU law only the Official Journal is authentic, and BOE consolidated texts are informative only.",
  "",
]
for (const s of sources.filter((s) => s.licenceChecked)) {
  lines.push(`## ${s.id}`, "", s.title, "", `Terms: ${s.licence} (${s.licenceUrl}, checked ${s.licenceCheckedOn}).`, s.attribution ? `${s.attribution}` : "", "")
}
if (!dry) await writeFile(join(OUT, "NOTICE.md"), lines.join("\n"))
console.log(`published sources: ${[...allowed].join(", ")}`)
